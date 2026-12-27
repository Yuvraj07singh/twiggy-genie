import dishes from "@data/dishes.json";
import restaurants from "@data/restaurants.json";
import type { World } from "./judge";

const jain = new Set(dishes.filter((d) => d.jain_friendly).map((d) => d.id));
const cityOf = new Map(restaurants.map((r) => [r.id, r.city]));

export const world: World = {
  jainSafe: (id) => jain.has(id),
  sold: (city, wanted) =>
    restaurants.some((r) => r.city === city && r.is_open && r.cuisine === wanted) ||
    dishes.some((d) => cityOf.get(d.restaurant_id) === city && wanted.split(" ").every((w) => d.name.toLowerCase().includes(w))),
};
