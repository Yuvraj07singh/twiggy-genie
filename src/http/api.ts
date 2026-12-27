import { cookies } from "next/headers";
import { z } from "zod";
import { issueToken, userForToken, type User } from "@/auth/users";
import { AppError } from "./errors";

const COOKIE = "twiggy_session";

export async function startSession(userId: string) {
  (await cookies()).set(COOKIE, await issueToken(userId, "session"), {
    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 30 * 24 * 3600,
  });
}
export const sessionToken = async () => (await cookies()).get(COOKIE)?.value;
export const endSessionCookie = async () => (await cookies()).delete(COOKIE);

/** The signed-in user, from the session cookie or a bearer token. */
export async function currentUser(req?: Request): Promise<User | null> {
  const bearer = req?.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];
  return userForToken(bearer ?? (await sessionToken()));
}

export async function requireUser(req: Request): Promise<User> {
  const user = await currentUser(req);
  if (!user) throw new AppError("UNAUTHORIZED", "Log in or send a bearer token.", 401);
  return user;
}

export async function body<S extends z.ZodType>(req: Request, schema: S): Promise<z.output<S>> {
  const raw = await req.json().catch(() => {
    throw new AppError("BAD_JSON", "The request body must be JSON.");
  });
  return schema.parse(raw);
}

/** Wraps a route: expected errors become clean JSON, unexpected ones are logged and hidden. */
export function route<C>(fn: (req: Request, ctx: C) => Promise<unknown>) {
  return async (req: Request, ctx: C): Promise<Response> => {
    try {
      const result = await fn(req, ctx);
      return result instanceof Response ? result : Response.json(result);
    } catch (e) {
      if (e instanceof AppError) return Response.json(e, { status: e.status });
      if (e instanceof z.ZodError) {
        const issues = e.issues.map((i) => ({ field: i.path.join("."), message: i.message }));
        const first = issues[0];
        return Response.json(new AppError("INVALID_INPUT", first ? `${first.field || "body"}: ${first.message}` : "Invalid input", 400, { issues }), { status: 400 });
      }
      console.error("route failed", e);
      return Response.json(new AppError("INTERNAL", "Something went wrong on our side. Try again.", 500), { status: 500 });
    }
  };
}
