import { issueToken, revokeMcpTokens } from "@/auth/users";
import { requireUser, route } from "@/http/api";

/** A new MCP token for the signed-in user. Older ones stop working, so a leaked token is one click to kill. */
export const POST = route(async (req) => {
  const user = await requireUser(req);
  await revokeMcpTokens(user.id);
  return { token: await issueToken(user.id, "mcp") };
});
