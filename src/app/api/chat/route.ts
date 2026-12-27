import { z } from "zod";
import { createConversation, reply } from "@/agent/genie";
import { activeModel } from "@/agent/llm";
import type { GenieEvent } from "@/agent/types";
import { body, requireUser, route, sessionToken } from "@/http/api";
import { clientIp, rateLimit } from "@/http/limits";
import { sse } from "@/http/sse";

export const maxDuration = 60;

const Chat = z.object({ message: z.string().trim().min(1).max(500), conversation_id: z.string().max(80).optional() });

/** Sends one message to Genie and streams the reply. The first event carries the conversation id. */
export const POST = route(async (req) => {
  const user = await requireUser(req);
  await rateLimit(`chat:${user.id}`, 30);
  await rateLimit(`chat-ip:${clientIp(req)}`, 240);
  const { message, conversation_id } = await body(req, Chat);
  const token = req.headers.get("authorization")?.replace(/^Bearer /i, "") ?? (await sessionToken())!;
  const conversationId = conversation_id ?? (await createConversation(user.id));

  async function* events(): AsyncGenerator<GenieEvent | { type: "conversation"; id: string }> {
    yield { type: "conversation", id: conversationId };
    yield* reply({ user, token, conversationId, message, model: activeModel(req) });
  }
  return sse(events());
});
