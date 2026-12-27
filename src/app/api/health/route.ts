import { database } from "@/db/client";
import { activeModel } from "@/agent/llm";
import { route } from "@/http/api";

export const dynamic = "force-dynamic";

export const GET = route(async (req) => {
  const db = await database();
  const [row] = await db.query<{ restaurants: number; dishes: number }>(
    `SELECT (SELECT count(*)::int FROM restaurants) AS restaurants, (SELECT count(*)::int FROM dishes) AS dishes`);
  return { ok: true, storage: db.kind, ...row, agent: activeModel(req)?.label ?? "rule planner" };
});
