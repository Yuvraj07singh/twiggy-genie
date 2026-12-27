import type { User } from "@/auth/users";
import { database } from "@/db/client";
import { AppError } from "@/http/errors";
import { blockReason, normaliseAllergens, quarantine, tighten, type Diet, type Limits } from "./guardrails";
import { distanceKm, travelMinutes } from "./places";
import type { Dish, Menu, Restaurant, SearchResult } from "./types";

export interface RestaurantRow {
  id: string; name: string; city: string; cuisine: string; description: string; lat: number; lng: number;
  rating: number; open_hours: string; is_open: boolean; price_band: number;
}
export interface DishRow {
  id: string; restaurant_id: string; name: string; veg_type: Dish["veg_type"]; jain_friendly: boolean;
  spice_level: number; allergens: string[]; price: number; prep_minutes: number; rating: number;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** The only way restaurant rows leave the commerce layer, so raw descriptions cannot slip out. */
export function presentRestaurant(r: RestaurantRow, user: User): Restaurant {
  const description = quarantine(r.description);
  return {
    id: r.id, name: quarantine(r.name).text || r.id, city: r.city, cuisine: r.cuisine,
    description: description.text, description_flagged: description.removed > 0,
    rating: round1(r.rating), is_open: r.is_open, open_hours: r.open_hours, price_band: r.price_band,
    distance_km: round1(distanceKm(r, user)), travel_minutes: travelMinutes(r, user),
  };
}

export function presentDish(d: DishRow, travel: number): Dish {
  return {
    id: d.id, name: quarantine(d.name).text || d.id, veg_type: d.veg_type, jain_friendly: d.jain_friendly,
    spice_level: d.spice_level, allergens: d.allergens, price: d.price, prep_minutes: d.prep_minutes,
    eta_minutes: d.prep_minutes + travel, rating: round1(d.rating),
  };
}

export const limitsOf = (user: User): Limits => ({ diet: user.diet, allergens: user.allergens });

export interface SearchInput {
  query?: string;
  restaurant_id?: string;
  cuisine?: string;
  diet?: Diet;
  avoid_allergens?: string[];
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  min_spice?: number;
  max_spice?: number;
  include_closed?: boolean;
  sort_by?: "best" | "rating" | "price" | "eta";
  limit?: number;
}

const tokens = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean).map((t) => (t.length > 3 ? t.replace(/s$/, "") : t));

