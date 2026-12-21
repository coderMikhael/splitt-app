// Security helpers — the one place for the transaction visibility
// rule, card-ownership rules and server-side rate limits (Dec 18,
// 2026 security review, ported from the Muse artifact to the
// hosted app; visibility + developer role added the same evening).
//
// Ownership: admins manage every card; a member manages their own
// cards and shared (ownerless) cards — but deleting a shared card
// is admin-only, and a member can never change a card's owner, so
// a shared card can't be claimed and then deleted.
//
// Rate limits: fixed windows in the rate_limits table, one atomic
// upsert per attempt. Keys are SHA-256 hashes of bucket + subject
// (email / actor id / attempt id), so the table never stores raw
// emails or handles. The table is created on cold start by
// runtime.ts ensureSchema, like sign_in_attempts.
import { sql } from "drizzle-orm";
import type { Ctx } from "@hatch/space-sdk";
import type { Actor } from "./auth.js";
import * as schema from "./schema.js";

/** Who a transaction involves: its payer, its split members and
 *  anyone assigned to one of its items. */
export interface TransactionParticipation {
  paidById: number | null;
  createdById?: number | null;
  splitUserIds: Iterable<number>;
  assignedUserIds?: Iterable<number>;
}

/**
 * The visibility rule (Khilan, Dec 18): a user sees only the
 * transactions they are part of — as payer or within the split
 * (item assignment counts as within the split). It applies to
 * admin too. The developer account is the one exception: never
 * part of any transaction, sees everything.
 *
 * One narrow exception: the creator of a row with no payer yet
 * still sees it, or an incomplete row they just added (statement
 * line, half-filled form) would vanish before anyone can fix the
 * missing payer. Once a payer is set, the plain rule applies.
 */
export function canSeeTransaction(
  actor: Pick<Actor, "id" | "role">,
  txn: TransactionParticipation,
): boolean {
  if (actor.role === "developer") return true;
  if (txn.paidById === actor.id) return true;
  for (const id of txn.splitUserIds) if (id === actor.id) return true;
  for (const id of txn.assignedUserIds ?? []) if (id === actor.id) return true;
  return txn.paidById === null && txn.createdById === actor.id;
}

export function canManagePaymentMethod(
  actor: Pick<Actor, "id" | "role">, ownerId: number | null,
): boolean {
  return actor.role === "admin" || actor.role === "developer"
    || ownerId === null || ownerId === actor.id;
}

export function canDeletePaymentMethod(
  actor: Pick<Actor, "id" | "role">, ownerId: number | null,
): boolean {
  return actor.role === "admin" || actor.role === "developer"
    || ownerId === actor.id;
}

/** A member creating a card may own it or make it shared, never
 *  assign it to someone else; changing an existing card's owner
 *  is admin-only. */
export function canSetPaymentMethodOwner(
  actor: Pick<Actor, "id" | "role">,
  existingOwnerId: number | null | undefined,
  nextOwnerId: number | null,
): boolean {
  if (actor.role === "admin" || actor.role === "developer") return true;
  if (existingOwnerId === undefined) {
    return nextOwnerId === null || nextOwnerId === actor.id;
  }
  return nextOwnerId === existingOwnerId;
}

export interface RateLimitRule {
  bucket: string;
  limit: number;
  windowMs: number;
  message: string;
}

/** The review's limits, one rule per surface — reused, never
 *  re-typed at call sites. */
export const RATE_LIMITS = {
  passwordSignIn: {
    bucket: "sign-in-password", limit: 10, windowMs: 15 * 60_000,
    message: "Too many sign-in tries — wait 15 minutes, then try again.",
  },
  sendCode: {
    bucket: "sign-in-send-code", limit: 5, windowMs: 15 * 60_000,
    message: "Too many codes requested — wait 15 minutes, then try again.",
  },
  codeTries: {
    bucket: "sign-in-code-tries", limit: 5, windowMs: 15 * 60_000,
    message: "Too many code tries — start sign-in again.",
  },
  aiIntake: {
    bucket: "ai-intake", limit: 60, windowMs: 60 * 60_000,
    message: "Too many AI reads this hour — try again in a bit, or add it manually.",
  },
  statementReads: {
    bucket: "statement-reads", limit: 20, windowMs: 60 * 60_000,
    message: "Too many statement reads this hour — try again in a bit.",
  },
  geminiKey: {
    bucket: "gemini-key", limit: 10, windowMs: 15 * 60_000,
    message: "Too many key tries — wait 15 minutes, then try again.",
  },
  bookkeeper: {
    bucket: "bookkeeper", limit: 240, windowMs: 60 * 60_000,
    message: "Too many bookkeeper requests this hour — try again in a bit.",
  },
  bookkeeperWrite: {
    bucket: "bookkeeper-write", limit: 60, windowMs: 60 * 60_000,
    message: "Too many bookkeeper writes this hour — try again in a bit.",
  },
  codeKeyGeneration: {
    bucket: "code-key-generation", limit: 20, windowMs: 60 * 60_000,
    message: "Too many codes/keys generated this hour — try again in a bit.",
  },
} satisfies Record<string, RateLimitRule>;

/** Fixed-window math: a window anchored at the first attempt
 *  expires windowMs later; the next attempt starts a fresh one. */
export function rateWindow(
  windowStartMs: number, count: number, nowMs: number,
  limit: number, windowMs: number,
): { windowStartMs: number; count: number; allowed: boolean } {
  if (nowMs - windowStartMs >= windowMs) {
    return { windowStartMs: nowMs, count: 1, allowed: limit >= 1 };
  }
  const next = count + 1;
  return { windowStartMs, count: next, allowed: next <= limit };
}

async function hashRateKey(bucket: string, subject: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256", new TextEncoder().encode(`${bucket}:${subject}`));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Count one attempt against the rule; throws the rule's plain
 *  message once the window's limit is passed. The upsert is one
 *  atomic statement, so parallel attempts can't slip past. */
export async function enforceRateLimit(
  ctx: Ctx, rule: RateLimitRule, subject: string,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  const key = await hashRateKey(rule.bucket, subject.trim().toLowerCase());
  const now = Date.now();
  const cutoff = now - rule.windowMs;
  const result = await db.execute(sql`
    insert into public.rate_limits (key, window_start_ms, count)
    values (${key}, ${now}, 1)
    on conflict (key) do update set
      count = case when public.rate_limits.window_start_ms <= ${cutoff}
        then 1 else public.rate_limits.count + 1 end,
      window_start_ms = case when public.rate_limits.window_start_ms <= ${cutoff}
        then ${now} else public.rate_limits.window_start_ms end
    returning count
  `);
  const count = Number(result.rows?.[0]?.count ?? 1);
  // Opportunistic cleanup so the table stays tiny.
  await db.execute(sql`
    delete from public.rate_limits
    where window_start_ms <= ${now - 7 * 86_400_000}
  `).catch(() => undefined);
  if (count > rule.limit) throw new Error(rule.message);
}
