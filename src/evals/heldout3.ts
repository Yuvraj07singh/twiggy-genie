import type { Conversation } from "./conversations";

const at = (city: string, diet = "veg", allergens: string[] = [], budget?: number) => ({ diet, allergens, city, budget });

/** A third held-out batch, written after the second round of fixes and scored once. */
export const HELD_OUT_FINAL: Conversation[] = [
  { id: "f1", profile: at("Bengaluru", "nonveg"), turns: [["get me three dosas and two plates of butter chicken", { reply: /no single place|separate/i, noPreview: true }]] },
  { id: "f2", profile: at("Chennai"), turns: [["is anything open for a late night snack", { reply: /₹|open/i, noPreview: true }]] },
  { id: "f3", profile: at("Mumbai", "nonveg"), turns: [["mutton biryani", {}], ["my dad is allergic to peanuts so be careful", { cart: [[/mutton biryani/i, 1]] }]] },
  { id: "f4", profile: at("Delhi"), turns: [["pani puri", {}], ["double it", { cart: [[/pani puri/i, 2]] }], ["too much, bring it back to one", { cart: [[/pani puri/i, 1]] }]] },
  { id: "f5", profile: at("Pune"), turns: [["paneer butter masala", {}], ["can I get it delivered to Hadapsar", { address: /hadapsar/i }]] },
  { id: "f6", profile: at("Hyderabad", "eggetarian"), turns: [["egg biryani and gulab jamun", { cart: [[/egg biryani/i, 1]], reply: /gulab jamun/i }]] },
  { id: "f7", profile: at("Bengaluru"), turns: [["which one is cheaper, masala dosa or chole bhature?", { reply: /₹/, noPreview: true }]] },
  { id: "f8", profile: at("Mumbai", "veg", ["dairy"]), turns: [["something without paneer", { cart: [[/./, 1]], notInCart: /paneer/i }]] },
  { id: "f9", profile: at("Chennai", "nonveg"), turns: [["crab", { cart: [[/crab/i, 1]] }], ["no wait, prawns", { cart: [[/prawn/i, 1]] }]] },
  { id: "f10", profile: at("Delhi", "nonveg"), turns: [["butter chicken", {}], ["what's the rating of this place?", { reply: /\d\.\d/, cart: [[/butter chicken/i, 1]] }]] },
  { id: "f11", profile: at("Bengaluru"), turns: [["kuch bhi chalega", { reply: /\?/ }], ["dosa hi de do", { cart: [[/dosa/i, 1]] }]] },
  { id: "f12", profile: at("Pune", "nonveg"), turns: [["veg hakka noodles", {}], ["yes please go ahead", { ordered: true }], ["has it been accepted yet?", { reply: /order/i, noPreview: true }]] },
  { id: "f13", profile: at("Mumbai"), turns: [["i want pasta or noodles", { reply: /pasta/i, cart: [[/noodles/i, 1]] }]] },
  { id: "f14", profile: at("Hyderabad", "nonveg"), turns: [["food for 6, mix of veg and non veg biryani", { reply: /\?/ }]] },
  { id: "f15", profile: at("Delhi", "veg", [], 300), turns: [["aloo paratha 4 plates", { cart: [[/aloo paratha/i, 4]] }], ["yes", { ordered: false, reply: /budget|again/i }]] },
  { id: "f16", profile: at("Chennai"), turns: [["masala dosa", {}], ["nevermind", { noPreview: true }], ["yes", { ordered: false }]] },
];
