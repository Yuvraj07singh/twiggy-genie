import { cancelOrder } from "@/commerce/orders";
import { requireUser, route } from "@/http/api";

export const POST = route(async (req, { params }: { params: Promise<{ id: string }> }) =>
  cancelOrder(await requireUser(req), (await params).id));
