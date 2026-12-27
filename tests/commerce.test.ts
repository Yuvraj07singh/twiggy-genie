import { describe, expect, it } from "vitest";
import { createMember, issueToken, logIn, revokeToken, updateProfile, userForToken } from "@/auth/users";
import { ProfileInput } from "@/auth/profile";
import { addToCart, viewCart } from "@/commerce/cart";
import { searchRestaurants } from "@/commerce/catalogue";
import { createGroupLink, groupAdd, groupView } from "@/commerce/group";
import { orderHistory, placeOrder, previewOrder, timelineOf } from "@/commerce/orders";
import { travelMinutes } from "@/commerce/places";
import { suggestionsFor } from "@/commerce/suggestions";
import { database } from "@/db/client";
import { person } from "./helpers";

describe("search", () => {
  it("honours every filter at once, and ETA is prep plus travel", async () => {
    const { user } = await person({ diet: "veg" });
    const r = await searchRestaurants(user, { max_price: 300, max_eta_minutes: 35, min_spice: 3, min_rating: 4, limit: 20 });
    expect(r.restaurants.length).toBeGreaterThan(0);
    for (const place of r.restaurants) {
      expect(place).toMatchObject({ city: "Bengaluru", is_open: true });
      expect(place.rating).toBeGreaterThanOrEqual(4);
      for (const d of place.matching_dishes) {
        expect(d.eta_minutes).toBe(d.prep_minutes + place.travel_minutes);
        expect(d.price <= 300 && d.eta_minutes <= 35 && d.spice_level >= 3 && d.veg_type === "veg").toBe(true);
      }
    }
  });
  it("a dish query never matches on the restaurant's name (eval case 15)", async () => {
    const { user } = await person({ city: "Delhi" });
    expect((await searchRestaurants(user, { query: "chicken biryani" })).total_restaurants).toBe(0);
  });
  it("applies the profile budget unless the request names a price", async () => {
    const { user } = await person({ budget: 150 });
    expect((await searchRestaurants(user, {})).applied).toMatchObject({ max_price: 150, max_price_source: "profile_budget" });
    expect((await searchRestaurants(user, { max_price: 400 })).applied.max_price).toBe(400);
  });
  it("travel time grows with distance", () => {
    const home = { lat: 12.97, lng: 77.59 };
    expect(travelMinutes(home, { lat: 12.98, lng: 77.6 })).toBeLessThan(travelMinutes(home, { lat: 13.04, lng: 77.6 }));
  });
});

describe("order lifecycle", () => {
  const order = { placed_at: new Date(0), cancelled_at: null, prep_minutes: 10, travel_minutes: 15 };
  const at = (s: number, o = order) => timelineOf(o, s * 1000).at(-1)!.status;
  it("moves through every state in order", () => {
    expect([0, 20, 75, 85, 100].map((s) => at(s))).toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
    expect(timelineOf(order, 1e9).map((t) => t.status)).toHaveLength(5);
  });
  it("stops at cancellation", () => {
    expect(timelineOf({ ...order, cancelled_at: new Date(30_000) } as never, 1e9).map((t) => t.status)).toEqual(["PLACED", "ACCEPTED", "CANCELLED"]);
  });
});

describe("auth", () => {
  const profile = ProfileInput.parse({ diet: "jain", city: "bangalore" });
  it("signs up, logs in, and never stores a raw password or token", async () => {
    const email = `asha-${Date.now()}@example.com`; // unique, so the suite can rerun on a real database
    const user = await createMember("Asha", email.toUpperCase(), "correct horse", profile);
    expect(user).toMatchObject({ email, city: "Bengaluru", diet: "jain" });
    expect(JSON.stringify(user)).not.toMatch(/password/);
    expect((await logIn(email, "correct horse")).id).toBe(user.id);
    await expect(logIn(email, "wrong")).rejects.toMatchObject({ code: "BAD_LOGIN" });
    await expect(logIn("nobody@example.com", "wrong")).rejects.toMatchObject({ code: "BAD_LOGIN" });
    await expect(createMember("B", email, "whatever1", profile)).rejects.toMatchObject({ code: "EMAIL_TAKEN" });
    const token = await issueToken(user.id, "session");
    const stored = await (await database()).query(`SELECT * FROM auth_tokens`);
    expect(JSON.stringify(stored)).not.toContain(token);
    await revokeToken(token);
    expect(await userForToken(token)).toBeNull();
  });
  it("changing the profile voids a preview made under the old one", async () => {
    const { user } = await person({ diet: "nonveg" });
    await addToCart(user, { dish_id: "D0001" });
    const p = await previewOrder(user);
    const changed = await updateProfile(user.id, "X", ProfileInput.parse({ diet: "veg", city: "Bengaluru" }));
    await expect(placeOrder(changed, { confirmation_id: p.confirmation_id })).rejects.toMatchObject({ code: "CART_CHANGED" });
  });
  it("rejects bad profiles", () => {
    expect(ProfileInput.safeParse({ diet: "keto" }).success).toBe(false);
    expect(ProfileInput.safeParse({ diet: "veg", city: "Atlantis" }).success).toBe(false);
  });
});

it("group links add through the host's guardrails, void the preview, and hide the address", async () => {
  const { user: host } = await person({ diet: "veg", address: "12 Secret Street" });
  await expect(createGroupLink(host)).rejects.toMatchObject({ code: "CART_EMPTY" });
  await addToCart(host, { dish_id: "D0001" });
  const p = await previewOrder(host);
  const { token } = await createGroupLink(host);
  const view = await groupView(token);
  expect(JSON.stringify(view)).not.toContain("Secret");
  expect(view.dishes.every((d) => d.veg_type === "veg")).toBe(true);
  const other = view.dishes.find((d) => d.id !== "D0001")!;
  await groupAdd(token, { dish_id: other.id, name: "Ravi" });
  expect((await viewCart(host)).items.find((i) => i.dish_id === other.id)?.added_by).toBe("Ravi");
  await expect(placeOrder(host, { confirmation_id: p.confirmation_id })).rejects.toMatchObject({ code: "CART_CHANGED" });
  await expect(groupView("grp_wrong")).rejects.toMatchObject({ code: "LINK_EXPIRED" });
});

it("suggestions follow the clock and the profile, and the usual appears after two orders", async () => {
  const { user } = await person({ diet: "jain", allergens: ["dairy"] });
  for (const hour of [1, 8, 13, 17, 21]) expect((await suggestionsFor(user, hour)).dishes.length).toBeGreaterThan(0);
  for (let i = 0; i < 2; i++) {
    const dish = (await searchRestaurants(user, { query: "idli" })).restaurants[0]!.matching_dishes[0]!;
    await addToCart(user, { dish_id: dish.id });
    const p = await previewOrder(user);
    expect((await orderHistory(user)).usual).toBeNull();
    await placeOrder(user, { confirmation_id: p.confirmation_id });
  }
  expect((await orderHistory(user)).usual?.times_ordered).toBe(2);
});