/** Restaurants in the user's city with the dishes that fit. Dishes the user must not eat are never returned. */
export async function searchRestaurants(user: User, input: SearchInput): Promise<SearchResult> {
  const db = await database();
  const limits = tighten(limitsOf(user), { diet: input.diet, allergens: normaliseAllergens(input.avoid_allergens ?? []) });
  const maxPrice = input.max_price ?? user.budget;

  const restaurants = await db.query<RestaurantRow>(
    `SELECT * FROM restaurants
     WHERE city = $1 AND (is_open OR $2) AND rating >= $3 - 0.001
       AND ($4::text IS NULL OR cuisine ILIKE $4) AND ($5::text IS NULL OR id = $5)`,
    [user.city, input.include_closed ?? false, input.min_rating ?? 0, input.cuisine?.trim() || null, input.restaurant_id ?? null],
  );
  const dishes = await db.query<DishRow>(`SELECT * FROM dishes WHERE restaurant_id = ANY($1)`, [restaurants.map((r) => r.id)]);

  const wanted = tokens(input.query ?? "");
  const has = (words: string[]) => wanted.every((w) => words.includes(w));
  // The words must all describe the dish, or all describe the place. Mixing the two once turned
  // "chicken biryani" into a Chicken Kathi Roll from "Biryani Express" (eval case 15).
  const dishNamed = new Set(dishes.filter((d) => has(tokens(d.name))).map((d) => d.id));
  const placeNamed = (r: RestaurantRow) => has(tokens(r.cuisine)) || (wanted.length > 1 && has(tokens(r.name)));
  const hidden = new Map<string, number>();
  const results = restaurants.map((r) => {
    const travel = travelMinutes(r, user);
    const fits = dishes.filter((d) => {
      if (d.restaurant_id !== r.id) return false;
      if (wanted.length && !(dishNamed.size ? dishNamed.has(d.id) : placeNamed(r))) return false;
      const block = blockReason(d, limits);
      if (block) {
        hidden.set(block.reason, (hidden.get(block.reason) ?? 0) + 1);
        return false;
      }
      return (
        (maxPrice === null || d.price <= maxPrice) &&
        (input.max_eta_minutes === undefined || d.prep_minutes + travel <= input.max_eta_minutes) &&
        (input.min_spice === undefined || d.spice_level >= input.min_spice) &&
        (input.max_spice === undefined || d.spice_level <= input.max_spice)
      );
    });
    const by = input.sort_by ?? "best";
    fits.sort((a, b) =>
      by === "price" ? a.price - b.price : by === "eta" ? a.prep_minutes - b.prep_minutes : b.rating - a.rating || a.price - b.price,
    );
    return { row: r, travel, fits };
  }).filter((x) => x.fits.length > 0);

  const score = (x: (typeof results)[number]) => {
    const top = x.fits[0]!;
    switch (input.sort_by ?? "best") {
      case "price": return top.price;
      case "eta": return top.prep_minutes + x.travel;
      case "rating": return -x.row.rating;
      // "best" trades quality against waiting: 20 minutes costs about one star.
      default: return -(x.row.rating + top.rating) + (top.prep_minutes + x.travel) / 20;
    }
  };
  results.sort((a, b) => score(a) - score(b));

  return {
    city: user.city,
    applied: {
      diet: limits.diet,
      excluded_allergens: limits.allergens,
      max_price: maxPrice,
      max_price_source: input.max_price !== undefined ? "request" : user.budget !== null ? "profile_budget" : "none",
    },
    total_restaurants: results.length,
    restaurants: results.slice(0, input.limit ?? 5).map(({ row, travel, fits }) => ({
      ...presentRestaurant(row, user),
      matching_dish_count: fits.length,
      matching_dishes: fits.slice(0, 5).map((d) => presentDish(d, travel)),
    })),
    hidden: [...hidden].map(([reason, n]) => ({ reason, dishes: n })).sort((a, b) => b.dishes - a.dishes),
  };
}

export async function getRestaurantRow(id: string): Promise<RestaurantRow> {
  const [row] = await (await database()).query<RestaurantRow>(`SELECT * FROM restaurants WHERE id = $1`, [id]);
  if (!row) throw new AppError("RESTAURANT_NOT_FOUND", `There is no restaurant with id ${id}.`, 404);
  return row;
}

/** The full menu. Blocked dishes stay visible but marked, so an agent can explain a refusal. */
export async function getMenu(user: User, restaurantId: string): Promise<Menu> {
  const row = await getRestaurantRow(restaurantId);
  const dishes = await (await database()).query<DishRow>(`SELECT * FROM dishes WHERE restaurant_id = $1 ORDER BY id`, [row.id]);
  const travel = travelMinutes(row, user);
  return {
    restaurant: presentRestaurant(row, user),
    dishes: dishes.map((d) => {
      const reason = blockReason(d, limitsOf(user))?.reason ?? (row.is_open ? null : "restaurant is closed");
      return { ...presentDish(d, travel), orderable: reason === null, blocked_reason: reason };
    }),
  };
}

/** Name and cuisine only: used by Genie to resolve "order from ..." to an id. */
export async function restaurantNames(city: string) {
  return (await database()).query<{ id: string; name: string; is_open: boolean; cuisine: string }>(
    `SELECT id, name, is_open, cuisine FROM restaurants WHERE city = $1 ORDER BY id`, [city]);
}
