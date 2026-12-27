import { trackOrder } from "@/commerce/orders";
import { requireUser, route } from "@/http/api";

export const GET = route(async (req, { params }: { params: Promise<{ id: string }> }) =>
  trackOrder(await requireUser(req), (await params).id));
