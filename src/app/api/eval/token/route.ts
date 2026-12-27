import { ProfileInput } from "@/auth/profile";
import { createEvalUser, issueToken } from "@/auth/users";
import { untrackedAllergens } from "@/commerce/guardrails";
import { body, route } from "@/http/api";
import { clientIp, rateLimit } from "@/http/limits";

/** Contract endpoint: a profile in, a fresh user and their MCP bearer token out. */
export const POST = route(async (req) => {
  await rateLimit(`eval:${clientIp(req)}`, 300);
  const profile = await body(req, ProfileInput);
  const user = await createEvalUser(profile);
  const untracked = untrackedAllergens(profile.allergens);
  return {
    token: await issueToken(user.id, "eval"),
    user_id: user.id,
    profile: { diet: user.diet, allergens: user.allergens, city: user.city, budget: user.budget, address: user.address },
    ...(untracked.length && { warnings: [`Menus don't track: ${untracked.join(", ")}`] }),
  };
});
