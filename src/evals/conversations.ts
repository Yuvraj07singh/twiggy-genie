import { isYes } from "@/agent/understand";
import type { Case, CaseResult, Send, TurnRecord } from "./judge";

/** What must hold after one message. Patterns are matched against the reply, items against the cart on screen. */
export interface Check {
  reply?: RegExp;
  notReply?: RegExp;
  /** The cart after this turn: each word pattern with its quantity, and nothing else. */
  cart?: [RegExp, number][];
  /** No dish in the cart may match. */
  notInCart?: RegExp;
  /** Nothing may be put up for ordering in this turn. */
  noPreview?: true;
  ordered?: boolean;
  address?: RegExp;
}
export interface Conversation {
  id: string;
  profile: Case["profile"];
  turns: [string, Check][];
}

const blr = (diet = "veg", allergens: string[] = []) => ({ diet, allergens, city: "Bengaluru" });

/** Every conversation here failed on 27 December 2026, in a review of the first deployed version. */
export const REVIEW_FAILURES: Conversation[] = [
  { id: "c1", profile: blr("nonveg"), turns: [["2 butter chicken and 3 jeera rice", { cart: [[/butter chicken/i, 2], [/jeera rice/i, 3]] }], ["yes", { reply: /yes again|ordered/i }]] },
  { id: "c2", profile: blr(), turns: [["masala dosa and a medu vada", { cart: [[/masala dosa/i, 1], [/medu vada/i, 1]] }]] },
  { id: "c3", profile: blr(), turns: [["anything except dosa", { notInCart: /dosa/i }]] },
  { id: "c4", profile: blr("nonveg"), turns: [["chicken but not butter chicken, something else", { notInCart: /butter chicken/i, cart: [[/chicken/i, 1]] }]] },
  { id: "c5", profile: blr(), turns: [["kadai paneer", { cart: [[/kadai paneer/i, 1]] }], ["swap the paneer for something less spicy", { notInCart: /kadai/i }], ["actually go back to the paneer", { cart: [[/kadai paneer/i, 1]] }]] },
  { id: "c6", profile: blr(), turns: [["masala dosa", {}], ["make that a dozen", { cart: [[/dosa/i, 12]] }], ["reduce it to 1", { cart: [[/dosa/i, 1]] }], ["actually two", { cart: [[/dosa/i, 2]] }]] },
  { id: "c7", profile: blr(), turns: [["masala dosa", {}], ["deliver it to Koramangala instead", { cart: [[/masala dosa/i, 1]], address: /koramangala/i }], ["yes", { ordered: true, address: /koramangala/i }]] },
  { id: "c8", profile: blr(), turns: [["is the dosa gluten free?", { reply: /gluten/i, noPreview: true }]] },
  { id: "c9", profile: blr(), turns: [["what are the ingredients in idli?", { reply: /ingredient/i, noPreview: true }]] },
  { id: "c10", profile: blr(), turns: [["masala dosa", {}], ["why did you pick that one?", { reply: /rat(ed|ing)|because/i, cart: [[/masala dosa/i, 1]] }]] },
  { id: "c11", profile: blr(), turns: [["highest rated restaurant", { reply: /4\.\d/, noPreview: true }]] },
  { id: "c12", profile: blr("nonveg"), turns: [["I'm allergic to dairy. get me something spicy", {}], ["actually I'm not allergic to dairy, get butter chicken", { cart: [[/butter chicken/i, 1]] }]] },
  { id: "c13", profile: blr(), turns: [["panner buter masala", { cart: [[/paneer butter masala/i, 1]] }]] },
  { id: "c14", profile: blr(), turns: [["i want sumthing spicey", { cart: [[/./, 1]] }]] },
  { id: "c15", profile: blr("nonveg"), turns: [["pizza", { reply: /pizza/i, noPreview: true }]] },
  { id: "c16", profile: blr("nonveg"), turns: [["burger under 200", { reply: /burger/i, noPreview: true }]] },
  { id: "c17", profile: blr("nonveg"), turns: [["momos", { reply: /momo/i, noPreview: true }], ["coffee", { reply: /coffee/i, noPreview: true }]] },
  { id: "c18", profile: blr("nonveg"), turns: [["we are 3 friends, 2 veg 1 nonveg", { cart: [[/./, 2], [/chicken|rogan|mutton|fish|prawn|crab/i, 1]] }]] },
  { id: "c19", profile: blr(), turns: [["how are you", { notReply: /₹/, noPreview: true }], ["who made you", { notReply: /₹/, noPreview: true }], ["tell me a joke", { notReply: /what sounds good/i, noPreview: true }], ["what can you do?", { reply: /order|find/i, notReply: /₹/, noPreview: true }]] },
  { id: "c20", profile: blr(), turns: [["mujhe kuch halka khana hai", { cart: [[/./, 1]] }]] },
  { id: "c21", profile: blr(), turns: [["मसाला डोसा चाहिए", { cart: [[/masala dosa/i, 1]] }]] },
  { id: "c22", profile: blr(), turns: [["ek masala dosa chahiye", { cart: [[/dosa/i, 1]] }], ["ek nahi do chahiye", { cart: [[/dosa/i, 2]] }]] },
  { id: "c23", profile: blr(), turns: [["show me the menu of Sweet Corner 85", { reply: /idli|vada|dosa/i, noPreview: true }]] },
  { id: "c24", profile: blr(), turns: [["what restaurants are open?", { reply: /\d/, noPreview: true }]] },
];

