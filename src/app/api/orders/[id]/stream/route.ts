import type { User } from "@/auth/users";
import { trackOrder } from "@/commerce/orders";
import { requireUser, route } from "@/http/api";
import { sse } from "@/http/sse";

export const maxDuration = 60;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Pushes the order each time its status changes. Ends before the function limit; EventSource then reconnects by itself. */
async function* updates(user: User, orderId: string) {
  const stopAt = Date.now() + 50_000;
  let last = "";
  while (Date.now() < stopAt) {
    const order = await trackOrder(user, orderId);
    if (order.status !== last) yield { type: "order", order };
    last = order.status;
    if (last === "DELIVERED" || last === "CANCELLED") return;
    await sleep(1500);
  }
}

export const GET = route(async (req, { params }: { params: Promise<{ id: string }> }) => {
  const user = await requireUser(req);
  const order = await trackOrder(user, (await params).id); // 404 before the stream opens
  return sse(updates(user, order.order_id));
});
