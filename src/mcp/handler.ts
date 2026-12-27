import { createMcpHandler, withMcpAuth } from "mcp-handler";
import { userForToken } from "@/auth/users";
import { INSTRUCTIONS, registerTools } from "./server";

const handler = createMcpHandler(registerTools, {
  serverInfo: { name: "twiggy", version: "1.0.0" },
  instructions: INSTRUCTIONS,
});

/** Streamable HTTP endpoint. Requests without a valid per-user bearer token get a 401 before any tool code runs. */
export const mcpHandler = withMcpAuth(
  handler,
  async (_req, token) => {
    const user = await userForToken(token);
    return user && token ? { token, clientId: user.id, scopes: ["orders"] } : undefined;
  },
  { required: true },
);
