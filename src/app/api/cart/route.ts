import { z } from "zod";
import { addToCart, clearCart, MAX_QUANTITY, setQuantity, viewCart } from "@/commerce/cart";
import { body, requireUser, route } from "@/http/api";

const Add = z.object({ dish_id: z.string(), quantity: z.number().int().min(1).max(MAX_QUANTITY).default(1), replace_cart: z.boolean().default(false) });
const Change = z.object({ dish_id: z.string(), quantity: z.number().int().min(0).max(MAX_QUANTITY) });

export const GET = route(async (req) => viewCart(await requireUser(req)));
export const POST = route(async (req) => addToCart(await requireUser(req), await body(req, Add)));
export const PATCH = route(async (req) => {
  const user = await requireUser(req);
  const { dish_id, quantity } = await body(req, Change);
  return setQuantity(user, dish_id, quantity);
});
export const DELETE = route(async (req) => clearCart(await requireUser(req)));
