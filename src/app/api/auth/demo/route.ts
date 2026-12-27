import { ProfileInput } from "@/auth/profile";
import { createDemoUser } from "@/auth/users";
import { body, route, startSession } from "@/http/api";
import { clientIp, rateLimit } from "@/http/limits";

/** One click, no form: a private guest account with the profile the visitor picked. */
export const POST = route(async (req) => {
  await rateLimit(`demo:${clientIp(req)}`, 20);
  const user = await createDemoUser(await body(req, ProfileInput));
  await startSession(user.id);
  return { user };
});
