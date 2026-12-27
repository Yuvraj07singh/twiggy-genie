import { getMenu } from "@/commerce/catalogue";
import { requireUser, route } from "@/http/api";

export const GET = route(async (req, { params }: { params: Promise<{ id: string }> }) =>
  getMenu(await requireUser(req), (await params).id));
