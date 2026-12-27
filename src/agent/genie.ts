import { newId } from "@/auth/crypto";
import type { User } from "@/auth/users";
import { tighten } from "@/commerce/guardrails";
import { database } from "@/db/client";
import { AppError } from "@/http/errors";
import { Channel } from "./channel";
import { costUsd, modelIsResting, modelTurn, restModel, type Model, type Usage } from "./llm";
import { planTurn, preview, rememberPreview } from "./planner";
import { shouldAsk } from "./policy";
import { Toolbox } from "./toolbox";
import type { GenieEvent, GenieState } from "./types";
import { understand, type Understanding } from "./understand";

export interface TurnInput {
  user: User;
  /** The caller's own token: Genie has exactly the caller's rights. */
  token: string;
  conversationId: string;
  message: string;
  model: Model | null;
}

/** One chat turn. Streams events; saves the conversation at the end. */
export function reply(input: TurnInput): AsyncGenerator<GenieEvent> {
  const channel = new Channel<GenieEvent>();
  runTurn(input, channel.push)
    .catch((e) => {
      console.error("turn failed", e);
      channel.push({ type: "error", message: e instanceof AppError ? e.message : "Something went wrong. Nothing was ordered. Try again." });
    })
    .finally(channel.close);
  return channel.drain();
}

async function runTurn({ user, token, conversationId, message, model }: TurnInput, emit: (e: GenieEvent) => void) {
  const started = performance.now();
  const { state, history } = await loadConversation(user.id, conversationId);
  const said = understand(message);
  rememberLimits(user, state, said);
  // "yes" and "ok" carry no language, so they keep the one already in use.
  if (!["yes", "no"].includes(said.intent.kind)) state.hinglish = said.hinglish;

  const tools = await Toolbox.connect(token, state, emit);
  const usage: Usage = { input: 0, output: 0 };
  let text = "";
  const say = (delta: string) => {
    text += delta;
    emit({ type: "text", delta });
  };

  let usedModel = false;
  try {
    if (model && !modelIsResting() && needsModel(said, state)) {
      usedModel = await tryModel();
    }
    if (!usedModel) say(await planTurn({ user, state, tools, said }));
  } finally {
    await tools.close();
  }

  async function tryModel(): Promise<boolean> {
    delete state.asked;
    try {
      for await (const delta of modelTurn(model!, user, state, tools, [...history, { role: "user", content: message }], usage)) say(delta);
    } catch (e) {
      console.error("model failed", e);
      restModel();
      if (!text && !tools.cartTouched) return false; // nothing happened yet: the rule planner takes this turn
      say(" I lost my train of thought there. Here's where we are.");
    }
    // The preview is guaranteed by code. If the model changed the cart and forgot to show it, show it now.
    if (tools.lastPreview) rememberPreview(state, tools.lastPreview);
    else if (tools.cartTouched) {
      const shown = await preview({ user, state, tools, said });
      say(`${text ? " " : ""}${shown}`);
    }
    return text.trim().length > 0;
  }

  await saveTurn(conversationId, state, message, text);
  emit({
    type: "done",
    stats: {
      planner: usedModel ? "model" : "rules", model: usedModel ? model!.label : null, tool_calls: tools.calls,
      ms: Math.round(performance.now() - started), input_tokens: usage.input, output_tokens: usage.output,
      cost_usd: model ? costUsd(model, usage) : 0,
    },
  });
}

/**
 * Which messages go to the language model. Yes, no, tracking and cancelling never do: they are the ones that
 * move money or orders. Neither does a request too vague to act on, so the clarifying question is a code decision too.
 */
function needsModel(said: Understanding, state: GenieState): boolean {
  const { intent } = said;
  if (intent.kind === "yes") return !state.pending; // a yes to something only the model proposed in words
  if (intent.kind === "order") return !shouldAsk(intent.wish, state.asked !== undefined) || !looksLikeAnOrder(said);
  return intent.kind === "swap";
}

/** "is the dosa gluten free?" and "what's good here?" are questions, not vague orders. The model can answer them. */
const looksLikeAnOrder = (said: Understanding) => !said.question;

/** Allergies and diet mentioned in chat stick for the whole conversation, and can only make things stricter. */
function rememberLimits(user: User, state: GenieState, said: Understanding) {
  const limits = tighten(tighten(user, { diet: state.diet, allergens: state.avoid }), said);
  if (limits.diet !== user.diet) state.diet = limits.diet;
  const extra = limits.allergens.filter((a) => !user.allergens.includes(a));
  if (extra.length) state.avoid = extra;
}

// ---------- storage ----------

export async function createConversation(userId: string) {
  const id = newId("cnv");
  await (await database()).query(`INSERT INTO conversations (id, user_id) VALUES ($1, $2)`, [id, userId]);
  return id;
}

async function loadConversation(userId: string, id: string) {
  const db = await database();
  const [row] = await db.query<{ state: GenieState }>(`SELECT state FROM conversations WHERE id = $1 AND user_id = $2`, [id, userId]);
  if (!row) throw new AppError("CONVERSATION_NOT_FOUND", "That conversation doesn't exist.", 404);
  const history = await db.query<{ role: "user" | "assistant"; content: string }>(
    `SELECT role, content FROM (SELECT * FROM messages WHERE conversation_id = $1 ORDER BY id DESC LIMIT 12) m ORDER BY id`, [id]);
  return { state: row.state, history };
}

async function saveTurn(id: string, state: GenieState, user: string, assistant: string) {
  const db = await database();
  await db.query(`INSERT INTO messages (conversation_id, role, content) VALUES ($1,'user',$2), ($1,'assistant',$3)`, [id, user, assistant]);
  await db.query(`UPDATE conversations SET state = $2::jsonb, updated_at = now() WHERE id = $1`, [id, JSON.stringify(state)]);
}
