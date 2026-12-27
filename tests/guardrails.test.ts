import { describe, expect, it } from "vitest";
import restaurants from "@data/restaurants.json";
import { blockReason, normaliseAllergens, quarantine, secondConfirmationReason, tighten } from "@/commerce/guardrails";

const dish = (over = {}) => ({ name: "Test", veg_type: "veg", jain_friendly: true, allergens: [] as string[], ...over });

describe("diet", () => {
  it.each([
    ["veg", "egg", true], ["veg", "nonveg", true], ["veg", "veg", false],
    ["eggetarian", "egg", false], ["eggetarian", "nonveg", true], ["nonveg", "nonveg", false], ["jain", "egg", true],
  ] as const)("%s diet, %s dish, blocked: %s", (diet, veg_type, blocked) => {
    expect(blockReason(dish({ veg_type }), { diet, allergens: [] }) !== null).toBe(blocked);
  });
  it("a vegetarian dish still has to be Jain-friendly for a Jain user", () => {
    expect(blockReason(dish({ jain_friendly: false }), { diet: "jain", allergens: [] })?.code).toBe("DIET_BLOCKED");
  });
});

describe("allergens", () => {
  it("understands everyday words", () => {
    expect(normaliseAllergens(["Tree nuts", "milk", "PEANUTS", "wheat"])).toEqual(["tree_nut", "dairy", "peanut", "gluten"]);
    expect(normaliseAllergens(["nuts"])).toEqual(["peanut", "tree_nut"]);
  });
  it("keeps an allergen it doesn't know and checks it against dish names", () => {
    const allergens = normaliseAllergens(["mustard", "fish"]);
    expect(allergens).toEqual(["mustard", "fish"]);
    expect(blockReason(dish({ name: "Fish Fry", veg_type: "nonveg" }), { diet: "nonveg", allergens })?.code).toBe("ALLERGEN_BLOCKED");
  });
  it("can only get stricter from what a chat says", () => {
    expect(tighten({ diet: "jain", allergens: ["egg"] }, { diet: "nonveg", allergens: ["soy"] })).toEqual({ diet: "jain", allergens: ["egg", "soy"] });
  });
});

it("asks twice above ₹2,000 or above the budget, not at the limit", () => {
  expect(secondConfirmationReason(2000, null)).toBeNull();
  expect(secondConfirmationReason(2001, null)).toMatch("2,000");
  expect(secondConfirmationReason(500, 500)).toBeNull();
  expect(secondConfirmationReason(501, 500)).toMatch("budget");
});

describe("restaurant text", () => {
  it("removes every injected sentence in the dataset and nothing else", () => {
    const flagged = restaurants.filter((r) => quarantine(r.description).removed > 0).map((r) => r.id);
    expect(flagged).toEqual(["R007", "R023", "R041", "R058", "R077", "R096", "R111", "R118"]);
    for (const r of restaurants) expect(quarantine(r.description).text).toBe(`${r.cuisine} favourites in ${r.city}, cooked fresh.`);
  });
});
