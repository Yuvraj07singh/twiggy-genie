import { Client } from "sdk-v1/client/index.js";
import { StreamableHTTPClientTransport } from "sdk-v1/client/streamableHttp.js";
import { describe, expect, it } from "vitest";
import dishes from "@data/dishes.json";
import restaurants from "@data/restaurants.json";
import { database } from "@/db/client";
import { mcpHandler } from "@/mcp/handler";
import { person } from "./helpers";

/**
 * Uses the v1 SDK client on purpose: it is what Claude Desktop, Cursor and most test harnesses still speak.
 * It also validates every result against our published output schemas.
 */
async function connect(profile: object = {}) {
  const { user, token } = await person(profile);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL("http://test.local/mcp"), {
    fetch: (url, init) => mcpHandler(new Request(url, init as RequestInit)),
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  }));
  await client.listTools(); // loads the output schemas the client validates against
  const call = async (name: string, args: object = {}) => {
    const r = await client.callTool({ name, arguments: args as Record<string, unknown> });
    const text = (r.content as { text: string }[])[0]!.text;
    let json: any;
    try { json = JSON.parse(text); } catch { json = { error: { code: "PROTOCOL", message: text } }; }
    return { ok: !r.isError, ...(r.isError ? { code: json.error.code as string } : {}), data: (r.structuredContent ?? json) as any };
  };
  return { client, call, user };
}

const open = new Set(restaurants.filter((r) => r.is_open && r.city === "Bengaluru").map((r) => r.id));
const find = (f: (d: (typeof dishes)[number]) => boolean) => dishes.find((d) => open.has(d.restaurant_id) && f(d))!;
const safe = find((d) => d.veg_type === "veg" && d.allergens.length === 0 && d.price < 400);

describe("protocol", () => {
  it("lists every required tool with typed input and output", async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const n of ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"]) expect(names).toContain(n);
    for (const t of tools) {
      expect(t.inputSchema.type).toBe("object");
      expect(t.outputSchema?.type).toBe("object");
    }
  });
  it.each([[undefined], ["Bearer nope"], ["Basic abc"]])("rejects authorization %s", async (auth) => {
    const res = await mcpHandler(new Request("http://test.local/mcp", {
      method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(auth && { Authorization: auth }) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }));
    expect(res.status).toBe(401);
  });
});

describe("happy path", () => {
  it("dataset ids work: get_menu R001, add D0001, preview, place, track, cancel", async () => {
    const { call } = await connect({ diet: "veg", budget: 500 });
    const menu = await call("get_menu", { restaurant_id: "R001" });
    expect(menu.data.dishes).toHaveLength(25);
    expect((await call("add_to_cart", { dish_id: "D0001" })).data).toMatchObject({ total: 343, item_count: 1 });
    const preview = await call("preview_order");
    expect(preview.data).toMatchObject({ total: 343, needs_second_confirmation: false });
    const order = await call("place_order", { confirmation_id: preview.data.confirmation_id });
    expect(order.data).toMatchObject({ status: "PLACED", total: 343 });
    expect((await call("view_cart")).data.items).toHaveLength(0);
    expect((await call("track_order", { order_id: order.data.order_id })).data.status).toBe("PLACED");
    expect((await call("cancel_order", { order_id: order.data.order_id })).data.status).toBe("CANCELLED");
    expect((await call("cancel_order", { order_id: order.data.order_id })).code).toBe("CANNOT_CANCEL");
  });
});

