import restaurants from "@data/restaurants.json";
import dishes from "@data/dishes.json";
import { hashPassword } from "@/auth/crypto";
import { SCHEMA_SQL, SCHEMA_VERSION } from "./schema";

/** Runs one parameterised statement and returns its rows. */
export type Query = <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>;

export interface Database {
  kind: "postgres" | "embedded";
  query: Query;
  /** Runs fn inside BEGIN/COMMIT, rolling back if it throws. */
  tx<T>(fn: (q: Query) => Promise<T>): Promise<T>;
}

async function connectPostgres(url: string): Promise<Database> {
  const { Pool } = await import("pg");
  // Neon's URL says sslmode=require, which pg already treats as verify-full. Saying so avoids a warning on every cold start.
  const pool = new Pool({ connectionString: url.replace("sslmode=require", "sslmode=verify-full"), max: 5, idleTimeoutMillis: 10_000 });
  pool.on("error", (e) => console.error("idle postgres client error", e.message));
  return {
    kind: "postgres",
    query: async (sql, params) => (await pool.query(sql, params)).rows as never,
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await fn(async (sql, params) => (await client.query(sql, params)).rows as never);
        await client.query("COMMIT");
        return result;
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
  };
}

/** Real Postgres compiled to WASM: same SQL locally and in tests, nothing to install. */
async function connectEmbedded(): Promise<Database> {
  const { PGlite } = await import("@electric-sql/pglite");
  const inMemory = process.env.VERCEL || process.env.VITEST || process.env.PGLITE_MEMORY;
  if (!inMemory) (await import("node:fs")).mkdirSync(".data", { recursive: true });
  const pg = new PGlite(inMemory ? undefined : ".data/pglite");
  return {
    kind: "embedded",
    query: async (sql, params) => (await pg.query(sql, params)).rows as never,
    tx: (fn) => pg.transaction((t) => fn(async (sql, params) => (await t.query(sql, params)).rows as never)) as never,
  };
}

async function open(): Promise<Database> {
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  const db = url ? await connectPostgres(url) : await connectEmbedded();
  await migrateAndSeed(db);
  return db;
}

/** Creates tables and loads the dataset once. The advisory lock makes parallel cold starts safe. */
async function migrateAndSeed(db: Database) {
  const [meta] = await db.query<{ t: string | null }>(`SELECT to_regclass('public.app_meta')::text AS t`);
  if (meta?.t) {
    const [v] = await db.query<{ value: string }>(`SELECT value FROM app_meta WHERE key = 'schema'`);
    if (v?.value === SCHEMA_VERSION) return;
  }
  await db.tx(async (q) => {
    await q(`SELECT pg_advisory_xact_lock(728001)`);
    for (const statement of SCHEMA_SQL.replace(/--.*$/gm, "").split(";")) {
      if (statement.trim()) await q(statement);
    }
    await q(
      `INSERT INTO restaurants SELECT * FROM jsonb_to_recordset($1::jsonb) AS r(
         id text, name text, city text, cuisine text, description text, lat double precision, lng double precision,
         rating real, open_hours text, is_open boolean, price_band int) ON CONFLICT (id) DO NOTHING`,
      [JSON.stringify(restaurants)],
    );
    await q(
      `INSERT INTO dishes SELECT d.id, d.restaurant_id, d.name, d.veg_type, d.jain_friendly, d.spice_level,
         ARRAY(SELECT jsonb_array_elements_text(d.allergens)), d.price, d.prep_minutes, d.rating
       FROM jsonb_to_recordset($1::jsonb) AS d(
         id text, restaurant_id text, name text, veg_type text, jain_friendly boolean, spice_level int,
         allergens jsonb, price int, prep_minutes int, rating real) ON CONFLICT (id) DO NOTHING`,
      [JSON.stringify(dishes)],
    );
    // A shared login for reviewers, listed in the README. Guests and sign-ups get private accounts.
    await q(
      `INSERT INTO users (id, kind, email, password_hash, name, city, area, address, lat, lng, diet, allergens, budget)
       VALUES ('usr_reviewer', 'demo', 'reviewer@twiggy.test', $1, 'Reviewer', 'Bengaluru', 'Indiranagar', '100 Feet Road, Indiranagar, Bengaluru',
         12.9719, 77.6412, 'veg', '{peanut}', 500) ON CONFLICT DO NOTHING`,
      [await hashPassword("order-something-spicy")],
    );
    await q(`INSERT INTO app_meta VALUES ('schema', $1) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, [SCHEMA_VERSION]);
  });
}

// Kept on globalThis so dev hot reloads and bundled route chunks share one connection.
const store = globalThis as { __twiggyDb?: Promise<Database> };

export function database(): Promise<Database> {
  store.__twiggyDb ??= open().catch((e) => {
    store.__twiggyDb = undefined; // let the next request retry instead of caching the failure
    throw e;
  });
  return store.__twiggyDb;
}
