import { previewOrder } from "@/commerce/orders";
import { requireUser, route } from "@/http/api";

export const POST = route(async (req) => previewOrder(await requireUser(req)));