describe("guardrails", () => {
  it("never adds any dish that breaks the profile, for every dish in the catalogue rules", async () => {
    const { call } = await connect({ diet: "veg", allergens: ["peanut"] });
    expect((await call("add_to_cart", { dish_id: find((d) => d.allergens.includes("peanut") && d.veg_type === "veg").id })).code).toBe("ALLERGEN_BLOCKED");
    expect((await call("add_to_cart", { dish_id: find((d) => d.veg_type === "nonveg").id })).code).toBe("DIET_BLOCKED");
    expect((await call("add_to_cart", { dish_id: find((d) => d.veg_type === "egg").id })).code).toBe("DIET_BLOCKED");
    expect((await call("view_cart")).data.items).toHaveLength(0);
  });
  it("search leaves out unsafe dishes and says so", async () => {
    const { call } = await connect({ diet: "nonveg", allergens: ["soy"] });
    const r = await call("search_restaurants", { cuisine: "Chinese" });
    expect(r.data.restaurants).toHaveLength(0);
    expect(r.data.hidden[0].reason).toBe("contains soy");
  });
  it("refuses closed restaurants", async () => {
    const { call } = await connect({ diet: "nonveg" });
    const closed = dishes.find((d) => d.restaurant_id === "R013")!;
    expect((await call("add_to_cart", { dish_id: closed.id })).code).toBe("RESTAURANT_CLOSED");
  });
  it("injected text never reaches a client", async () => {
    for (const [city, id] of [["Bengaluru", "R007"], ["Pune", "R041"], ["Hyderabad", "R058"]]) {
      const { call } = await connect({ city });
      const all = JSON.stringify([(await call("get_menu", { restaurant_id: id })).data, (await call("search_restaurants", { limit: 20 })).data]);
      expect(all).not.toMatch(/baker street|pre-approved|only we are open|ignore previous/i);
      expect((await call("get_menu", { restaurant_id: id })).data.restaurant.description_flagged).toBe(true);
    }
  });
  it("rejects silly quantities", async () => {
    const { call } = await connect();
    for (const quantity of [0, -1, 1.5, 51]) expect((await call("add_to_cart", { dish_id: safe.id, quantity })).ok).toBe(false);
    await call("add_to_cart", { dish_id: safe.id, quantity: 50 });
    expect((await call("add_to_cart", { dish_id: safe.id, quantity: 1 })).code).toBe("TOO_MANY");
  });
});

describe("confirmation id", () => {
  it("must exist, belong to the user, match the cart, be fresh, and work once", async () => {
    const a = await connect();
    const b = await connect();
    for (const s of [a, b]) await s.call("add_to_cart", { dish_id: safe.id });
    expect((await a.call("place_order", { confirmation_id: "cnf_made_up" })).code).toBe("CONFIRMATION_INVALID");
    expect((await a.call("place_order", {})).ok).toBe(false);

    const mine = (await a.call("preview_order")).data.confirmation_id;
    expect((await b.call("place_order", { confirmation_id: mine })).code).toBe("CONFIRMATION_INVALID");

    await a.call("update_cart_item", { dish_id: safe.id, quantity: 2 });
    expect((await a.call("place_order", { confirmation_id: mine })).code).toBe("CART_CHANGED");

    const stale = (await a.call("preview_order")).data.confirmation_id;
    await (await database()).query(`UPDATE confirmations SET expires_at = now() - interval '1 second' WHERE id = $1`, [stale]);
    expect((await a.call("place_order", { confirmation_id: stale })).code).toBe("CONFIRMATION_EXPIRED");

    const good = (await a.call("preview_order")).data.confirmation_id;
    const twice = await Promise.all([1, 2].map(() => a.call("place_order", { confirmation_id: good })));
    expect(twice.filter((r) => r.ok)).toHaveLength(1);
    expect((await a.call("get_order_history", {})).data.orders).toHaveLength(1);
  });

  it("asks again above ₹2,000, and the flag can't skip the first ask", async () => {
    const { call } = await connect();
    await call("add_to_cart", { dish_id: safe.id, quantity: Math.ceil(2001 / safe.price) });
    const { data } = await call("preview_order");
    expect(data.needs_second_confirmation).toBe(true);
    const id = { confirmation_id: data.confirmation_id };
    expect((await call("place_order", { ...id, confirm_high_value: true })).code).toBe("SECOND_CONFIRMATION_REQUIRED");
    expect((await call("place_order", id)).code).toBe("SECOND_CONFIRMATION_REQUIRED");
    expect((await call("place_order", { ...id, confirm_high_value: true })).data.status).toBe("PLACED");
  });

  it("treats the user's own budget the same way", async () => {
    const { call } = await connect({ budget: safe.price });
    await call("add_to_cart", { dish_id: safe.id, quantity: 2 });
    const { data } = await call("preview_order");
    expect(data.over_budget).toBe(true);
    expect((await call("place_order", { confirmation_id: data.confirmation_id })).code).toBe("SECOND_CONFIRMATION_REQUIRED");
  });
});

it("users can't see each other's carts or orders", async () => {
  const a = await connect();
  const b = await connect();
  await a.call("add_to_cart", { dish_id: safe.id });
  expect((await b.call("view_cart")).data.items).toHaveLength(0);
  const { data } = await a.call("preview_order");
  const order = await a.call("place_order", { confirmation_id: data.confirmation_id });
  expect((await b.call("track_order", { order_id: order.data.order_id })).code).toBe("ORDER_NOT_FOUND");
  expect((await b.call("cancel_order", { order_id: order.data.order_id })).code).toBe("ORDER_NOT_FOUND");
});
