import { suggestionsFor } from "@/commerce/suggestions";
import { requireUser, route } from "@/http/api";

export const GET = route(async (req) => suggestionsFor(await requireUser(req)));
