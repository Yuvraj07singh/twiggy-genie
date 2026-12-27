import { describe, expect, it } from "vitest";
import { clarity, shouldAsk } from "@/agent/policy";
import { isYes, understand } from "@/agent/understand";

const wish = (text: string) => {
  const { intent } = understand(text);
  if (intent.kind !== "order") throw new Error(`expected an order, got ${intent.kind}`);
  return intent.wish;
};

describe("yes", () => {
  it.each(["yes", "Yes please!", "yes, place the order", "haan", "haan bhai kar do", "ok go ahead", "theek hai", "order it"])("%s", (t) => expect(isYes(t)).toBe(true));
  it.each(["yes but make it two", "yes without onion", "no", "please", "it", "yes?? what is in it", "yesterday", "order it from somewhere else", "ok what about dessert"])("not: %s", (t) => expect(isYes(t)).toBe(false));
});

describe("requests", () => {
  it("separates time, money and quantity", () => {
    expect(wish("order something spicy under 300 that arrives in 30 minutes, no peanuts")).toMatchObject({ minSpice: 3, maxTotal: 300, maxEta: 30 });
    expect(wish("order something spicy under 300 that arrives in 30 minutes").quantity).toBeUndefined();
    expect(wish("10 paneer biryanis for the office")).toMatchObject({ quantity: 10, dish: "paneer biryani" });
    expect(wish("chicken biryani for two").quantity).toBe(2);
  });
  it("reads Hinglish", () => {
    expect(wish("300 ke andar kuch teekha mangwa do")).toMatchObject({ maxTotal: 300, minSpice: 3 });
    expect(wish("do masala dosa chahiye")).toMatchObject({ quantity: 2, dish: "masala dosa" });
    expect(wish("bina pyaaz lehsun ka khana").statedDiet).toBe("jain");
    expect(wish("मसाला डोसा चाहिए").dish).toBe("masala dosa");
  });
  it("collects allergens without treating them as dishes", () => {
    const u = understand("fried rice, no eggs or soy, and I'm allergic to peanuts");
    expect(u.allergens.sort()).toEqual(["egg", "peanut", "soy"]);
    expect(u.intent).toMatchObject({ kind: "order", wish: { dish: "fried rice" } });
  });
  it("tells a dish from a person", () => {
    expect(understand("3 veg biryani").diet).toBeUndefined();
    expect(understand("I'm vegetarian, get me biryani").diet).toBe("veg");
  });
  it("asking about an allergen doesn't claim an allergy", () => expect(understand("is the dosa gluten free?").allergens).toEqual([]));
  it("non veg is never read as veg", () => expect(understand("something non veg").diet).toBeUndefined());
});

describe("edits", () => {
  it.each([
    ["make it two", { kind: "set_quantity", quantity: 2, relative: false }],
    ["make the dosa 3", { kind: "set_quantity", quantity: 3, target: "dosa" }],
    ["one more", { kind: "set_quantity", quantity: 1, relative: true }],
    ["isko do kar do", { kind: "set_quantity", quantity: 2 }],
    ["swap the paneer for something less spicy", { kind: "swap", target: "paneer", relative: "less_spicy" }],
    ["paneer ki jagah kuch kam teekha", { kind: "swap", target: "paneer", relative: "less_spicy" }],
    ["something cheaper", { kind: "swap", relative: "cheaper" }],
    ["remove the gulab jamun", { kind: "remove", target: "gulab jamun" }],
    ["cancel my order", { kind: "cancel_order" }],
    ["where is my order?", { kind: "track" }],
    ["my usual please", { kind: "usual" }],
  ])("%s", (text, expected) => expect(understand(text).intent).toMatchObject(expected));
});

it("asks only when there is too little to go on, and only once", () => {
  expect(shouldAsk(wish("something nice"), false)).toBe(true);
  expect(shouldAsk(wish("something nice"), true)).toBe(false);
  expect(shouldAsk(wish("jain food, gluten free"), false)).toBe(false);
  expect(clarity(wish("something spicy under 300"))).toBe(3);
});
