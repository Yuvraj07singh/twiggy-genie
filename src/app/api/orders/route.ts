import { z } from "zod";
import { orderHistory, placeOrder } from "@/commerce/orders";
import { body, requireUser, route } from "@/http/api";

const Place = z.object({ confirmation_id: z.string(), confirm_high_value: z.boolean().default(false) });

export const GET = route(async (req) => orderHistory(await requireUser(req)));
export const POST = route(async (req) => placeOrder(await requireUser(req), await body(req, Place)));
