import { z } from "zod";
import { ProfileInput } from "@/auth/profile";
import { updateProfile } from "@/auth/users";
import { body, requireUser, route } from "@/http/api";

export const GET = route(async (req) => ({ user: await requireUser(req) }));

export const PUT = route(async (req) => {
  const user = await requireUser(req);
  const input = await body(req, ProfileInput.extend({ name: z.string().trim().min(1).max(60) }));
  return { user: await updateProfile(user.id, input.name, input) };
});
