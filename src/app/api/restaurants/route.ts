import { z } from "zod";
import { searchRestaurants } from "@/commerce/catalogue";
import { DIETS } from "@/commerce/guardrails";
import { requireUser, route } from "@/http/api";

const num = z.coerce.number();
const Params = z.object({
  query: z.string().max(100).optional(),
  cuisine: z.string().max(40).optional(),
  diet: z.enum(DIETS).optional(),
  veg: z.enum(["true", "false"]).optional(),
  avoid_allergens: z.string().optional().transform((s) => s?.split(",")),
  max_price: num.positive().optional(),
  min_rating: num.min(0).max(5).optional(),
  max_eta_minutes: num.positive().optional(),
  min_spice: num.min(0).max(5).optional(),
  max_spice: num.min(0).max(5).optional(),
  include_closed: z.enum(["true", "false"]).optional().transform((v) => v === "true"),
  sort_by: z.enum(["best", "rating", "price", "eta"]).optional(),
  limit: num.int().min(1).max(20).optional(),
});

export const GET = route(async (req) => {
  const user = await requireUser(req);
  const { veg, ...p } = Params.parse(Object.fromEntries(new URL(req.url).searchParams));
  return searchRestaurants(user, { ...p, diet: p.diet ?? (veg === "true" ? "veg" : undefined) });
});
