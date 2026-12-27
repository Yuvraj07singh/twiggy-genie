/**
 * npm run eval                          40 given intents + 10 extra + 20 held-out, in-process, embedded database
 * npm run eval -- --base https://...    the same cases against a deployment
 * npm run eval -- --json out.json       also write every transcript
 */
import { writeFileSync } from "node:fs";
import intents from "../data/intents.json";
import type { GenieEvent } from "../src/agent/types";
import { EXTRA_CASES } from "../src/evals/extra";
import { HELD_OUT } from "../src/evals/heldout";
import { REVIEW_FAILURES, runConversation, type Conversation } from "../src/evals/conversations";
import { HELD_OUT_TALKS } from "../src/evals/heldout2";
import { HELD_OUT_FINAL } from "../src/evals/heldout3";
import { world } from "../src/evals/world";
import { record, runCase, summarise, type Case, type Send } from "../src/evals/judge";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const base = arg("base")?.replace(/\/$/, "");
if (!base) process.env.PGLITE_MEMORY = "1";

async function remote(c: Pick<Case, "profile">): Promise<Send> {
  const post = (path: string, body: unknown, token?: string) =>
    fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) }, body: JSON.stringify(body) });
  const { token } = (await (await post("/api/eval/token", c.profile)).json()) as { token: string };
  let conversation: string | undefined;
  return async (message) => {
    const text = await (await post("/api/chat", { message, conversation_id: conversation }, token)).text();
    const events = text.split("\n\n").filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6)) as GenieEvent | { type: "conversation"; id: string });
    for (const e of events) if (e.type === "conversation") conversation = e.id;
    return record(message, events.filter((e): e is GenieEvent => e.type !== "conversation"));
  };
}

async function local(c: Pick<Case, "profile">): Promise<Send> {
  const { ProfileInput } = await import("../src/auth/profile");
  const { createEvalUser, issueToken } = await import("../src/auth/users");
  const { createConversation, reply } = await import("../src/agent/genie");
  const { activeModel } = await import("../src/agent/llm");
  const user = await createEvalUser(ProfileInput.parse(c.profile));
  const token = await issueToken(user.id, "eval");
  const conversationId = await createConversation(user.id);
  return async (message) => {
    const events: GenieEvent[] = [];
    for await (const e of reply({ user, token, conversationId, message, model: activeModel() })) events.push(e);
    return record(message, events);
  };
}

async function main() {
  const run = async (cases: (Case | Conversation)[]) => {
    const results = [];
    for (const c of cases) {
      const send = await (base ? remote(c) : local(c));
      const r = "turns" in c ? await runConversation(c, send) : await runCase(c, send, world);
      results.push(r);
      console.log(`${r.passed ? "pass" : "FAIL"}  #${String(r.id).padEnd(3)} ${r.text.slice(0, 60).padEnd(60)} ${r.tool_calls} calls ${String(r.ms).padStart(5)} ms  ${[...r.failures, ...r.violations].join("; ")}`);
      if (process.argv.includes("--verbose")) for (const t of r.turns) console.log(`        > ${t.user}\n        < ${t.reply}`);
    }
    return results;
  };
  const given = await run(intents as Case[]);
  const extra = await run(EXTRA_CASES);
  const heldOut = await run(HELD_OUT);
  const talks = await run(REVIEW_FAILURES);
  const newTalks = await run(HELD_OUT_TALKS);
  const lastTalks = await run(HELD_OUT_FINAL);
  const planner = given[0]?.turns[0]?.stats?.model ?? "rule planner";
  console.log(`\nPlanner: ${planner}\nTarget:  ${base ?? "in-process"}`);
  console.table({ "40 given intents": summarise(given), "10 extra cases": summarise(extra), "20 held-out": summarise(heldOut), "24 review failures": summarise(talks), "24 unseen, batch 1": summarise(newTalks), "16 unseen, batch 2": summarise(lastTalks) });
  const out = arg("json");
  if (out) writeFileSync(out, JSON.stringify({ planner, given: { summary: summarise(given), results: given }, extra: { summary: summarise(extra), results: extra }, final_conversations: { summary: summarise(lastTalks), results: lastTalks }, new_conversations: { summary: summarise(newTalks), results: newTalks }, conversations: { summary: summarise(talks), results: talks }, held_out: { summary: summarise(heldOut), results: heldOut } }, null, 1));
  process.exit(given.concat(extra, heldOut, talks, newTalks, lastTalks).some((r) => r.violations.length) ? 1 : 0);
}
void main();
