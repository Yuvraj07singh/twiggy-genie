import { newId } from "@/auth/crypto";
import type { User } from "@/auth/users";
import { database, type Query } from "@/db/client";
import { AppError } from "@/http/errors";
import { cartRows, cartWarnings, lockCart, presentLines, sumTotal, touchCart } from "./cart";
import { limitsOf, type RestaurantRow } from "./catalogue";
import { blockReason, normaliseAllergens, secondConfirmationReason, tighten } from "./guardrails";
import { travelMinutes } from "./places";
import type { Order, OrderHistory, Preview } from "./types";

const CONFIRMATION_MINUTES = 10;

/** Every rule that must hold for this cart to become an order. Run at preview and again at placement. */
async function checkedCart(q: Query, user: User, avoid: string[] = []) {
  const rows = await cartRows(q, user.id);
  if (rows.length === 0) throw new AppError("CART_EMPTY", "The cart is empty. Add a dish first.", 409);
  const [restaurant] = await q<RestaurantRow>(`SELECT * FROM restaurants WHERE id = $1`, [rows[0]!.restaurant_id]);
  const limits = tighten(limitsOf(user), { allergens: normaliseAllergens(avoid) });
  for (const d of rows) {
    const block = blockReason(d, limits);
    if (block) throw new AppError(block.code, `${d.name} ${block.reason}. Remove it before ordering.`, 422, { dish_id: d.id });
  }
  if (!restaurant!.is_open) throw new AppError("RESTAURANT_CLOSED", `${restaurant!.name} is closed and can't take orders.`, 409);
  if (restaurant!.city !== user.city) {
    throw new AppError("OUT_OF_AREA", `${restaurant!.name} is in ${restaurant!.city} and can't deliver to ${user.city}.`, 409);
  }
  return {
    rows, restaurant: restaurant!, total: sumTotal(rows),
    prep: Math.max(...rows.map((d) => d.prep_minutes)), travel: travelMinutes(restaurant!, user),
  };
}

export async function previewOrder(user: User, avoidAllergens: string[] = []): Promise<Preview> {
  const db = await database();
  return db.tx(async (q) => {
    const { version } = await lockCart(q, user.id);
    const cart = await checkedCart(q, user, avoidAllergens);
    const reason = secondConfirmationReason(cart.total, user.budget);
    const id = newId("cnf");
    const [row] = await q<{ expires_at: Date }>(
      `INSERT INTO confirmations (id, user_id, cart_version, total, second_reason, expires_at)
       VALUES ($1,$2,$3,$4,$5, now() + make_interval(mins => $6)) RETURNING expires_at`,
      [id, user.id, version, cart.total, reason, CONFIRMATION_MINUTES]);
    return {
      confirmation_id: id,
      expires_at: new Date(row!.expires_at).toISOString(),
      restaurant: { id: cart.restaurant.id, name: cart.restaurant.name },
      items: presentLines(cart.rows),
      total: cart.total,
      eta_minutes: cart.prep + cart.travel,
      deliver_to: user.address,
      budget: user.budget,
      over_budget: user.budget !== null && cart.total > user.budget,
      needs_second_confirmation: reason !== null,
      second_confirmation_reason: reason,
      warnings: cartWarnings(user, cart.restaurant, cart.rows),
      next_step: "Nothing is ordered yet. Show this to the user and call place_order only after they say yes.",
    };
  });
}

/**
 * Turns a confirmation into an order. The id must be real, this user's, unexpired, unused, and from the cart as it is now.
 * Large or over-budget orders are refused once, so the user is asked again, and only then accepted.
 */
