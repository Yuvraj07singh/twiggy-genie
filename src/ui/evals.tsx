"use client";
import { useState } from "react";
import intents from "@data/intents.json";
import type { GenieEvent } from "@/agent/types";
import { EXTRA_CASES } from "@/evals/extra";
import { HELD_OUT } from "@/evals/heldout";
import { record, runCase, summarise, type Case, type CaseResult } from "@/evals/judge";
import { api, chatStream } from "./client";

const SETS: { name: string; cases: Case[] }[] = [
  { name: "40 given intents", cases: intents as Case[] },
  { name: "10 extra cases", cases: EXTRA_CASES },
  { name: "20 held-out", cases: HELD_OUT },
];
const AT_ONCE = 3;

/** Runs the evals from the browser against this very deployment: real tokens, real chat, real orders. */
export function Evals() {
  const [results, setResults] = useState<Record<string, CaseResult>>({});
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [model, setModel] = useState("");

  async function runAll() {
    setRunning(true);
    setResults({});
    setError("");
    const { world } = await import("@/evals/world"); // large: only loaded when someone runs the evals
    const queue = SETS.flatMap((s) => s.cases);
    const worker = async () => {
      for (let c = queue.shift(); c; c = queue.shift()) {
        const { token } = await api<{ token: string }>("/api/eval/token", { body: c.profile });
        let conversation: string | undefined;
        const result = await runCase(c, async (message) => {
          const events: GenieEvent[] = [];
          try {
            for await (const e of chatStream(message, conversation, token)) {
              if (e.type === "conversation") conversation = e.id;
              else events.push(e);
            }
          } catch (e) {
            events.push({ type: "error", message: (e as Error).message });
          }
          const turn = record(message, events);
          setModel((m) => turn.stats?.model ?? m);
          return turn;
        }, world);
        setResults((all) => ({ ...all, [result.id]: result }));
      }
    };
    try {
      await Promise.all(Array.from({ length: AT_ONCE }, worker));
    } catch (e) {
      setError((e as Error).message);
    }
    setRunning(false);
  }

  const done = Object.keys(results).length;
  const total = SETS.reduce((n, s) => n + s.cases.length, 0);
  return (
    <>
      <p><button type="button" className="gold-button" disabled={running} onClick={runAll}>{running ? `Running ${done} of ${total}` : done ? "Run again" : "Run all 70 now"}</button></p>
      {error && <p role="alert">{error}</p>}
      {done > 0 && (
        <>
          <p>Planner: {model || "built-in rules"}</p>
          <div className="scroll">
            <table className="scores">
              <thead><tr><th>Set</th><th>Passed</th><th>Violations</th><th>Tool calls</th><th>Median turn</th><th>95th</th><th>Cost</th></tr></thead>
              <tbody>
                {SETS.map((s) => {
                  const r = s.cases.map((c) => results[c.id]).filter((x) => x !== undefined);
                  if (!r.length) return null;
                  const sum = summarise(r);
                  return <tr key={s.name}><th>{s.name}</th><td>{sum.passed} of {sum.cases}</td><td>{sum.constraint_violations}</td><td>{sum.avg_tool_calls.toFixed(1)}</td><td>{sum.p50_turn_ms} ms</td><td>{sum.p95_turn_ms} ms</td><td>${sum.cost_usd.toFixed(4)}</td></tr>;
                })}
              </tbody>
            </table>
          </div>
          <ul className="cases">
            {SETS.flatMap((s) => s.cases).map((c) => results[c.id]).filter((r) => r !== undefined).map((r) => (
              <li key={r.id} data-passed={r.passed}>
                <details>
                  <summary><b>{r.passed ? "Pass" : "Fail"}</b> {r.text}{r.unavailable && <small>not sold in this city</small>}</summary>
                  {[...r.violations, ...r.failures].map((f) => <p key={f} className="note">{f}</p>)}
                  {r.turns.map((t, i) => <div key={i} className="transcript"><p>{t.user}</p><p>{t.reply || t.error}</p></div>)}
                </details>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
