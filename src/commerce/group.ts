import { newSecret, sha256 } from "@/auth/crypto";
import type { User } from "@/auth/users";
import { database } from "@/db/client";
import { AppError } from "@/http/errors";
import { addToCart, viewCart } from "./cart";
import { getMenu } from "./catalogue";

const LINK_HOURS = 3;

/** A link friends can use to add dishes to the host's cart. They can add, but never see the address or place the order. */
export async function createGroupLink(host: User) {
  const cart = await viewCart(host);
  if (!cart.restaurant) throw new AppError("CART_EMPTY", "Pick your first dish, then share the cart so friends can add from the same restaurant.", 409);
  const db = await database();
  const token = newSecret("grp");
  await db.query(`DELETE FROM group_links WHERE user_id = $1`, [host.id]);
  await db.query(`INSERT INTO group_links VALUES ($1, $2, now() + make_interval(hours => $3))`, [sha256(token), host.id, LINK_HOURS]);
  return { token };
}

async function hostOf(token: string): Promise<User> {
  const [host] = await (await database()).query<User>(
    `SELECT u.* FROM group_links g JOIN users u ON u.id = g.user_id WHERE g.token_hash = $1 AND g.expires_at > now()`, [sha256(token)]);
  if (!host) throw new AppError("LINK_EXPIRED", "This group link has expired. Ask your friend for a new one.", 404);
  return host;
}

/** What a friend sees: the shared cart, and the dishes the host's rules allow. */
export async function groupView(token: string) {
  const host = await hostOf(token);
  const cart = await viewCart(host);
  const base = { host: host.name.split(" ")[0]!, rules: { diet: host.diet, allergens: host.allergens } };
  if (!cart.restaurant) return { ...base, restaurant: null, items: [], total: 0, dishes: [] };
  const menu = await getMenu(host, cart.restaurant.id);
  return {
    ...base,
    restaurant: cart.restaurant.name,
    items: cart.items.map((i) => ({ name: i.name, quantity: i.quantity, line_total: i.line_total, added_by: i.added_by })),
    total: cart.total,
    dishes: menu.dishes.filter((d) => d.orderable).map((d) => ({ id: d.id, name: d.name, price: d.price, veg_type: d.veg_type, spice_level: d.spice_level, allergens: d.allergens })),
  };
}
export type GroupView = Awaited<ReturnType<typeof groupView>>;

/** Goes through the same addToCart checks as everything else, and bumps the cart version, which voids the host's old preview. */
export async function groupAdd(token: string, input: { dish_id: string; name: string }) {
  const host = await hostOf(token);
  const cart = await viewCart(host);
  if (!cart.restaurant) throw new AppError("CART_EMPTY", "This order was already placed or cleared.", 409);
  await addToCart(host, { dish_id: input.dish_id, quantity: 1, added_by: input.name });
  return groupView(token);
}
