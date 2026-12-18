// Auth seam — the ONLY place that decides who is acting.
//
// Identity is a verified session: sign-in (email + password or
// emailed code; accounts are created by the admin only, and a
// new person links once with an admin-given code) creates a row in
// `sessions` lasting 90 days, renewed on use; every action must
// present that session id, and it must belong to the claimed user
// and not be revoked. A client-supplied actorId alone proves
// nothing and is never trusted — including legacy sessions from
// before real sign-in, which must sign in again with a code.
import { eq } from "drizzle-orm";
import { createRemoteJWKSet, jwtVerify } from "jose";
import type { Ctx } from "@hatch/space-sdk";
import * as schema from "./schema.js";

export interface Actor {
  id: number;
  name: string;
  role: "admin" | "member" | "developer";
  active: boolean;
}

/** Session ids are stored hashed (SHA-256): a leaked DB row is not a
 *  usable credential. The client holds the raw id; only its hash
 *  ever touches the database. */
export async function hashSessionId(sessionId: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256", new TextEncoder().encode(sessionId));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function resolveActor(
  ctx: Ctx,
  actorId: number | null | undefined,
  sessionId: string | null | undefined,
): Promise<Actor | null> {
  if (actorId === null || actorId === undefined || !sessionId) return null;
  const db = ctx.db<typeof schema>();
  const [session] = await db.select().from(schema.sessions)
    .where(eq(schema.sessions.id, await hashSessionId(sessionId)));
  if (!session || session.revoked === 1 || session.userId !== actorId) {
    return null;
  }
  if (session.expiresAt && session.expiresAt.getTime() <= Date.now()) {
    return null;
  }
  const [user] = await db.select().from(schema.users)
    .where(eq(schema.users.id, actorId));
  // Split-only people (no account) can never sign in or act.
  if (!user || user.active !== 1 || user.hasAccount !== 1) return null;
  return { id: user.id, name: user.name, role: user.role, active: true };
}

export async function requireActor(
  ctx: Ctx,
  actorId: number | null | undefined,
  sessionId: string | null | undefined,
): Promise<Actor> {
  const actor = await resolveActor(ctx, actorId, sessionId);
  if (!actor) throw new Error("Sign in first, then try again.");
  return actor;
}

/** Admin-only surfaces: users, sessions, API keys, logs. */
export async function requireAdmin(
  ctx: Ctx,
  actorId: number | null | undefined,
  sessionId: string | null | undefined,
): Promise<Actor> {
  const actor = await requireActor(ctx, actorId, sessionId);
  if (actor.role !== "admin") {
    throw new Error("Admin only — sign in as an admin to do that.");
  }
  return actor;
}

/* Clerk session JWT verification — Clerk's public JWKS via jose,
   no secret key in this app. */
const CLERK_ISSUER = "https://bursting-kid-8905.clerk.accounts.dev";
const clerkJwks = createRemoteJWKSet(
  new URL(`${CLERK_ISSUER}/.well-known/jwks.json`),
);

export async function verifyClerkToken(
  token: string,
): Promise<{ sub: string; expMs: number }> {
  try {
    const { payload } = await jwtVerify(token, clerkJwks, {
      issuer: CLERK_ISSUER,
    });
    if (!payload.sub) throw new Error("no subject");
    return { sub: payload.sub, expMs: (payload.exp ?? 0) * 1000 };
  } catch {
    throw new Error("Invalid Clerk session — sign in again.");
  }
}
