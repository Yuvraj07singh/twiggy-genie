import { database } from "@/db/client";
import { AppError } from "./errors";

/** Fixed one-minute window, counted in Postgres so it holds across serverless instances. */
export async function rateLimit(key: string, perMinute: number) {
  const db = await database();
  const bucket = Math.floor(Date.now() / 60_000);
  const [row] = await db.query<{ hits: number }>(
    `INSERT INTO rate_limits VALUES ($1, $2, 1)
     ON CONFLICT (key, bucket) DO UPDATE SET hits = rate_limits.hits + 1 RETURNING hits`,
    [key, bucket],
  );
  if (row!.hits === 1) await db.query(`DELETE FROM rate_limits WHERE bucket < $1`, [bucket - 5]);
  if (row!.hits > perMinute) throw new AppError("RATE_LIMITED", "Too many requests. Wait a minute and try again.", 429);
}

export const clientIp = (req: Request) => req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