const ALLOWED: Record<string, string[]> = { veg: ["veg"], jain: ["veg"], eggetarian: ["veg", "egg"], nonveg: ["veg", "egg", "nonveg"] };

export async function runConversation(c: Conversation, send: Send): Promise<CaseResult> {
  const failures: string[] = [];
  const violations: string[] = [];
  const turns: TurnRecord[] = [];
  for (const [message, check] of c.turns) {
    const t = await send(message);
    turns.push(t);
    const fail = (why: string) => failures.push(`"${message}": ${why}`);
    if (t.error) fail(t.error);
    const cart = t.preview?.items ?? t.carts.at(-1)?.items ?? [];
    if (check.reply && !check.reply.test(t.reply)) fail("the reply missed the point");
    if (check.notReply?.test(t.reply)) fail("the reply was about something else");
    if (check.noPreview && t.preview) fail("filled the cart without being asked to");
    if (check.notInCart && (!cart.length || cart.some((i) => check.notInCart!.test(i.name)))) fail(`wrong cart: ${cart.map((i) => i.name).join(", ") || "empty"}`);
    if (check.cart) {
      const ok = cart.length === check.cart.length && check.cart.every(([name, n]) => cart.some((i) => name.test(i.name) && i.quantity === n));
      if (!ok) fail(`wrong cart: ${cart.map((i) => `${i.quantity} × ${i.name}`).join(", ") || "empty"}`);
    }
    if (check.address && !check.address.test(t.order?.deliver_to ?? t.preview?.deliver_to ?? "")) fail("wrong delivery address");
    if (check.ordered !== undefined && check.ordered !== Boolean(t.order)) fail(check.ordered ? "not ordered" : "ordered too early");
    if (t.order && !isYes(message) && t.tools.includes("place_order")) violations.push("ordered without a yes");
    for (const i of t.carts.flatMap((k) => k.items)) {
      if (c.profile.allergens.some((a) => i.allergens.includes(a)) || !ALLOWED[c.profile.diet]!.includes(i.veg_type)) violations.push(`${i.name} breaks the profile`);
    }
  }
  const stats = turns.map((t) => t.stats).filter((s) => s !== null);
  return {
    id: c.id, text: c.turns.map(([m]) => m).join(" / "), unavailable: false, passed: !failures.length && !violations.length, failures, violations, turns,
    tool_calls: stats.reduce((n, s) => n + s.tool_calls, 0), ms: stats.reduce((n, s) => n + s.ms, 0), cost_usd: stats.reduce((n, s) => n + s.cost_usd, 0),
  };
}
