import { z } from "zod";
import { logIn } from "@/auth/users";
import { body, route, startSession } from "@/http/api";
import { clientIp, rateLimit } from "@/http/limits";

const LogIn = z.object({ email: z.string().max(200), password: z.string().max(200) });

export const POST = route(async (req) => {
  await rateLimit(`auth:${clientIp(req)}`, 20);
  const { email, password } = await body(req, LogIn);
  const user = await logIn(email, password);
  await startSession(user.id);
  return { user };
});
