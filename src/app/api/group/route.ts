import { createGroupLink } from "@/commerce/group";
import { requireUser, route } from "@/http/api";

export const POST = route(async (req) => createGroupLink(await requireUser(req)));
