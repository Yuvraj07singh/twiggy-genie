import { z } from "zod";
import { ProfileInput } from "@/auth/profile";
import { createMember } from "@/auth/users";
import { body, route, startSession } from "@/http/api";
import { clientIp, rateLimit } from "@/http/limits";

const SignUp = ProfileInput.extend({
  name: z.string().trim().min(1, "Enter your name").max(60),
  email: z.email("Enter a valid email").max(200),
  password: z.string().min(8, "Use at least 8 characters").max(200),
});

export const POST = route(async (req) => {
  await rateLimit(`auth:${clientIp(req)}`, 20);
  const input = await body(req, SignUp);
  const user = await createMember(input.name, input.email, input.password, input);
  await startSession(user.id);
  return { user };
});
