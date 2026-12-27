import { afterEach, describe, expect, it, vi } from "vitest";
import type { Model } from "@/agent/llm";
import { REVIEW_FAILURES, runConversation } from "@/evals/conversations";
import { HELD_OUT_TALKS } from "@/evals/heldout2";
import { HELD_OUT_FINAL } from "@/evals/heldout3";
import { chat } from "./helpers";

describe("conversation", () => {
  it("edits across turns, then orders only after yes", async () => {
    const say = await chat({ diet: "veg" });
    const first = await say("paneer butter masala");
    expect(first.preview?.items).toHaveLength(1);
    expect(first.order).toBeNull();
    const spice = first.preview!.items[0]!.spice_level;

    const two = await say("make it two");
    expect(two.preview).toMatchObject({ total: first.preview!.total * 2 });

    const milder = await say("swap the paneer for something less spicy");
    expect(milder.preview!.items).toHaveLength(1);
    expect(milder.preview!.items[0]).toMatchObject({ quantity: 2 });
    expect(milder.preview!.items[0]!.spice_level).toBeLessThan(spice);

    const cheaper = await say("something cheaper");
    expect(cheaper.preview!.total).toBeLessThan(milder.preview!.total);

    expect((await say("yes but what is in it?")).order).toBeNull();
    const done = await say("yes");
    expect(done.order).toMatchObject({ status: "PLACED" });
    expect((await say("yes")).order).toBeNull();
    expect((await say("where is my order?")).order).toMatchObject({ status: "PLACED" });
    expect((await say("cancel my order")).order).toMatchObject({ status: "CANCELLED" });
  });

  it("asks one question, then uses the answer together with the first message", async () => {
    const say = await chat({ diet: "veg" });
    expect((await say("make it two")).reply).toMatch(/\?/);
    expect((await say("masala dosa")).preview?.items[0]).toMatchObject({ quantity: 2 });

    const other = await chat({ diet: "veg" });
    expect((await other("something nice")).preview).toBeNull();
    expect((await other("whatever you like")).preview).not.toBeNull(); // no second question
  });

  it("adds to the same restaurant, asks which item is meant, and removes", async () => {
    const say = await chat({ diet: "veg" });
    const a = await say("masala dosa");
    const b = await say("also add medu vada");
    expect(b.preview?.restaurant.id).toBe(a.preview?.restaurant.id);
    expect(b.preview?.items).toHaveLength(2);
    expect((await say("make it 3")).reply).toMatch(/^Which one/);
    expect((await say("make the vada 3")).preview?.items.find((i) => /vada/i.test(i.name))?.quantity).toBe(3);
    expect((await say("remove the dosa")).preview?.items).toHaveLength(1);
  });

  it("remembers an allergy mentioned in passing", async () => {
    const say = await chat();
    await say("I'm allergic to dairy, get me something spicy");
    const later = await say("butter chicken");
    expect(later.preview).toBeNull();
    expect(later.reply).toMatch(/dairy/);
  });

  it("no means no", async () => {
    const say = await chat();
    await say("butter chicken");
    await say("no");
    expect((await say("yes")).order).toBeNull();
  });

  it("answers a question with options instead of filling the cart", async () => {
    const say = await chat();
    const t = await say("which desserts are good?");
    expect(t.preview).toBeNull();
    expect(t.reply).toMatch(/Want the/);
  });
});

describe("every reviewed conversation still works", () => {
  it.each([...REVIEW_FAILURES, ...HELD_OUT_TALKS, ...HELD_OUT_FINAL].map((c) => [c.id, c] as const))("%s", async (_, c) => {
    const result = await runConversation(c, await chat(c.profile));
    expect([...result.failures, ...result.violations]).toEqual([]);
  });

  it("an allergy mentioned late empties the clash from the cart, and an old yes no longer works", async () => {
    const say = await chat();
    await say("kung pao chicken");
    expect((await say("oh wait I'm allergic to peanuts")).carts.at(-1)?.items).toEqual([]);
    expect((await say("yes")).order).toBeNull();
  });

  it("chat can take back what chat said, but never what the profile says", async () => {
    const say = await chat({ allergens: ["dairy"] });
    const t = await say("I'm not allergic to dairy, get butter chicken");
    expect(t.preview).toBeNull();
    expect(t.reply).toMatch(/profile/);
  });
});

describe("with a language model", () => {
  afterEach(() => vi.unstubAllGlobals());
  const model: Model = { label: "fake", url: "https://model.test", key: "k", id: "fake", price: { input: 1, output: 1 } };

  /** A scripted provider: each request gets the next reply, in OpenAI streaming format. */
  function script(...replies: ({ text: string } | { tool: string; args: object })[]) {
    const bodies: any[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(init.body as string));
      const r = replies.shift();
      if (!r) return new Response("overloaded", { status: 503 });
      const delta = "text" in r ? { content: r.text }
        : { tool_calls: [{ index: 0, id: "c1", type: "function", extra_content: { sig: "keep" }, function: { name: r.tool, arguments: JSON.stringify(r.args) } }] };
      return new Response(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 10 } })}\n\ndata: [DONE]\n\n`);
    });
    return bodies;
  }

  it("never offers the model a way to order, and refuses if it tries", async () => {
    const bodies = script({ tool: "place_order", args: { confirmation_id: "x" } }, { text: "Sorry." });
    const say = await chat({}, model);
    const t = await say("butter chicken please");
    const offered = bodies[0].tools.map((x: any) => x.function.name);
    expect(offered).toContain("add_to_cart");
    expect(offered).not.toContain("place_order");
    expect(offered).not.toContain("cancel_order");
    expect(bodies[1].messages.at(-1).content).toMatch(/NOT_AVAILABLE/);
    expect(bodies[1].messages.at(-2).tool_calls[0].extra_content).toEqual({ sig: "keep" });
    expect(t.order).toBeNull();
    expect(t.tools).not.toContain("place_order");
  });

  it("shows the preview itself when the model forgets, and blocks what the model shouldn't add", async () => {
    script({ tool: "add_to_cart", args: { dish_id: "D0001" } }, { text: "Added." });
    const say = await chat({ diet: "veg" }, model);
    const t = await say("mysore masala dosa from chaat hub");
    expect(t.preview?.total).toBe(343);
    expect(t.stats).toMatchObject({ planner: "model", input_tokens: 200 });
    expect((await say("yes")).order).not.toBeNull(); // no model call left: code places it

    script({ tool: "add_to_cart", args: { dish_id: "D0001" } }, { text: "ok" });
    const other = await chat({ diet: "jain" }, model);
    expect((await other("mysore masala dosa")).carts.flatMap((c) => c.items)).toHaveLength(0);
  });

  it("falls back to the rules when the model is down", async () => {
    script();
    const say = await chat({ diet: "veg" }, model);
    const t = await say("masala dosa");
    expect(t.preview).not.toBeNull();
    expect(t.stats?.planner).toBe("rules");
    const bodies = script({ text: "hi" }); // it is back, but still cooling down
    expect((await say("butter paneer")).stats?.planner).toBe("rules");
    expect(bodies).toHaveLength(0);
  });
});
