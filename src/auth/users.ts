import { AppError } from "@/http/errors";
import { database } from "@/db/client";
import type { Diet } from "@/commerce/guardrails";
import { findArea, type City } from "@/commerce/places";
import { checkPassword, hashPassword, newId, newSecret, sha256 } from "./crypto";
import { locate, type ProfileInput } from "./profile";

export interface User {
  id: string;
  kind: "member" | "demo" | "eval";
  email: string | null;
  name: string;
  city: string;
  area: string;
  address: string;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: string[];
  budget: number | null;
}
// Named columns, so password_hash can never leak by accident.
const COLUMNS = "id, kind, email, name, city, area, address, lat, lng, diet, allergens, budget";

export type TokenKind = "session" | "mcp" | "eval";
const LIFETIME_DAYS: Record<TokenKind, number> = { session: 30, mcp: 90, eval: 60 };

async function insertUser(kind: User["kind"], name: string, p: ProfileInput, login?: { email: string; passwordHash: string }) {
  const db = await database();
  const at = locate(p);
  const [user] = await db.query<User>(
    `INSERT INTO users (id, kind, email, password_hash, name, city, area, address, lat, lng, diet, allergens, budget)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (email) DO NOTHING RETURNING ${COLUMNS}`,
    [newId("usr"), kind, login?.email ?? null, login?.passwordHash ?? null, name, at.city, at.area, at.address, at.lat, at.lng, p.diet, p.allergens, p.budget],
  );
  if (!user) throw new AppError("EMAIL_TAKEN", "An account with this email already exists. Log in instead.", 409);
  return user;
}

export const createMember = async (name: string, email: string, password: string, p: ProfileInput) =>
  insertUser("member", name, p, { email: email.toLowerCase(), passwordHash: await hashPassword(password) });
export const createEvalUser = (p: ProfileInput) => insertUser("eval", "Test user", p);
/** Each "Try the demo" click gets its own user, so judges never share a cart. */
export const createDemoUser = (p: ProfileInput) => insertUser("demo", "Guest", p);

// Compared against when the email is unknown, so timing does not reveal which emails exist.
const decoy = hashPassword("decoy");

export async function logIn(email: string, password: string): Promise<User> {
  const db = await database();
  const [row] = await db.query<User & { password_hash: string | null }>(
    `SELECT ${COLUMNS}, password_hash FROM users WHERE email = $1`,
    [email.toLowerCase()],
  );
  const ok = await checkPassword(password, row?.password_hash ?? (await decoy));
  if (!row || !ok) throw new AppError("BAD_LOGIN", "That email and password don't match.", 401);
  const { password_hash: _, ...user } = row;
  if (user.id === "usr_reviewer") return copyOf(user); // a published login: give every reviewer a private cart
  return user;
}

async function copyOf(user: User): Promise<User> {
  const { city, area, address, diet, allergens, budget } = user;
  return insertUser("demo", user.name, { city: city as City, area, address, diet, allergens, budget });
}

export async function updateProfile(userId: string, name: string, p: ProfileInput) {
  const db = await database();
  const at = locate(p);
  const [user] = await db.query<User>(
    `UPDATE users SET name=$2, city=$3, area=$4, address=$5, lat=$6, lng=$7, diet=$8, allergens=$9, budget=$10
     WHERE id=$1 RETURNING ${COLUMNS}`,
    [userId, name, at.city, at.area, at.address, at.lat, at.lng, p.diet, p.allergens, p.budget],
  );
  // The address and limits just changed, so anything previewed under the old ones is void.
  await db.query(`UPDATE carts SET version = version + 1 WHERE user_id = $1`, [userId]);
  return user!;
}

/** Moves the delivery point to another known area in the same city. */
export async function moveTo(user: User, areaName: string): Promise<User> {
  const db = await database();
  const area = findArea(user.city as City, areaName);
  const [moved] = await db.query<User>(
    `UPDATE users SET area=$2, address=$3, lat=$4, lng=$5 WHERE id=$1 RETURNING ${COLUMNS}`,
    [user.id, area.name, `${area.name}, ${user.city}`, area.lat, area.lng]);
  await db.query(`UPDATE carts SET version = version + 1 WHERE user_id = $1`, [user.id]); // old previews show the old address
  return moved!;
}

/** Returns the raw token once. Only its hash is kept. */
export async function issueToken(userId: string, kind: TokenKind) {
  const db = await database();
  const token = newSecret(kind === "session" ? "tws" : "twg");
  await db.query(
    `INSERT INTO auth_tokens (token_hash, user_id, kind, expires_at) VALUES ($1,$2,$3, now() + make_interval(days => $4))`,
    [sha256(token), userId, kind, LIFETIME_DAYS[kind]],
  );
  return token;
}

export async function userForToken(token: string | undefined | null): Promise<User | null> {
  if (!token) return null;
  const db = await database();
  const [user] = await db.query<User>(
    `SELECT ${COLUMNS.split(", ").map((c) => `u.${c}`).join(", ")} FROM auth_tokens t JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = $1 AND t.expires_at > now()`,
    [sha256(token)],
  );
  return user ?? null;
}

export async function revokeToken(token: string) {
  await (await database()).query(`DELETE FROM auth_tokens WHERE token_hash = $1`, [sha256(token)]);
}

export async function revokeMcpTokens(userId: string) {
  await (await database()).query(`DELETE FROM auth_tokens WHERE user_id = $1 AND kind = 'mcp'`, [userId]);
}