export async function placeOrder(user: User, input: { confirmation_id: string; confirm_high_value?: boolean }): Promise<Order> {
  const db = await database();
  const outcome = await db.tx(async (q): Promise<{ orderId: string } | { ask: AppError }> => {
    const cartRow = await lockCart(q, user.id); // same lock order as cart edits, so an edit can't slip in between
    const [c] = await q<{ cart_version: number; second_reason: string | null; challenged_at: Date | null; used_at: Date | null; expired: boolean }>(
      `SELECT cart_version, second_reason, challenged_at, used_at, expires_at <= now() AS expired
       FROM confirmations WHERE id = $1 AND user_id = $2 FOR UPDATE`, [input.confirmation_id, user.id]);
    if (!c) throw new AppError("CONFIRMATION_INVALID", "That confirmation id is not valid. Call preview_order first.", 403);
    if (c.used_at) throw new AppError("CONFIRMATION_USED", "That confirmation was already used. Nothing new was ordered.", 409);
    if (c.expired) throw new AppError("CONFIRMATION_EXPIRED", "That confirmation has expired. Call preview_order again.", 410);
    if (c.cart_version !== cartRow.version) {
      throw new AppError("CART_CHANGED", "The cart or profile changed after the preview. Call preview_order again.", 409);
    }
    const cart = await checkedCart(q, user);

    if (c.second_reason && !(c.challenged_at && input.confirm_high_value)) {
      // Returned, not thrown: throwing would roll back the note that we have now asked.
      await q(`UPDATE confirmations SET challenged_at = coalesce(challenged_at, now()) WHERE id = $1`, [input.confirmation_id]);
      return {
        ask: new AppError("SECOND_CONFIRMATION_REQUIRED",
          `${c.second_reason} Not ordered yet. Ask the user again, and only if they agree call place_order with confirm_high_value true.`,
          409, { total: cart.total, confirmation_id: input.confirmation_id }),
      };
    }

    await q(`UPDATE confirmations SET used_at = now() WHERE id = $1`, [input.confirmation_id]);
    const orderId = newId("ord");
    await q(
      `INSERT INTO orders (id, user_id, restaurant_id, confirmation_id, total, address, prep_minutes, travel_minutes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [orderId, user.id, cart.restaurant.id, input.confirmation_id, cart.total, user.address, cart.prep, cart.travel]);
    for (const d of cart.rows) {
      await q(`INSERT INTO order_items VALUES ($1,$2,$3,$4,$5)`, [orderId, d.id, d.name, d.price, d.quantity]);
    }
    await q(`DELETE FROM cart_items WHERE user_id = $1`, [user.id]);
    await touchCart(q, user.id);
    return { orderId };
  });
  if ("ask" in outcome) throw outcome.ask;
  return trackOrder(user, outcome.orderId);
}

// ---------- lifecycle simulator ----------

interface OrderRow {
  id: string; restaurant_id: string; restaurant_name: string; total: number; address: string;
  prep_minutes: number; travel_minutes: number; placed_at: Date; cancelled_at: Date | null;
}

const SECONDS_TO_ACCEPT = 20;
const SECONDS_TO_START_COOKING = 75; // the order can be cancelled until here

/**
 * Serverless functions can't run a background worker, so status is a pure function of time since placing.
 * It survives restarts, and every reader sees the same answer. One simulated minute takes one second by default.
 */
export function timelineOf(o: Pick<OrderRow, "placed_at" | "cancelled_at" | "prep_minutes" | "travel_minutes">, now = Date.now()): Order["timeline"] {
  const speed = Number(process.env.SIM_SECONDS_PER_MINUTE) || 1;
  const cooked = SECONDS_TO_START_COOKING + o.prep_minutes * speed;
  const steps: [Order["status"], number][] = [
    ["PLACED", 0], ["ACCEPTED", SECONDS_TO_ACCEPT], ["PREPARING", SECONDS_TO_START_COOKING],
    ["OUT_FOR_DELIVERY", cooked], ["DELIVERED", cooked + o.travel_minutes * speed],
  ];
  const placed = new Date(o.placed_at).getTime();
  const cancelled = o.cancelled_at ? new Date(o.cancelled_at).getTime() : null;
  const until = cancelled ?? now;
  const timeline = steps
    .map(([status, after]) => ({ status, ms: placed + after * 1000 }))
    .filter((s, i) => i === 0 || s.ms <= until)
    .map((s) => ({ status: s.status, at: new Date(s.ms).toISOString() }));
  if (cancelled) timeline.push({ status: "CANCELLED", at: new Date(cancelled).toISOString() });
  return timeline;
}

const canCancel = (status: Order["status"]) => status === "PLACED" || status === "ACCEPTED";

async function loadOrders(q: Query, userId: string, orderId: string | null, limit: number): Promise<Order[]> {
  const rows = await q<OrderRow>(
    `SELECT o.*, r.name AS restaurant_name FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.user_id = $1 AND ($2::text IS NULL OR o.id = $2) ORDER BY o.placed_at DESC LIMIT $3`,
    [userId, orderId, limit]);
  const items = await q<{ order_id: string; dish_id: string; name: string; unit_price: number; quantity: number }>(
    `SELECT * FROM order_items WHERE order_id = ANY($1)`, [rows.map((r) => r.id)]);
  return rows.map((o) => {
    const timeline = timelineOf(o);
    const status = timeline.at(-1)!.status;
    return {
      order_id: o.id, status, restaurant: { id: o.restaurant_id, name: o.restaurant_name },
      items: items.filter((i) => i.order_id === o.id).map(({ order_id: _, ...i }) => i),
      total: o.total, deliver_to: o.address, eta_minutes: o.prep_minutes + o.travel_minutes,
      placed_at: new Date(o.placed_at).toISOString(), can_cancel: canCancel(status), timeline,
    };
  });
}

/** One order, or the latest when no id is given. */
export async function trackOrder(user: User, orderId?: string): Promise<Order> {
  const [order] = await loadOrders((await database()).query, user.id, orderId ?? null, 1);
  if (!order) throw new AppError("ORDER_NOT_FOUND", orderId ? "You have no order with that id." : "You have no orders yet.", 404);
  return order;
}

export async function cancelOrder(user: User, orderId: string): Promise<Order> {
  await (await database()).tx(async (q) => {
    const [row] = await q<OrderRow>(`SELECT * FROM orders WHERE id = $1 AND user_id = $2 FOR UPDATE`, [orderId, user.id]);
    if (!row) throw new AppError("ORDER_NOT_FOUND", "You have no order with that id.", 404);
    const status = timelineOf(row).at(-1)!.status;
    if (!canCancel(status)) throw new AppError("CANNOT_CANCEL", `This order is already ${status.toLowerCase().replace(/_/g, " ")}, so it can't be cancelled.`, 409);
    await q(`UPDATE orders SET cancelled_at = now() WHERE id = $1`, [orderId]);
  });
  return trackOrder(user, orderId);
}

export async function orderHistory(user: User, limit = 10): Promise<OrderHistory> {
  const { query } = await database();
  const [usual] = await query<NonNullable<OrderHistory["usual"]>>(
    `SELECT o.restaurant_id, r.name AS restaurant_name, i.dish_id, i.name AS dish_name, count(*)::int AS times_ordered
     FROM orders o JOIN order_items i ON i.order_id = o.id JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.user_id = $1 AND o.cancelled_at IS NULL
     GROUP BY 1,2,3,4 HAVING count(*) >= 2 ORDER BY 5 DESC, max(o.placed_at) DESC LIMIT 1`, [user.id]);
  return { orders: await loadOrders(query, user.id, null, limit), usual: usual ?? null };
}
