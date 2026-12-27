import { z } from "zod";
import { DIETS, normaliseAllergens, type Diet } from "@/commerce/guardrails";
import { CITIES, findArea, findCity } from "@/commerce/places";

const DIET_ALIASES: Record<string, Diet> = {
  veg: "veg", vegetarian: "veg", "pure veg": "veg", jain: "jain",
  egg: "eggetarian", eggetarian: "eggetarian", eggitarian: "eggetarian", eggiterian: "eggetarian",
  nonveg: "nonveg", "non-veg": "nonveg", "non veg": "nonveg", "non-vegetarian": "nonveg", nonvegetarian: "nonveg", non_veg: "nonveg",
};

const diet = z.string().transform((v, ctx) => {
  const found = DIET_ALIASES[v.trim().toLowerCase()];
  if (!found) {
    ctx.addIssue({ code: "custom", message: `diet must be one of ${DIETS.join(", ")}` });
    return z.NEVER;
  }
  return found;
});

const city = z.string().transform((v, ctx) => {
  const found = findCity(v);
  if (!found) {
    ctx.addIssue({ code: "custom", message: `city must be one of ${CITIES.join(", ")}` });
    return z.NEVER;
  }
  return found;
});

/** Body of POST /api/eval/token, and the shared part of sign up and profile edits. */
export const ProfileInput = z.object({
  diet: diet.default("nonveg"),
  allergens: z.array(z.string().max(40)).max(20).nullish().transform((a) => normaliseAllergens(a ?? [])),
  city: city.default("Bengaluru"),
  budget: z.coerce.number().int().positive().max(100_000).nullish().transform((b) => b ?? null),
  area: z.string().max(60).nullish(),
  address: z.string().trim().max(200).nullish(),
});
export type ProfileInput = z.output<typeof ProfileInput>;

/** Fills in the map point and a readable address for a profile. */
export function locate(p: ProfileInput) {
  const area = findArea(p.city, p.area);
  const line = p.address?.trim();
  return { city: p.city, area: area.name, lat: area.lat, lng: area.lng, address: line || `${area.name}, ${p.city}` };
}
