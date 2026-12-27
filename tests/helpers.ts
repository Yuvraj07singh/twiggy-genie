import { createConversation, reply } from "@/agent/genie";
import type { Model } from "@/agent/llm";
import type { GenieEvent } from "@/agent/types";
import { ProfileInput } from "@/auth/profile";
import { createEvalUser, issueToken } from "@/auth/users";
import { record } from "@/evals/judge";

export async function person(profile: object = {}) {
  const user = await createEvalUser(ProfileInput.parse({ diet: "nonveg", city: "Bengaluru", ...profile }));
  return { user, token: await issueToken(user.id, "eval") };
}

/** A chat with Genie: call it with a message, get the recorded turn. */
export async function chat(profile: object = {}, model: Model | null = null) {
  const { user, token } = await person(profile);
  const conversationId = await createConversation(user.id);
  const say = async (message: string) => {
    const events: GenieEvent[] = [];
    for await (const e of reply({ user, token, conversationId, message, model })) events.push(e);
    return record(message, events);
  };
  return Object.assign(say, { user, token });
}
