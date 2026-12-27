import { revokeToken } from "@/auth/users";
import { endSessionCookie, route, sessionToken } from "@/http/api";

export const POST = route(async () => {
  const token = await sessionToken();
  if (token) await revokeToken(token);
  await endSessionCookie();
  return { ok: true };
});
