import type { User } from "@/auth/users";
import { database, type Query } from "@/db/client";
import { AppError } from "@/http/errors";
import { limitsOf, type DishRow, type RestaurantRow } from "./catalogue";
import { blockReason, normaliseAllergens, tighten, untrackedAllergens } from "./guardrails";
import { travelMinutes } from "./places";
import type { Cart } from "./types";

export const MAX_QUANTITY = 50;

/** Locks this user's cart row for the transaction, creating it on first use. */
export async function lockCart(q: Query, userId: string) {
  await q(`INSERT INTO carts (user_id) VALUES ($1) ON CONFLICT DO NOTHING`, [userId]);
  const [cart] = await q<{ restaurant_id: string | null; version: number }>(
    `SELECT restaurant_id, version FROM carts WHERE user_id = $1 FOR UPDATE`, [userId]);
  return cart!;
}

export interface AddInput {
  dish_id: string;
  quantity?: number;
  replace_cart?: boolean;
  avoid_allergens?: string[];
  added_by?: string;
}

/** The checkpoint every item passes, whether it comes from Genie, an MCP client, the REST API or a friend's link. */
export async function addToCart(user: User, input: AddInput): Promise<Cart> {
  const quantity = input.quantity ?? 1;
  const db = await database();
  await db.tx(async (q) => {
    const [dish] = await q<DishRow & { restaurant_name: string; is_open: boolean }>(
      `SELECT d.*, r.name AS restaurant_name, r.is_open FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE d.id = $1`,
      [input.dish_id]);
    if (!dish) throw new AppError("DISH_NOT_FOUND", `There is no dish with id ${input.dish_id}.`, 404);

    const limits = tighten(limitsOf(user), { allergens: normaliseAllergens(input.avoid_allergens ?? []) });
    const block = blockReason(dish, limits);
    if (block) {
      throw new AppError(block.code, `${dish.name} ${block.reason}, so it was not added. Offer a dish that is safe for this user.`, 422, { dish_id: dish.id });
    }
    if (!dish.is_open) {
      throw new AppError("RESTAURANT_CLOSED", `${dish.restaurant_name} is closed and can't take orders.`, 409, { restaurant_id: dish.restaurant_id });
    }

    const cart = await lockCart(q, user.id);
    const otherRestaurant = cart.restaurant_id !== null && cart.restaurant_id !== dish.restaurant_id;
    if (otherRestaurant && !input.replace_cart) {
      throw new AppError("DIFFERENT_RESTAURANT", "The cart has items from another restaurant. One order is one restaurant: call again with replace_cart true to start over.", 409, { cart_restaurant_id: cart.restaurant_id });
    }
    if (input.replace_cart) await q(`DELETE FROM cart_items WHERE user_id = $1`, [user.id]);

    const [line] = await q<{ quantity: number }>(`SELECT quantity FROM cart_items WHERE user_id = $1 AND dish_id = $2`, [user.id, dish.id]);
    if ((line?.quantity ?? 0) + quantity > MAX_QUANTITY) {
      throw new AppError("TOO_MANY", `The limit is ${MAX_QUANTITY} of one dish per order.`);
    }
    await q(
      `INSERT INTO cart_items (user_id, dish_id, quantity, added_by) VALUES ($1,$2,$3,$4)
       ON CONFLICT (user_id, dish_id) DO UPDATE SET quantity = cart_items.quantity + excluded.quantity`,
      [user.id, dish.id, quantity, input.added_by ?? null]);
    await q(`UPDATE carts SET restaurant_id = $2, version = version + 1 WHERE user_id = $1`, [user.id, dish.restaurant_id]);
  });
  return viewCart(user);
}

/** Sets an exact quantity. Zero removes the line. */
export async function setQuantity(user: User, dishId: string, quantity: number): Promise<Cart> {
  const db = await database();
  await db.tx(async (q) => {
    await lockCart(q, user.id);
    const changed = quantity === 0
      ? await q(`DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2 RETURNING dish_id`, [user.id, dishId])
      : await q(`UPDATE cart_items SET quantity = $3 WHERE user_id = $1 AND dish_id = $2 RETURNING dish_id`, [user.id, dishId, quantity]);
    if (changed.length === 0) throw new AppError("NOT_IN_CART", `${dishId} is not in the cart.`, 404);
    await touchCart(q, user.id);
  });
  return viewCart(user);
}

export async function clearCart(user: User): Promise<Cart> {
  await (await database()).tx(async (q) => {
    await lockCart(q, user.id);
    await q(`DELETE FROM cart_items WHERE user_id = $1`, [user.id]);
    await touchCart(q, user.id);
  });
  return viewCart(user);
}

/** Bumps the version (which voids earlier previews) and forgets the restaurant once the cart is empty. */
export async function touchCart(q: Query, userId: string) {
  await q(
    `UPDATE carts SET version = version + 1,
       restaurant_id = CASE WHEN EXISTS (SELECT 1 FROM cart_items WHERE user_id = $1) THEN restaurant_id END
     WHERE user_id = $1`, [userId]);
}

export type CartRow = DishRow & { quantity: number; added_by: string | null };

export const cartRows = (q: Query, userId: string) =>
  q<CartRow>(
    `SELECT d.*, c.quantity, c.added_by FROM cart_items c JOIN dishes d ON d.id = c.dish_id WHERE c.user_id = $1 ORDER BY c.position`,
    [userId]);

export const presentLines = (rows: CartRow[]): Cart["items"] =>
  rows.map((d) => ({
    dish_id: d.id, name: d.name, veg_type: d.veg_type, jain_friendly: d.jain_friendly, spice_level: d.spice_level, allergens: d.allergens,
    unit_price: d.price, quantity: d.quantity, line_total: d.price * d.quantity, added_by: d.added_by,
  }));

export const sumTotal = (rows: CartRow[]) => rows.reduce((sum, d) => sum + d.price * d.quantity, 0);

export async function viewCart(user: User): Promise<Cart> {
  const { query } = await database();
  const rows = await cartRows(query, user.id);
  if (rows.length === 0) {
    return { restaurant: null, items: [], item_count: 0, total: 0, eta_minutes: null, budget: user.budget, over_budget: false, warnings: [] };
  }
  const [r] = await query<RestaurantRow>(`SELECT * FROM restaurants WHERE id = $1`, [rows[0]!.restaurant_id]);
  const total = sumTotal(rows);
  return {
    restaurant: { id: r!.id, name: r!.name, is_open: r!.is_open },
    items: presentLines(rows),
    item_count: rows.reduce((n, d) => n + d.quantity, 0),
    total,
    eta_minutes: Math.max(...rows.map((d) => d.prep_minutes)) + travelMinutes(r!, user), // dishes cook side by side
    budget: user.budget,
    over_budget: user.budget !== null && total > user.budget,
    warnings: cartWarnings(user, r!, rows),
  };
}

export function cartWarnings(user: User, r: RestaurantRow, rows: CartRow[]) {
  const warnings: string[] = [];
  for (const d of rows) {
    const block = blockReason(d, limitsOf(user)); // the profile may have changed since the dish was added
    if (block) warnings.push(`${d.name} ${block.reason}. Remove it before ordering.`);
  }
  if (r.city !== user.city) warnings.push(`${r.name} is in ${r.city} and can't deliver to ${user.city}.`);
  const unknown = untrackedAllergens(user.allergens);
  if (unknown.length) warnings.push(`Menus don't track ${unknown.join(", ").replace(/_/g, " ")}. Check with the restaurant.`);
  return warnings;
}
