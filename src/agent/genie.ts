import { newId } from "@/auth/crypto";
import type { User } from "@/auth/users";
import { tighten, type Limits } from "@/commerce/guardrails";
import { database } from "@/db/client";
import { AppError } from "@/http/errors";
import { Channel } from "./channel";
import { costUsd, modelIsResting, modelTurn, restModel, type Model, type Usage } from "./llm";
import { applyNewLimits, planTurn, preview, rememberPreview } from "./planner";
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
  const limitsBefore = JSON.stringify([state.diet, state.avoid]);
  const limits = rememberLimits(user, state, said);
  // "yes" and "ok" carry no language, so they keep the one already in use.
  if (!["yes", "no"].includes(said.intent.kind)) state.hinglish = said.hinglish;

  const tools = await Toolbox.connect(token, state, emit);
  const usage: Usage = { input: 0, output: 0 };
  let text = "";
  const say = (delta: string) => {
    if (!delta) return;
    text += delta;
    emit({ type: "text", delta });
  };

  let usedModel = false;
  try {
    if (JSON.stringify([state.diet, state.avoid]) !== limitsBefore) say(await applyNewLimits({ user, state, tools, said, emit }, limits));
    if (model && !modelIsResting() && needsModel(said, state)) {
      usedModel = await tryModel();
    }
    if (!usedModel) say(await planTurn({ user, state, tools, said, emit }));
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
      const shown = await preview({ user, state, tools, said, emit });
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
 * Which messages go to the language model. Yes, no, tracking, cancelling, address and quantity changes never do:
 * they move orders, and code gets them exactly right. A plainly vague request ("something nice") doesn't either, so the
 * clarifying question stays a code decision. Anything with words the rules didn't recognise does go to the model.
 */
function needsModel(said: Understanding, state: GenieState): boolean {
  const { intent } = said;
  if (intent.kind === "yes") return !state.pending; // a yes to something only the model proposed in words
  if (intent.kind === "order") return !shouldAsk(intent.wish, state.asked !== undefined) || said.question || said.unknown.length > 0;
  return ["swap", "ask", "chat", "places", "menu"].includes(intent.kind);
}

/** Allergies and diet mentioned in chat stick for the whole conversation, and can only make things stricter. */
function rememberLimits(user: User, state: GenieState, said: Understanding): Limits {
  // Someone can take back what they said in chat. What is saved on the profile stays until they edit the profile.
  const avoid = (state.avoid ?? []).filter((a) => !said.retracted.includes(a));
  const limits = tighten(tighten(user, { diet: state.diet, allergens: avoid }), said);
  if (limits.diet !== user.diet) state.diet = limits.diet;
  const extra = limits.allergens.filter((a) => !user.allergens.includes(a));
  state.avoid = extra.length ? extra : undefined;
  return limits;
}

// ---------- storage ----------

export async function createConversation(userId: string) {
  const id = newId("cnv");
  await (await database()).query(`INSERT INTO conversations (id, user_id) VALUES ($1, $2)`, [id, userId]);
  return id;
}

/** Reopens a chat from the last 12 hours. */
export async function latestConversation(userId: string) {
  const db = await database();
  const [row] = await db.query<{ id: string }>(
    `SELECT id FROM conversations WHERE user_id = $1 AND updated_at > now() - interval '12 hours' ORDER BY updated_at DESC LIMIT 1`, [userId]);
  const messages = row ? await db.query<{ role: "user" | "assistant"; content: string }>(
    `SELECT role, content FROM (SELECT * FROM messages WHERE conversation_id = $1 ORDER BY id DESC LIMIT 40) m ORDER BY id`, [row.id]) : [];
  return { id: row?.id ?? null, messages };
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
