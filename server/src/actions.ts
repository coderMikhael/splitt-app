// Splitt server actions.
// Sections: 1) shared schemas  2) state read  3) transactions
//           4) intake (extract + statement import)  5) config  6) admin
// Rules: every mutation writes an audit log row naming the actor and
// invalidates client queries. Identity comes only from auth.ts
// (Clerk sign-in, admin-created accounts). Money comes only from
// money.ts. Intake shapes/matching/holds come only from intake.ts.
// Outsourced: Clerk (sign-in), Gemini (extraction, privileged.ts).
// Bank data enters by statement upload only; never Plaid/live bank.
import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, asc, desc, eq, inArray, isNull, lte, or } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import * as schema from "./schema.js";
import { fmtCents, itemIsCustom, splitsAddUp, uniqueIds } from "./money.js";
import {
  canonicalTransactionInSchema, resolveSplits,
} from "./canonical.js";
import {
  extractionSchema, geminiSchema, intakeOutcomeSchema, intakeReply,
  isEmptyDraft, resolveExtraction, resolvedDraftSchema,
  statementLineSchema, statementLinesSchema,
  type Catalog, type RawExtraction,
} from "./intake.js";
import { hashSessionId, requireActor, requireAdmin, resolveActor, verifyClerkToken } from "./auth.js";
import {
  clerkPasswordSignIn, clerkSendEmailCode, clerkVerifyEmailCode,
  type ClerkSignInResult,
} from "./clerk.js";
import { privilegedContracts } from "./privileged.js";
import { geminiPlainError, statementGeminiError } from "./geminiErrors.js";
import {
  DEVICE_CREDENTIAL_MS, hashChallenge, hashDeviceToken,
  isUsablePublicKey, verifyAssertion,
} from "./deviceCredential.js";
import {
  base64Cap, bytesToBase64, cleanUpload, decodeBase64, randomUploadKey,
  UPLOAD_LIMITS, type ReEncoder,
} from "./uploads.js";
import {
  canDeletePaymentMethod, canManagePaymentMethod, canSeeTransaction,
  canSetPaymentMethodOwner, enforceRateLimit, RATE_LIMITS,
  type TransactionParticipation,
} from "./security.js";
import type { Actor } from "./auth.js";

/** Host re-encode for the upload gate (privileged sanitizeImage):
 *  real decode, EXIF orientation applied, fresh file out. */
const hostReEncoder = (ctx: Ctx): ReEncoder => async (bytes, kind, label) => {
  const result = await ctx.executePrivileged(
    privilegedContracts.sanitizeImage,
    { dataBase64: bytesToBase64(bytes), kind },
  );
  if (!result.ok) {
    throw new Error(result.error === "too-large"
      ? `${label} is too large — pick a smaller image.`
      : `${label} could not be read as a real image — pick a different file.`);
  }
  return {
    bytes: decodeBase64(result.dataBase64),
    mimeType: result.mimeType, extension: result.extension,
  };
};

/* ------------------------------------------------------------------ */
/* 1. Shared schemas                                                   */
/* ------------------------------------------------------------------ */

const userOut = z.object({
  id: z.number(), name: z.string(), username: z.string(), email: z.string(),
  role: z.enum(["admin", "member", "developer"]), color: z.string(), aliases: z.string(),
  avatarUrl: z.string(),
  hasAccount: z.boolean(), active: z.boolean(),
});
const categoryOut = z.object({
  id: z.number(), name: z.string(), icon: z.string(), color: z.string(), aliases: z.string(),
  active: z.boolean(),
});
const paymentMethodOut = z.object({
  id: z.number(), ownerId: z.number().nullable(), label: z.string(),
  last4: z.string(),
  color: z.string(), styleIcon: z.string(), aliases: z.string(),
  reconcilable: z.boolean(), active: z.boolean(), replacedById: z.number().nullable(),
});
const splitOut = z.object({ userId: z.number(), amountCents: z.number() });
const itemOut = z.object({
  id: z.number(), name: z.string(), amountCents: z.number(),
  // People included in the item; amountCents null = equal share,
  // a value = that person's custom amount for this item.
  assignments: z.array(z.object({
    userId: z.number(), amountCents: z.number().nullable(),
  })),
});
export const transactionOut = z.object({
  id: z.number(),
  type: z.enum(["expense", "income", "transfer"]),
  date: z.string(), merchant: z.string(),
  amountCents: z.number(), taxCents: z.number(), tipCents: z.number(),
  categoryIds: z.array(z.number()),
  paidById: z.number().nullable(), paymentMethodId: z.number().nullable(),
  source: z.enum(["manual", "ai", "statement"]),
  note: z.string(), needsReview: z.boolean(), duplicateOk: z.boolean(),
  createdById: z.number().nullable(), createdAt: z.string(), updatedAt: z.string(),
  attachments: z.array(z.object({
    id: z.number(), name: z.string(), mimeType: z.string(), url: z.string(),
    isDefault: z.boolean(),
  })),
  splits: z.array(splitOut), items: z.array(itemOut),
});
const logOut = z.object({
  id: z.number(), actor: z.string(), action: z.string(), detail: z.string(),
  entityType: z.string(), entityId: z.number().nullable(),
  changes: z.string(), createdAt: z.string(),
});
const apiKeyOut = z.object({
  id: z.number(), label: z.string(), provider: z.enum(["splitt", "gemini"]),
  prefix: z.string(), fingerprint: z.string(),
  // Whether a usable secret is stored (the secret itself is never sent).
  hasSecret: z.boolean(),
  revoked: z.boolean(), createdAt: z.string(),
});
const okOut = z.object({ ok: z.boolean() });
/** Colours render into styles — hex only, never arbitrary CSS. */
const colorIn = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const last4In = z.string().regex(/^\d{0,4}$/);

const actorIn = z.number().nullable().default(null);
const sessionIn = z.string().max(80).nullable().default(null);
/** The common "who + which row" request. */
const idIn = z.object({ actorId: actorIn, sessionId: sessionIn, id: z.number() });
export const uploadIn = (maxBase64: number) => z.object({
  name: z.string().max(160), mimeType: z.string().max(80),
  dataBase64: z.string().max(maxBase64),
});

/** Save input = the canonical record (canonical.ts) plus transport:
 *  who is acting and attachment uploads/removals. Split amounts may
 *  be null (equal share of the remainder); save resolves them. */
const transactionIn = canonicalTransactionInSchema.extend({
  actorId: actorIn,
  sessionId: sessionIn,
  attachmentsAdd: z.array(uploadIn(base64Cap(UPLOAD_LIMITS.attachment))).max(10).default([]),
  removeAttachmentIds: z.array(z.number()).max(20).default([]),
});
export type TransactionIn = z.infer<typeof transactionIn>;

export interface LogChange { field: string; old: string; new: string }

export async function writeLog(
  ctx: Ctx, actor: string, action: string, detail: string,
  entityType = "", entityId: number | null = null,
  changes: LogChange[] = [],
) {
  const db = ctx.db<typeof schema>();
  await db.insert(schema.logs).values({
    actor, action, detail, entityType, entityId,
    changes: changes.length > 0 ? JSON.stringify(changes) : "",
  });
}

/**
 * Field-level old → new diff shown as red/green blocks wherever a
 * log renders. Every mutation passes one — creates diff from null
 * (old "—"), deletes diff to null (new "—"). Values are
 * stringified for display (booleans stay "true"/"false"); unchanged
 * fields drop out. Never pass secrets (one-time codes, API keys).
 */
export function diffFields(
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
  labels: Record<string, string>,
): LogChange[] {
  const show = (v: unknown) => v === null || v === undefined || v === "" ? "—" : String(v);
  return Object.keys(labels)
    .filter((key) => show(before?.[key]) !== show(after?.[key]))
    .map((key) => ({
      field: labels[key] ?? key,
      old: show(before?.[key]),
      new: show(after?.[key]),
    }));
}

/** Schema row type (db() is untyped in the portable shim). */
type Row<T extends { $inferSelect: unknown }> = T["$inferSelect"];

export function groupBy<T, K>(rows: T[], key: (row: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const row of rows) {
    const list = out.get(key(row)) ?? [];
    list.push(row);
    out.set(key(row), list);
  }
  return out;
}

const randomHex = (bytes: number): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)))
    .map((b) => b.toString(16).padStart(2, "0")).join("");

function newOneTimeCode(): string {
  const [a = 0, b = 0] = crypto.getRandomValues(new Uint16Array(2));
  const part = (n: number) => String(n % 1000).padStart(3, "0");
  return `${part(a)}-${part(b)}`;
}

/** Ordered unique category ids; the first is the primary. */
const inputCategoryIds = (input: TransactionIn): number[] =>
  uniqueIds(input.categoryIds);

/**
 * Catalog + totals validation before a transaction is persisted:
 * every referenced person/category/method must exist, split people are
 * unique, and split shares add up to the total exactly (or there is no
 * split yet, which the Ledger flags until it is assigned).
 */
export async function validateTransaction(ctx: Ctx, input: TransactionIn) {
  const db = ctx.db<typeof schema>();
  const [users, categories, methods] = await Promise.all([
    db.select({ id: schema.users.id, role: schema.users.role }).from(schema.users),
    db.select({ id: schema.categories.id }).from(schema.categories),
    db.select({ id: schema.paymentMethods.id }).from(schema.paymentMethods),
  ]);
  const userIds = new Set(users.map((u) => u.id));
  // The developer account is never part of a transaction.
  const developerIds = new Set(
    users.filter((u) => u.role === "developer").map((u) => u.id));
  const categoryIds = new Set(categories.map((c) => c.id));
  const methodIds = new Set(methods.map((m) => m.id));
  if (input.date && !/^\d{4}-\d{2}-\d{2}$/.test(input.date)) {
    throw new Error("Date must be a real calendar date.");
  }
  if (input.paidById !== null && !userIds.has(input.paidById)) {
    throw new Error("That payer no longer exists — pick someone else.");
  }
  if (input.paidById !== null && developerIds.has(input.paidById)) {
    throw new Error("The developer account can't be part of a transaction — pick someone else as payer.");
  }
  for (const categoryId of inputCategoryIds(input)) {
    if (!categoryIds.has(categoryId)) {
      throw new Error("That category no longer exists — pick another.");
    }
  }
  if (input.paymentMethodId !== null && !methodIds.has(input.paymentMethodId)) {
    throw new Error("That payment method no longer exists — pick another.");
  }
  const splitIds = input.splits.map((split) => split.userId);
  if (uniqueIds(splitIds).length !== splitIds.length) {
    throw new Error("Each person can appear in the split only once.");
  }
  for (const split of input.splits) {
    if (!userIds.has(split.userId)) {
      throw new Error("Someone in the split no longer exists — check the split.");
    }
    if (developerIds.has(split.userId)) {
      throw new Error("The developer account can't be part of a transaction — remove it from the split.");
    }
  }
  for (const item of input.items) {
    const assignedIds = item.assignments.map((a) => a.userId);
    if (uniqueIds(assignedIds).length !== assignedIds.length) {
      throw new Error("Each person can be included in an item only once.");
    }
    for (const assignment of item.assignments) {
      if (!userIds.has(assignment.userId)) {
        throw new Error("Someone assigned to an item no longer exists — check the items.");
      }
      if (developerIds.has(assignment.userId)) {
        throw new Error("The developer account can't be part of a transaction — remove it from the items.");
      }
    }
    // Typed (fixed) per-item amounts stay exact and the remainder
    // redistributes over everyone without one. Fixed amounts may not
    // exceed the item, and when everyone has one they must cover it
    // exactly — otherwise the gap would silently spread into extras.
    if (itemIsCustom(item)) {
      const fixedTotal = item.assignments
        .reduce((sum, a) => sum + (a.amountCents ?? 0), 0);
      const hasUnfixed = item.assignments.some((a) => a.amountCents == null);
      if (fixedTotal > item.amountCents
        || (!hasUnfixed && fixedTotal !== item.amountCents)) {
        throw new Error(
          `Amounts on “${item.name || "an item"}” must add up to the item total exactly.`,
        );
      }
    }
  }
  if (!splitsAddUp(resolveSplits(input.splits, input.amountCents), input.amountCents)) {
    throw new Error(
      "Split shares must add up to the total exactly — adjust a share, or unlock one so the rest redistributes.",
    );
  }
}

/** Participation (payer / split / item assignments) for a set of
 *  transaction rows — the input to the one visibility predicate. */
export async function participationByTxn(
  ctx: Ctx,
  txns: Array<{ id: number; paidById: number | null; createdById: number | null }>,
): Promise<Map<number, TransactionParticipation>> {
  const db = ctx.db<typeof schema>();
  const ids = txns.map((t) => t.id);
  const splitRows: Row<typeof schema.splits>[] = ids.length === 0 ? []
    : await db.select().from(schema.splits)
      .where(inArray(schema.splits.transactionId, ids));
  const itemRows: Row<typeof schema.items>[] = ids.length === 0 ? []
    : await db.select().from(schema.items)
      .where(inArray(schema.items.transactionId, ids));
  const itemIds = itemRows.map((i) => i.id);
  const assignmentRows: Row<typeof schema.itemAssignments>[] =
    itemIds.length === 0 ? []
      : await db.select().from(schema.itemAssignments)
        .where(inArray(schema.itemAssignments.itemId, itemIds));
  const txnByItem = new Map(itemRows.map((i) => [i.id, i.transactionId]));
  const out = new Map<number, TransactionParticipation>();
  for (const t of txns) {
    out.set(t.id, {
      paidById: t.paidById, createdById: t.createdById,
      splitUserIds: [], assignedUserIds: [],
    });
  }
  for (const row of splitRows) {
    (out.get(row.transactionId)?.splitUserIds as number[]).push(row.userId);
  }
  for (const row of assignmentRows) {
    const txnId = txnByItem.get(row.itemId);
    if (txnId !== undefined) {
      (out.get(txnId)?.assignedUserIds as number[]).push(row.userId);
    }
  }
  return out;
}

/** Write-side visibility: touching a transaction you are not part
 *  of answers exactly like a missing one — no existence leak. */
export async function requireCanTouchTransaction(
  ctx: Ctx, actor: Actor,
  txn: { id: number; paidById: number | null; createdById: number | null },
): Promise<void> {
  if (actor.role === "developer") return;
  const participation = await participationByTxn(ctx, [txn]);
  const mine = participation.get(txn.id);
  if (!mine || !canSeeTransaction(actor, mine)) {
    throw new Error("That transaction no longer exists.");
  }
}

/** Whether a person is payer / in a split / assigned to an item
 *  anywhere — a developer account must start (and stay) clean. */
async function userInTransactions(ctx: Ctx, userId: number): Promise<boolean> {
  const db = ctx.db<typeof schema>();
  const [paid, split, assigned] = await Promise.all([
    db.select({ id: schema.transactions.id }).from(schema.transactions)
      .where(eq(schema.transactions.paidById, userId)),
    db.select({ id: schema.splits.id }).from(schema.splits)
      .where(eq(schema.splits.userId, userId)),
    db.select({ id: schema.itemAssignments.id }).from(schema.itemAssignments)
      .where(eq(schema.itemAssignments.userId, userId)),
  ]);
  return paid.length > 0 || split.length > 0 || assigned.length > 0;
}

/** Access label shown in Admin and written to logs — one place. */
function accessLabel(role: string, hasAccount: boolean): string {
  if (!hasAccount) return "Split-only";
  return role === "admin" ? "Account (Admin)"
    : role === "developer" ? "Account (Developer)" : "Account (User)";
}

/** Replace a transaction's split + item rows wholesale (one save = one truth). */
async function writeChildren(ctx: Ctx, txnId: number, input: TransactionIn) {
  const db = ctx.db<typeof schema>();
  const oldItems = await db.select({ id: schema.items.id })
    .from(schema.items).where(eq(schema.items.transactionId, txnId));
  const statements: BatchItem<"sqlite">[] = [
    db.delete(schema.splits).where(eq(schema.splits.transactionId, txnId)),
    db.delete(schema.items).where(eq(schema.items.transactionId, txnId)),
    db.delete(schema.transactionCategories)
      .where(eq(schema.transactionCategories.transactionId, txnId)),
  ];
  const catIds = inputCategoryIds(input);
  if (catIds.length > 0) {
    statements.push(db.insert(schema.transactionCategories)
      .values(catIds.map((categoryId, position) => ({ transactionId: txnId, categoryId, position }))));
  }
  if (oldItems.length > 0) {
    statements.push(db.delete(schema.itemAssignments)
      .where(inArray(schema.itemAssignments.itemId, oldItems.map((i) => i.id))));
  }
  const resolvedSplits = resolveSplits(input.splits, input.amountCents);
  if (resolvedSplits.length > 0) {
    statements.push(db.insert(schema.splits)
      .values(resolvedSplits.map((s) => ({ transactionId: txnId, userId: s.userId, amountCents: s.amountCents }))));
  }
  const [first, ...rest] = statements;
  if (first) await db.batch([first, ...rest]);
  for (const item of input.items) {
    const [row] = await db.insert(schema.items).values({
      // Legacy columns: quantity stays 1, unit_cents carries the
      // single line amount until a migration drops them.
      transactionId: txnId, name: item.name, quantity: 1, unitCents: item.amountCents,
    }).returning({ id: schema.items.id });
    if (row && item.assignments.length > 0) {
      await db.insert(schema.itemAssignments)
        .values(item.assignments.map((a) => ({
          itemId: row.id, userId: a.userId, amountCents: a.amountCents,
        })));
    }
  }
}

export async function saveTransactionRow(ctx: Ctx, input: TransactionIn): Promise<number> {
  // Upload gate first: a rejected attachment must not half-save.
  const cleanedAttachments = await Promise.all(input.attachmentsAdd.map(
    (upload) => cleanUpload(upload, {
      maxBytes: UPLOAD_LIMITS.attachment, allowPdf: true, label: "Attachment",
    }, hostReEncoder(ctx)),
  ));
  const db = ctx.db<typeof schema>();
  const values = {
    type: input.type, date: input.date, merchant: input.merchant,
    amountCents: input.amountCents, taxCents: input.taxCents, tipCents: input.tipCents,
    paidById: input.paidById,
    paymentMethodId: input.paymentMethodId, source: input.source, note: input.note,
    needsReview: input.needsReview ? 1 : 0,
    duplicateOk: input.duplicateOk ? 1 : 0, updatedAt: new Date(),
  };
  let id = input.id;
  if (id === null) {
    const [row] = await db.insert(schema.transactions)
      .values({ ...values, createdById: input.actorId })
      .returning({ id: schema.transactions.id });
    if (!row) throw new Error("Could not save transaction");
    id = row.id;
  } else {
    await db.update(schema.transactions).set(values).where(eq(schema.transactions.id, id));
  }
  await writeChildren(ctx, id, input);
  if (input.removeAttachmentIds.length > 0) {
    const old = await db.select().from(schema.attachments)
      .where(eq(schema.attachments.transactionId, id));
    const doomed = old.filter((att) => input.removeAttachmentIds.includes(att.id));
    for (const att of doomed) {
      await ctx.blobs.delete(att.blobKey).catch(() => undefined);
      await db.delete(schema.attachments).where(eq(schema.attachments.id, att.id));
    }
  }
  for (const [index, upload] of input.attachmentsAdd.entries()) {
    const cleaned = cleanedAttachments[index];
    if (!cleaned) continue;
    // Random key; the original name is display text only.
    const key = randomUploadKey("attachments", cleaned.extension);
    await ctx.blobs.put(key, cleaned.bytes, { contentType: cleaned.mimeType });
    await db.insert(schema.attachments).values({
      transactionId: id, blobKey: key,
      name: upload.name, mimeType: cleaned.mimeType,
    });
  }
  return id;
}



/* Sessions last 90 days and renew on use (getState pushes the
   expiry forward), so an active person effectively never has
   to sign in again — only sign-out, an admin kill, or 90 days
   away ends a session. JWT verification lives in auth.ts. */
const SESSION_MS = 90 * 86_400_000;

/** Ended sessions (signed out, killed, expired) are deleted, not
   kept as revoked rows — Admin → Sessions only ever lists live
   sign-ins, and the table doesn't grow with dead rows. Legacy
   rows with no expiry count as ended once unseen for 90 days. */
async function pruneEndedSessions(ctx: Ctx): Promise<void> {
  const db = ctx.db<typeof schema>();
  await db.delete(schema.sessions).where(or(
    eq(schema.sessions.revoked, 1),
    lte(schema.sessions.expiresAt, new Date()),
    and(
      isNull(schema.sessions.expiresAt),
      lte(schema.sessions.lastSeenAt, new Date(Date.now() - SESSION_MS)),
    ),
  ));
}

async function createSession(
  ctx: Ctx,
  user: { id: number; name: string },
  device: string,
  clerkExpMs = 0,
): Promise<string> {
  const db = ctx.db<typeof schema>();
  await pruneEndedSessions(ctx);
  const sessionId = randomHex(24);
  await db.insert(schema.sessions).values({
    id: await hashSessionId(sessionId), userId: user.id, device,
    expiresAt: new Date(Math.max(Date.now() + SESSION_MS, clerkExpMs)),
  });
  await writeLog(ctx, user.name, "session.created",
    `${user.name} signed in${device ? ` · ${device}` : ""}`,
    "user", user.id,
    diffFields(null, { session: "signed in", device }, { session: "session", device: "device" }));
  ctx.invalidateQueries();
  return sessionId;
}

/* Sign-in finish, shared by both routes (server-side password /
   emailed code): verify the Clerk session JWT,
   match the linked person — first time, link once with the
   admin-given code — and create the Splitt session. */
const signInOut = z.object({
  userId: z.number(), sessionId: z.string(),
  needsLink: z.boolean(), needsCode: z.boolean(), attemptId: z.string(),
});
type SignInOut = z.infer<typeof signInOut>;

async function finishClerkSignIn(
  ctx: Ctx, token: string, device: string, linkCode: string,
): Promise<SignInOut> {
  const { sub, expMs } = await verifyClerkToken(token);
  const db = ctx.db<typeof schema>();
  const all = await db.select().from(schema.users);
  const accounts = all.filter((u) => u.hasAccount === 1 && u.active === 1);
  let user = accounts.find((u) => u.clerkUserId === sub);
  if (!user && linkCode) {
    // The link code is only 6 digits, so guessing must be slow:
    // 5 failed attempts per Clerk account per 15 minutes, counted
    // from the audit log (the code itself is never logged).
    const recentFailures = (await db.select().from(schema.logs)
      .where(eq(schema.logs.action, "user.link_failed")))
      .filter((row) => row.detail === sub
        && Date.now() - row.createdAt.getTime() < 15 * 60_000);
    if (recentFailures.length >= 5) {
      throw new Error(
        "Too many link attempts — wait 15 minutes, then try your admin code again.",
      );
    }
    const digits = (value: string) => value.replace(/\D/g, "");
    const candidate = accounts.find((u) =>
      u.clerkUserId === "" && u.oneTimeCode !== ""
      && digits(linkCode) === digits(u.oneTimeCode));
    if (!candidate) {
      await writeLog(ctx, "Clerk", "user.link_failed", sub, "clerk", null,
        [{ field: "sign-in link", old: "not linked", new: "failed attempt" }]);
    }
    if (candidate) {
      await db.update(schema.users)
        .set({ clerkUserId: sub, oneTimeCode: newOneTimeCode() })
        .where(eq(schema.users.id, candidate.id));
      await writeLog(ctx, candidate.name, "user.clerk_linked",
        `Clerk account linked for ${candidate.name}`,
        "user", candidate.id,
        [{ field: "sign-in", old: "not linked", new: "Clerk linked" }]);
      user = candidate;
    }
  }
  if (!user) {
    return {
      userId: 0, sessionId: "", needsLink: true,
      needsCode: false, attemptId: "",
    };
  }
  const sessionId = await createSession(ctx, user, device, expMs);
  return {
    userId: user.id, sessionId, needsLink: false,
    needsCode: false, attemptId: "",
  };
}

/* Park an in-flight Clerk sign-in server-side (15 minutes): the
   client only ever holds the random attempt handle. */
async function parkSignInAttempt(
  ctx: Ctx, result: Extract<ClerkSignInResult, { kind: "code" }>,
): Promise<string> {
  const db = ctx.db<typeof schema>();
  const id = randomHex(24);
  await db.insert(schema.signInAttempts).values({
    id,
    clerkSignInId: result.signInId,
    clientToken: result.clientToken,
    factor: result.factor,
    expiresAt: new Date(Date.now() + 15 * 60_000),
  });
  return id;
}

const needsCodeOut = (attemptId: string): SignInOut => ({
  userId: 0, sessionId: "", needsLink: false, needsCode: true, attemptId,
});

/* ------------------------------------------------------------------ */
/* Actions                                                             */
/* ------------------------------------------------------------------ */

/** The connected Gemini key: the latest active Gemini row in
 *  Admin → API Keys that holds a secret. Extraction, Test and the
 *  status pill all run on this one key — connected in Config and
 *  used from there. The secret never leaves the server. */
async function storedGeminiKeys(ctx: Ctx): Promise<Array<{
  id: number; secret: string; fingerprint: string; label: string;
}>> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.apiKeys)
    .orderBy(asc(schema.apiKeys.id));
  return rows
    .filter((k) => k.provider === "gemini" && k.revoked === 0 && k.secret !== "")
    .map((k) => ({ id: k.id, secret: k.secret, fingerprint: k.fingerprint, label: k.label }));
}

/** Every Gemini call rotates through all connected keys in order;
 *  quota/error on one falls through to the next. */
async function geminiExtractRotating(ctx: Ctx, args: {
  prompt: string;
  image: { dataBase64: string; mimeType: string } | null;
  responseSchemaJson: string;
}): Promise<{ ok: boolean; json: string; error: string }> {
  const keys = await storedGeminiKeys(ctx);
  const secrets = keys.length ? keys.map((k) => k.secret) : [""];
  let last: { ok: boolean; json: string; error: string } =
    { ok: false, json: "", error: "Gemini is not connected" };
  for (const apiKey of secrets) {
    try {
      last = await ctx.executePrivileged(
        privilegedContracts.geminiExtract, { apiKey, ...args });
      if (last.ok) return last;
    } catch (e) {
      last = { ok: false, json: "", error: e instanceof Error ? e.message : "Gemini failed" };
    }
  }
  return last;
}

const geminiFingerprint = (secret: string) =>
  `${secret.slice(0, 4)}••••${secret.slice(-3)}`;

/** Live-proof a candidate/stored key. A 429/5xx from Google also
 *  proves the key reached Google (quota/overload, not a bad key). */
async function pingGeminiKey(
  ctx: Ctx, apiKey: string,
): Promise<{ ok: boolean; error: string }> {
  try {
    const ping = await ctx.executePrivileged(
      privilegedContracts.geminiPing, { apiKey },
    );
    if (ping.ok || /Gemini HTTP (429|5\d\d)/.test(ping.error)) {
      return { ok: true, error: "" };
    }
    return { ok: false, error: geminiPlainError(ping.error) };
  } catch (e) {
    return {
      ok: false,
      error: geminiPlainError(e instanceof Error ? e.message : ""),
    };
  }
}

/** Status for Admin → API Keys. A stored key is Connected once a
 *  live ping proves it (cached 5 min so opening Admin doesn't burn
 *  quota); a stored key Google rejects says so with the real error.
 *  No stored key: try the Muse connector surrogate route, and if
 *  that is unreachable the honest state is Not connected — paste
 *  the key in the sheet to connect it here. */
let geminiConnectedCache: {
  at: number; connected: boolean; error: string;
  fingerprint: string; keyId: number | null;
  keys: Array<{ id: number; fingerprint: string; available: boolean; label: string }>;
} | null = null;
async function geminiConnected(ctx: Ctx) {
  const keys = await storedGeminiKeys(ctx);
  const cacheKey = keys.map((k) => k.id).join(",");
  const cached = geminiConnectedCache;
  if (cached && cached.fingerprint === cacheKey
    && Date.now() - cached.at < (cached.connected ? 300_000 : 30_000)) {
    return cached;
  }
  const checked = await Promise.all(keys.map(async (k) => ({
    id: k.id,
    fingerprint: k.fingerprint || geminiFingerprint(k.secret),
    label: k.label,
    available: (await pingGeminiKey(ctx, k.secret)).ok,
  })));
  let connected = checked.some((k) => k.available);
  if (!keys.length) {
    try {
      connected = (await ctx.executePrivileged(
        privilegedContracts.geminiStatus, {},
      )).connected || (await pingGeminiKey(ctx, "")).ok;
    } catch { connected = false; }
  }
  const result = {
    at: Date.now(), connected, error: "",
    fingerprint: cacheKey,
    keyId: checked.find((k) => k.available)?.id ?? keys[0]?.id ?? null,
    keys: checked,
  };
  geminiConnectedCache = result;
  return result;
}

export const Actions = {
  /* 2. State read — the whole app in one query (5 friends, small data). */
  getState: defineAction({
    description: "Returns Splitt data for the signed-in user: users, categories, payment methods and the transactions they are part of (developer sees all; the rule applies to admin too); API keys and sessions only for admins.",
    request: z.object({
      actorId: actorIn,
      sessionId: sessionIn,
    }),
    response: z.object({
      users: z.array(userOut), categories: z.array(categoryOut),
      paymentMethods: z.array(paymentMethodOut), transactions: z.array(transactionOut),
      apiKeys: z.array(apiKeyOut), logs: z.array(logOut),
      sessions: z.array(z.object({
        id: z.string(), userId: z.number(), device: z.string(),
        createdAt: z.string(), lastSeenAt: z.string(),
      })),
      sessionRevoked: z.boolean(),
      // Own bookkeeper tokens, metadata only — never hash or raw.
      myTokens: z.array(z.object({
        id: z.number(), label: z.string(), prefix: z.string(),
        scopes: z.string(), createdAt: z.string(),
        lastUsedAt: z.string().nullable(),
      })),
      ledgerDefault: z.string(),
      rowIconMode: z.enum(["attachment", "category"]),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const actor = await resolveActor(ctx, args.actorId, args.sessionId);
      const isAdmin = actor?.role === "admin";
      const isDeveloper = actor?.role === "developer";
      const empty = {
        users: [], categories: [], paymentMethods: [], transactions: [],
        apiKeys: [], logs: [], sessions: [], myTokens: [], ledgerDefault: "",
        rowIconMode: "attachment" as const,
      };
      if (!actor) {
        // Pre-sign-in (or a legacy/killed session): nothing leaves
        // the server. Login is Clerk-only, not a roster.
        return { ...empty, sessionRevoked: args.actorId !== null };
      }
      if (args.sessionId) {
        const [session] = await db.select().from(schema.sessions)
          .where(eq(schema.sessions.id, await hashSessionId(args.sessionId)));
        if (!session || session.revoked === 1 || session.userId !== actor.id
          || (session.expiresAt && session.expiresAt.getTime() <= Date.now())) {
          return { ...empty, sessionRevoked: true };
        }
        if (Date.now() - session.lastSeenAt.getTime() > 5 * 60_000) {
          // Sliding renewal: using the app keeps the session
          // alive another 90 days — no repeat sign-ins.
          await db.update(schema.sessions).set({
            lastSeenAt: new Date(),
            expiresAt: new Date(Date.now() + SESSION_MS),
          }).where(eq(schema.sessions.id, session.id));
        }
      }
      // Ended sessions disappear on their own: prune before the
      // admin list is read, so only active sessions are returned.
      if (isAdmin) await pruneEndedSessions(ctx);
      const [users, categories, paymentMethods, txns, splits, items, assignments, apiKeys, logs, txnCats, attachmentRows, prefs, sessionRows, myTokenRows] =
        await Promise.all([
          db.select().from(schema.users).orderBy(asc(schema.users.sortOrder), asc(schema.users.id)),
          db.select().from(schema.categories).orderBy(asc(schema.categories.id)),
          db.select().from(schema.paymentMethods).orderBy(asc(schema.paymentMethods.id)),
          db.select().from(schema.transactions).orderBy(desc(schema.transactions.date), desc(schema.transactions.id)),
          db.select().from(schema.splits),
          db.select().from(schema.items).orderBy(asc(schema.items.id)),
          db.select().from(schema.itemAssignments),
          db.select().from(schema.apiKeys).orderBy(desc(schema.apiKeys.id)),
          db.select().from(schema.logs).orderBy(desc(schema.logs.id)).limit(500),
          db.select().from(schema.transactionCategories)
            .orderBy(asc(schema.transactionCategories.position)),
          db.select().from(schema.attachments),
          db.select().from(schema.userPreferences)
            .where(eq(schema.userPreferences.userId, actor.id)),
          isAdmin
            ? db.select().from(schema.sessions).orderBy(desc(schema.sessions.lastSeenAt))
            : Promise.resolve([]),
          db.select().from(schema.personalTokens)
            .where(eq(schema.personalTokens.userId, actor.id))
            .orderBy(desc(schema.personalTokens.id)),
        ]) as [
          Row<typeof schema.users>[], Row<typeof schema.categories>[],
          Row<typeof schema.paymentMethods>[], Row<typeof schema.transactions>[],
          Row<typeof schema.splits>[], Row<typeof schema.items>[],
          Row<typeof schema.itemAssignments>[], Row<typeof schema.apiKeys>[],
          Row<typeof schema.logs>[], Row<typeof schema.transactionCategories>[],
          Row<typeof schema.attachments>[], Row<typeof schema.userPreferences>[],
          Row<typeof schema.sessions>[], Row<typeof schema.personalTokens>[],
        ];
      const splitsByTxn = groupBy(splits, (s) => s.transactionId);
      const itemsByTxn = groupBy(items, (i) => i.transactionId);
      const assignmentsByItem = groupBy(assignments, (a) => a.itemId);
      const catsByTxn = groupBy(txnCats, (c) => c.transactionId);
      // Visibility rule, enforced here on the server: only the
      // transactions this person is part of ever leave it (admin
      // included; developer sees all). Items, splits, categories
      // and attachments below are scoped to the same rows.
      const assignedByTxn = new Map<number, number[]>();
      for (const item of items) {
        const ids = (assignmentsByItem.get(item.id) ?? []).map((a) => a.userId);
        if (ids.length > 0) {
          assignedByTxn.set(item.transactionId,
            [...(assignedByTxn.get(item.transactionId) ?? []), ...ids]);
        }
      }
      const visibleTxns = txns.filter((t) => canSeeTransaction(actor, {
        paidById: t.paidById, createdById: t.createdById,
        splitUserIds: (splitsByTxn.get(t.id) ?? []).map((sp) => sp.userId),
        assignedUserIds: assignedByTxn.get(t.id) ?? [],
      }));
      const visibleTxnIds = new Set(visibleTxns.map((t) => t.id));
      // Blob URLs resolve in parallel — awaiting each in turn made
      // getState slower with every attachment/avatar added.
      const attachmentsByTxn = new Map<number, Array<{ id: number; name: string; mimeType: string; url: string; isDefault: boolean }>>();
      const sortedAttachments = attachmentRows
        .filter((att) => visibleTxnIds.has(att.transactionId))
        .sort((a, b) => a.id - b.id);
      const attachmentUrls = await Promise.all(
        sortedAttachments.map((att) => ctx.blobs.getUrl(att.blobKey)),
      );
      sortedAttachments.forEach((att, i) => {
        const list = attachmentsByTxn.get(att.transactionId) ?? [];
        list.push({
          id: att.id, name: att.name, mimeType: att.mimeType,
          isDefault: att.isDefault === 1,
          url: attachmentUrls[i] ?? "",
        });
        attachmentsByTxn.set(att.transactionId, list);
      });
      const avatarUrlByUser = new Map<number, string>(
        await Promise.all(users
          .filter((u) => u.avatarBlobKey)
          .map(async (u) =>
            [u.id, await ctx.blobs.getUrl(u.avatarBlobKey)] as const)),
      );
      const methodOwner = new Map(paymentMethods.map((m) => [m.id, m.ownerId]));
      return {
        // Emails only for admins and the person themselves.
        // One-time codes never leave the server except in the
        // Generate popup response.
        users: users.map((u) => ({
          id: u.id, name: u.name, username: u.username, role: u.role,
          color: u.color, aliases: u.aliases,
          avatarUrl: avatarUrlByUser.get(u.id) ?? "",
          active: u.active === 1, hasAccount: u.hasAccount === 1,
          email: isAdmin || u.id === actor.id ? u.email : "",
        })),
        categories: categories.map((c) => ({
          id: c.id, name: c.name, icon: c.icon, color: c.color,
          aliases: c.aliases, active: c.active === 1,
        })),
        paymentMethods: paymentMethods
          .filter((m) => isAdmin || isDeveloper
            || m.ownerId === null || m.ownerId === actor.id
            || visibleTxns.some((t) => t.paymentMethodId === m.id))
          .map((m) => ({
            id: m.id, ownerId: m.ownerId, label: m.label, last4: m.last4,
            color: m.color, styleIcon: m.styleIcon, aliases: m.aliases,
            reconcilable: m.reconcilable === 1, active: m.active === 1,
            replacedById: m.replacedById,
          })),
        transactions: visibleTxns.map((t) => ({
          id: t.id, type: t.type, date: t.date, merchant: t.merchant,
          amountCents: t.amountCents, taxCents: t.taxCents, tipCents: t.tipCents,
          categoryIds: (catsByTxn.get(t.id) ?? []).map((c) => c.categoryId),
          paidById: t.paidById, paymentMethodId: t.paymentMethodId,
          source: t.source, note: t.note, needsReview: t.needsReview === 1, duplicateOk: t.duplicateOk === 1,
          createdById: t.createdById, createdAt: t.createdAt.toISOString(),
          updatedAt: t.updatedAt.toISOString(),
          attachments: attachmentsByTxn.get(t.id) ?? [],
          splits: (splitsByTxn.get(t.id) ?? [])
            .map((s) => ({ userId: s.userId, amountCents: s.amountCents })),
          items: (itemsByTxn.get(t.id) ?? []).map((i) => ({
            // Legacy rows: quantity × unit_cents was the line total.
            id: i.id, name: i.name, amountCents: i.quantity * i.unitCents,
            assignments: (assignmentsByItem.get(i.id) ?? [])
              .map((a) => ({ userId: a.userId, amountCents: a.amountCents })),
          })),
        })),
        // API keys/sessions are admin-only. Logs: developer sees all;
        // admin sees everything except transaction/statement logs for
        // transactions they are not part of (the visibility rule);
        // members see category logs and their own payment-method logs
        // (shown under each card).
        myTokens: myTokenRows
          .filter((t) => t.revoked === 0)
          .map((t) => ({
            id: t.id, label: t.label, prefix: t.prefix, scopes: t.scopes,
            createdAt: t.createdAt.toISOString(),
            lastUsedAt: t.lastUsedAt?.toISOString() ?? null,
          })),
        ledgerDefault: prefs[0]?.ledgerDefault ?? "",
        rowIconMode: prefs[0]?.rowIcon ?? "attachment",
        sessionRevoked: false,
        sessions: sessionRows
          .filter((row) => row.revoked === 0
            && (!row.expiresAt || row.expiresAt.getTime() > Date.now()))
          .map((row) => ({
            id: row.id, userId: row.userId, device: row.device,
            createdAt: row.createdAt.toISOString(),
            lastSeenAt: row.lastSeenAt.toISOString(),
          })),
        apiKeys: (isAdmin ? apiKeys : []).map((k) => ({
          id: k.id, label: k.label, provider: k.provider, prefix: k.prefix,
          fingerprint: k.fingerprint, hasSecret: k.secret !== "",
          revoked: k.revoked === 1,
          createdAt: k.createdAt.toISOString(),
        })),
        logs: logs
          .filter((l) => {
            if (isDeveloper) return true;
            if (isAdmin) {
              if (l.entityType === "transaction") {
                return (l.entityId !== null && visibleTxnIds.has(l.entityId))
                  || l.actor === actor.name;
              }
              if (l.entityType === "statement") return l.actor === actor.name;
              return true;
            }
            return l.entityType === "category"
              || (l.entityType === "payment_method"
                && l.entityId !== null && methodOwner.get(l.entityId) === actor.id);
          })
          .map((l) => ({
            id: l.id, actor: l.actor, action: l.action, detail: l.detail,
            entityType: l.entityType, entityId: l.entityId, changes: l.changes,
            createdAt: l.createdAt.toISOString(),
          })),
      };
    },
  }),

  /* 2b. Sign-in. Password and emailed code run server-side
         (clerk.ts). No Google or other social sign-in.
         Both routes finish through finishClerkSignIn. */
  signInPassword: defineAction({
    description: "Signs in with email and password, verified by Clerk on the server; may ask for an emailed code when Clerk wants extra proof. Accounts are created by the admin only.",
    request: z.object({
      identifier: z.string().trim().min(1).max(200),
      password: z.string().min(1).max(200),
      device: z.string().max(120).default(""),
    }),
    response: signInOut,
    async handler(ctx, args): Promise<SignInOut> {
      await enforceRateLimit(ctx, RATE_LIMITS.passwordSignIn, args.identifier);
      const result = await clerkPasswordSignIn(args.identifier, args.password);
      if (result.kind === "code") {
        return needsCodeOut(await parkSignInAttempt(ctx, result));
      }
      const done = await finishClerkSignIn(ctx, result.token, args.device, "");
      if (done.needsLink) {
        // Hold the verified token server-side for the link step.
        const db = ctx.db<typeof schema>();
        const id = randomHex(24);
        await db.insert(schema.signInAttempts).values({
          id, sessionToken: result.token,
          expiresAt: new Date(Date.now() + 15 * 60_000),
        });
        return { ...done, attemptId: id };
      }
      return done;
    },
  }),

  sendSignInCode: defineAction({
    description: "Emails a Clerk sign-in code to an existing account's email (accounts are created by the admin only).",
    request: z.object({
      identifier: z.string().trim().min(1).max(200),
    }),
    response: z.object({ attemptId: z.string() }),
    async handler(ctx, args) {
      await enforceRateLimit(ctx, RATE_LIMITS.sendCode, args.identifier);
      const result = await clerkSendEmailCode(args.identifier);
      if (result.kind !== "code") {
        throw new Error("Email codes aren't available for this account — use your password.");
      }
      return { attemptId: await parkSignInAttempt(ctx, result) };
    },
  }),

  completeSignIn: defineAction({
    description: "Completes a parked sign-in: verifies the emailed code, or links a first-time person with their admin-given code.",
    request: z.object({
      attemptId: z.string().min(1).max(80),
      code: z.string().trim().max(12).default(""),
      linkCode: z.string().trim().max(20).default(""),
      device: z.string().max(120).default(""),
    }),
    response: signInOut,
    async handler(ctx, args): Promise<SignInOut> {
      const db = ctx.db<typeof schema>();
      const [attempt] = await db.select().from(schema.signInAttempts)
        .where(eq(schema.signInAttempts.id, args.attemptId));
      if (!attempt || attempt.expiresAt.getTime() <= Date.now()) {
        throw new Error("That sign-in expired — start again.");
      }
      let token = attempt.sessionToken;
      if (!token) {
        if (!args.code) throw new Error("Enter the code from your email.");
        try {
          await enforceRateLimit(ctx, RATE_LIMITS.codeTries, attempt.id);
        } catch (error) {
          // Tries exhausted: the parked sign-in dies with them.
          await db.delete(schema.signInAttempts)
            .where(eq(schema.signInAttempts.id, attempt.id));
          throw error;
        }
        const result = await clerkVerifyEmailCode(
          attempt.clerkSignInId, attempt.clientToken,
          attempt.factor, args.code);
        if (result.kind === "code") {
          // Clerk wants a second emailed code: re-park and ask again.
          await db.update(schema.signInAttempts).set({
            clerkSignInId: result.signInId,
            clientToken: result.clientToken,
            factor: result.factor,
            expiresAt: new Date(Date.now() + 15 * 60_000),
          }).where(eq(schema.signInAttempts.id, attempt.id));
          return needsCodeOut(attempt.id);
        }
        token = result.token;
        await db.update(schema.signInAttempts)
          .set({ sessionToken: token })
          .where(eq(schema.signInAttempts.id, attempt.id));
      }
      const done = await finishClerkSignIn(
        ctx, token, args.device, args.linkCode);
      if (done.needsLink) return { ...done, attemptId: attempt.id };
      await db.delete(schema.signInAttempts)
        .where(eq(schema.signInAttempts.id, attempt.id));
      return done;
    },
  }),


  /* Passkey device sign-in (deviceCredential.ts).
     Enrolment needs a live password/code session and issues a
     device token expiring in 30 days; sign-out does not revoke
     it, so the login screen can offer Passkey afterwards.
     Passkey sign-in never extends the expiry — after 30 days
     password or emailed code is required again. */
  enrolDeviceCredential: defineAction({
    description: "Registers this device's Passkey credential after a password or code sign-in and issues a 30-day device sign-in token.",
    request: z.object({
      actorId: actorIn, sessionId: sessionIn,
      credentialId: z.string().min(1).max(500),
      publicKey: z.string().min(1).max(2000),
      alg: z.number().int(),
      device: z.string().max(120).default(""),
    }),
    response: z.object({ deviceToken: z.string(), expiresAt: z.string() }),
    async handler(ctx, args) {
      const actor = await requireActor(ctx, args.actorId, args.sessionId);
      if (!isUsablePublicKey(args.publicKey, args.alg)) {
        throw new Error("Passkey setup didn't finish — try again.");
      }
      const db = ctx.db<typeof schema>();
      const existing = await db.select().from(schema.deviceCredentials)
        .where(eq(schema.deviceCredentials.userId, actor.id));
      for (const row of existing) {
        if (row.credentialId === args.credentialId) {
          await db.delete(schema.deviceCredentials)
            .where(eq(schema.deviceCredentials.tokenHash, row.tokenHash));
        }
      }
      const deviceToken = randomHex(32);
      const expiresAt = new Date(Date.now() + DEVICE_CREDENTIAL_MS);
      await db.insert(schema.deviceCredentials).values({
        tokenHash: hashDeviceToken(deviceToken),
        userId: actor.id,
        credentialId: args.credentialId,
        publicKey: args.publicKey,
        alg: args.alg,
        device: args.device,
        expiresAt,
      });
      await writeLog(ctx, actor.name, "session.device_enrolled",
        `${actor.name} set up Passkey sign-in${args.device ? ` · ${args.device}` : ""}`,
        "user", actor.id,
        [{ field: "device sign-in", old: "not set up", new: "30 days" }]);
      ctx.invalidateQueries();
      return { deviceToken, expiresAt: expiresAt.toISOString() };
    },
  }),

  revokeDeviceCredential: defineAction({
    description: "Turns off Passkey sign-in for this device credential.",
    request: z.object({
      actorId: actorIn, sessionId: sessionIn,
      credentialId: z.string().min(1).max(500),
    }),
    response: okOut,
    async handler(ctx, args) {
      const actor = await requireActor(ctx, args.actorId, args.sessionId);
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.deviceCredentials)
        .where(eq(schema.deviceCredentials.userId, actor.id));
      for (const row of rows) {
        if (row.credentialId === args.credentialId) {
          await db.delete(schema.deviceCredentials)
            .where(eq(schema.deviceCredentials.tokenHash, row.tokenHash));
        }
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deviceLoginChallenge: defineAction({
    description: "Issues a single-use challenge for Passkey sign-in on an enrolled device.",
    request: z.object({ deviceToken: z.string().min(1).max(200) }),
    response: z.object({ challenge: z.string(), expiresAt: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.deviceCredentials)
        .where(eq(schema.deviceCredentials.tokenHash,
          hashDeviceToken(args.deviceToken)));
      if (!row || row.revoked === 1) {
        throw new Error("Passkey sign-in isn't set up on this device — use password or email code.");
      }
      if (row.expiresAt.getTime() <= Date.now()) {
        throw new Error("Passkey sign-in expired — use password or email code.");
      }
      const challenge = Buffer.from(
        crypto.getRandomValues(new Uint8Array(32)));
      await db.update(schema.deviceCredentials).set({
        challengeHash: hashChallenge(challenge),
        challengeExpiresAt: new Date(Date.now() + 5 * 60_000),
      }).where(eq(schema.deviceCredentials.tokenHash, row.tokenHash));
      return {
        challenge: challenge.toString("base64url"),
        expiresAt: row.expiresAt.toISOString(),
      };
    },
  }),

  deviceLogin: defineAction({
    description: "Signs in with a verified Passkey assertion on an enrolled device, within its 30-day window.",
    request: z.object({
      deviceToken: z.string().min(1).max(200),
      credentialId: z.string().min(1).max(500),
      authenticatorData: z.string().min(1).max(4000),
      clientDataJSON: z.string().min(1).max(4000),
      signature: z.string().min(1).max(4000),
      device: z.string().max(120).default(""),
    }),
    response: signInOut,
    async handler(ctx, args): Promise<SignInOut> {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.deviceCredentials)
        .where(eq(schema.deviceCredentials.tokenHash,
          hashDeviceToken(args.deviceToken)));
      if (!row || row.revoked === 1) {
        throw new Error("Passkey sign-in isn't set up on this device — use password or email code.");
      }
      if (row.expiresAt.getTime() <= Date.now()) {
        throw new Error("Passkey sign-in expired — use password or email code.");
      }
      // Challenge is single-use whatever happens next.
      await db.update(schema.deviceCredentials).set({
        challengeHash: "", challengeExpiresAt: null,
      }).where(eq(schema.deviceCredentials.tokenHash, row.tokenHash));
      verifyAssertion(row, args);
      const [user] = await db.select().from(schema.users)
        .where(eq(schema.users.id, row.userId));
      if (!user || user.active !== 1 || user.hasAccount !== 1) {
        throw new Error("Passkey sign-in isn't available — use password or email code.");
      }
      await db.update(schema.deviceCredentials)
        .set({ lastUsedAt: new Date() })
        .where(eq(schema.deviceCredentials.tokenHash, row.tokenHash));
      const sessionId = await createSession(
        ctx, user, args.device || row.device);
      return {
        userId: user.id, sessionId, needsLink: false,
        needsCode: false, attemptId: "",
      };
    },
  }),

  signOut: defineAction({
    description: "Signs out the current session.",
    request: z.object({
      actorId: actorIn, sessionId: sessionIn,
    }),
    response: okOut,
    async handler(ctx, args) {
      const actor = await resolveActor(ctx, args.actorId, args.sessionId);
      if (actor && args.sessionId) {
        const db = ctx.db<typeof schema>();
        await db.delete(schema.sessions)
          .where(eq(schema.sessions.id, await hashSessionId(args.sessionId)));
        await writeLog(ctx, actor.name, "session.signed_out",
          `${actor.name} signed out`, "user", actor.id,
          [{ field: "session", old: "signed in", new: "signed out" }]);
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  killSessions: defineAction({
    description: "Kills signed-in sessions (admin): the listed ids, or every session when all=true. Killed devices sign out on next load.",
    request: z.object({
      actorId: actorIn,
      sessionId: sessionIn,
      sessionIds: z.array(z.string().max(80)).max(200).default([]),
      all: z.boolean().default(false),
    }),
    response: z.object({ killed: z.number() }),
    async handler(ctx, args) {
      const actor = await requireAdmin(ctx, args.actorId, args.sessionId);
      const db = ctx.db<typeof schema>();
      await pruneEndedSessions(ctx);
      const rows = await db.select().from(schema.sessions);
      const doomed = rows.filter((row) =>
        args.all || args.sessionIds.includes(row.id));
      for (const row of doomed) {
        await db.delete(schema.sessions)
          .where(eq(schema.sessions.id, row.id));
      }
      if (doomed.length > 0) {
        await writeLog(ctx, actor.name, "session.killed",
          `Killed ${doomed.length} session${doomed.length === 1 ? "" : "s"}`,
          "user", actor.id,
          [{ field: "active sessions", old: String(doomed.length), new: "0" }]);
      }
      ctx.invalidateQueries();
      return { killed: doomed.length };
    },
  }),

  /* 3. Transactions */
  saveTransaction: defineAction({
    description: "Creates or updates one transaction with its splits and items.",
    privileged: [privilegedContracts.sanitizeImage],
    request: transactionIn,
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const actor = await requireActor(ctx, args.actorId, args.sessionId);
      const db = ctx.db<typeof schema>();
      const before = args.id === null ? null
        : (await db.select().from(schema.transactions)
          .where(eq(schema.transactions.id, args.id)))[0] ?? null;
      if (args.id !== null && !before) {
        throw new Error("That transaction no longer exists.");
      }
      if (before) await requireCanTouchTransaction(ctx, actor, before);
      await validateTransaction(ctx, args);
      const id = await saveTransactionRow(ctx, args);
      await writeLog(ctx, actor.name, args.id === null ? "transaction.created" : "transaction.updated",
        `${args.merchant || "(no merchant)"} · ${fmtCents(args.amountCents)} · ${args.type}`,
        "transaction", id,
        diffFields(
          before ? {
            merchant: before.merchant, date: before.date, type: before.type,
            amount: fmtCents(before.amountCents),
            tax: fmtCents(before.taxCents), tip: fmtCents(before.tipCents),
            note: before.note, needsReview: before.needsReview === 1,
          } : null,
          {
            merchant: args.merchant, date: args.date, type: args.type,
            amount: fmtCents(args.amountCents),
            tax: fmtCents(args.taxCents), tip: fmtCents(args.tipCents),
            note: args.note, needsReview: args.needsReview,
          },
          { merchant: "merchant", date: "date", type: "type", amount: "amount", tax: "tax", tip: "tip", note: "note", needsReview: "needs review" },
        ));
      ctx.invalidateQueries();
      return { id };
    },
  }),

  deleteTransaction: defineAction({
    description: "Deletes one transaction with its splits and items.",
    request: idIn,
    response: okOut,
    async handler(ctx, args) {
      const actor = await requireActor(ctx, args.actorId, args.sessionId);
      const db = ctx.db<typeof schema>();
      const [txn] = await db.select().from(schema.transactions).where(eq(schema.transactions.id, args.id));
      if (!txn) throw new Error("That transaction no longer exists.");
      await requireCanTouchTransaction(ctx, actor, txn);
      const itemRows = await db.select({ id: schema.items.id })
        .from(schema.items).where(eq(schema.items.transactionId, args.id));
      const attRows = await db.select().from(schema.attachments)
        .where(eq(schema.attachments.transactionId, args.id));
      for (const att of attRows) await ctx.blobs.delete(att.blobKey).catch(() => undefined);
      const statements: BatchItem<"sqlite">[] = [
        db.delete(schema.transactions).where(eq(schema.transactions.id, args.id)),
        db.delete(schema.splits).where(eq(schema.splits.transactionId, args.id)),
        db.delete(schema.items).where(eq(schema.items.transactionId, args.id)),
        db.delete(schema.transactionCategories)
          .where(eq(schema.transactionCategories.transactionId, args.id)),
        db.delete(schema.attachments).where(eq(schema.attachments.transactionId, args.id)),
      ];
      if (itemRows.length > 0) {
        statements.push(db.delete(schema.itemAssignments)
          .where(inArray(schema.itemAssignments.itemId, itemRows.map((i) => i.id))));
      }
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
      await writeLog(ctx, actor.name, "transaction.deleted",
        `${txn?.merchant || "(no merchant)"} · ${fmtCents(txn?.amountCents ?? 0)}`,
        "transaction", args.id,
        diffFields(
          txn ? {
            merchant: txn.merchant, date: txn.date, type: txn.type,
            amount: fmtCents(txn.amountCents), note: txn.note,
          } : null,
          null,
          { merchant: "merchant", date: "date", type: "type", amount: "amount", note: "note" },
        ));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  bulkSetCategory: defineAction({
    description: "Sets one category (or none) on many transactions at once.",
    request: z.object({
      actorId: actorIn, sessionId: sessionIn,
      ids: z.array(z.number()).min(1).max(500),
      categoryId: z.number().nullable(),
    }),
    response: okOut,
    async handler(ctx, args) {
      const actor = await requireActor(ctx, args.actorId, args.sessionId);
      const db = ctx.db<typeof schema>();
      const ids = [...new Set(args.ids)];
      const found = await db.select().from(schema.transactions)
        .where(inArray(schema.transactions.id, ids));
      if (found.length !== ids.length) {
        throw new Error("One of those transactions no longer exists — refresh and try again.");
      }
      const participation = await participationByTxn(ctx, found);
      if (found.some((t) => {
        const mine = participation.get(t.id);
        return !mine || !canSeeTransaction(actor, mine);
      })) {
        throw new Error("One of those transactions no longer exists — refresh and try again.");
      }
      if (args.categoryId !== null) {
        const [cat] = await db.select({ id: schema.categories.id })
          .from(schema.categories)
          .where(eq(schema.categories.id, args.categoryId));
        if (!cat) throw new Error("That category no longer exists — pick another.");
      }
      const statements: BatchItem<"sqlite">[] = [
        db.delete(schema.transactionCategories)
          .where(inArray(schema.transactionCategories.transactionId, ids)),
      ];
      if (args.categoryId !== null) {
        statements.push(db.insert(schema.transactionCategories).values(
          ids.map((transactionId) => ({
            transactionId, categoryId: args.categoryId as number, position: 0,
          }))));
      }
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
      const category = args.categoryId === null ? null
        : (await db.select().from(schema.categories)
          .where(eq(schema.categories.id, args.categoryId)))[0] ?? null;
      await writeLog(ctx, actor.name, "transaction.updated",
        `${ids.length} transactions · category ${category?.name ?? "none"}`,
        "transaction", ids[0] ?? null);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  transcribeAudio: defineAction({
    description: "Transcribes a short voice recording with the connected Gemini key. Saves nothing.",
    privileged: [privilegedContracts.geminiExtract],
    request: z.object({
      actorId: actorIn, sessionId: sessionIn,
      audio: z.object({
        dataBase64: z.string().max(14_000_000),
        mimeType: z.string().max(80),
      }),
    }),
    response: z.object({ ok: z.boolean(), transcript: z.string(), error: z.string() }),
    async handler(ctx, args) {
      const actor = await requireActor(ctx, args.actorId, args.sessionId);
      await enforceRateLimit(ctx, RATE_LIMITS.aiIntake, String(actor.id));
      const mime = args.audio.mimeType.split(";")[0].trim().toLowerCase();
      if (!["audio/mp4","audio/mpeg","audio/wav","audio/webm","audio/ogg","audio/aac","audio/flac","audio/x-m4a"].includes(mime)) {
        return { ok: false, transcript: "", error: "That recording couldn't be read — try again." };
      }
      if (!(await storedGeminiKeys(ctx)).length && !process.env.GEMINI_API_KEY) {
        return { ok: false, transcript: "", error: "Gemini key isn't connected — add it in Config \u2192 Admin \u2192 API Keys." };
      }
      try {
        const gemini = await geminiExtractRotating(ctx, {
          prompt: "Transcribe this audio exactly as spoken. Return only the transcript.",
          image: { dataBase64: args.audio.dataBase64, mimeType: mime === "audio/x-m4a" ? "audio/mp4" : mime },
          responseSchemaJson: JSON.stringify(geminiSchema(z.object({ transcript: z.string() }))),
        });
        if (!gemini.ok) throw new Error(gemini.error);
        const parsed = z.object({ transcript: z.string() }).parse(JSON.parse(gemini.json) as unknown);
        return { ok: true, transcript: parsed.transcript.trim(), error: "" };
      } catch (e) {
        return { ok: false, transcript: "", error: geminiPlainError(e instanceof Error ? e.message : "") };
      }
    },
  }),

  /* 4a. Intake extraction — structured schema, catalog-matched to IDs,
         hold checks attached. Extraction only; the user confirms in the form. */
  extractIntake: defineAction({
    description: "Extracts one transaction from a description or receipt photo with the connected Gemini key (built-in reader as fallback), matches people/categories/payment methods to the config catalog, and returns a form draft plus hold checks. When the input is unreadable or contains no transaction, returns a chat-style reply instead of a draft — no form is opened. Saves nothing.",
    privileged: [privilegedContracts.geminiExtract, privilegedContracts.sanitizeImage],
    request: z.object({
      actorId: actorIn,
      sessionId: sessionIn,
      text: z.string().max(4000).default(""),
      image: z.object({
        name: z.string().max(160).default(""),
        dataBase64: z.string().max(base64Cap(UPLOAD_LIMITS.intakeImage)),
        mimeType: z.string().max(80),
      }).nullable().default(null),
    }),
    response: z.object({
      ok: z.boolean(),
      outcome: z.union([intakeOutcomeSchema, z.literal("error")]),
      message: z.string(),
      draft: resolvedDraftSchema.nullable(),
      holds: z.array(z.string()),
      engine: z.enum(["gemini", "builtin", "none"]),
    }),
    async handler(ctx, args) {
      const actor = await requireActor(ctx, args.actorId, args.sessionId);
      await enforceRateLimit(ctx, RATE_LIMITS.aiIntake, String(actor.id));
      // Receipt photo gate: real image, size-limited, re-saved fresh
      // before any reader sees it. Nothing is stored here.
      let image: { dataBase64: string; mimeType: string } | null = null;
      if (args.image) {
        try {
          const cleaned = await cleanUpload(
            { name: args.image.name, mimeType: args.image.mimeType, dataBase64: args.image.dataBase64 },
            { maxBytes: UPLOAD_LIMITS.intakeImage, allowPdf: false, label: "Receipt photo" },
            hostReEncoder(ctx),
          );
          image = { dataBase64: bytesToBase64(cleaned.bytes), mimeType: cleaned.mimeType };
        } catch (error) {
          return {
            ok: false, outcome: "error" as const,
            message: error instanceof Error ? error.message : "That photo couldn't be used.",
            draft: null, holds: [], engine: "none" as const,
          };
        }
      }
      const db = ctx.db<typeof schema>();
      const [users, categories, paymentMethods] = await Promise.all([
        db.select().from(schema.users).orderBy(asc(schema.users.sortOrder), asc(schema.users.id)),
        db.select().from(schema.categories).orderBy(asc(schema.categories.id)),
        db.select().from(schema.paymentMethods).orderBy(asc(schema.paymentMethods.id)),
      ]);
      const catalog: Catalog = {
        // Developer is never matched as payer/split person.
        users: users.filter((u) => u.role !== "developer")
          .map((u) => ({ id: u.id, name: u.name, aliases: u.aliases, active: u.active === 1 })),
        categories: categories.filter((c) => c.active === 1)
          .map((c) => ({ id: c.id, name: c.name, aliases: c.aliases })),
        paymentMethods: paymentMethods.map((m) => ({
          id: m.id, label: m.label, last4: m.last4, aliases: m.aliases,
        })),
      };
      const today = new Date().toISOString().slice(0, 10);
      const people = catalog.users.filter((u) => u.active)
        .map((u) => (u.aliases ? `${u.name} (also: ${u.aliases})` : u.name)).join(", ");
      const prompt = [
        `Today is ${today}. People: ${people}.`,
        `Categories: ${catalog.categories.map((c) => c.name).join(", ")}.`,
        `Payment methods: ${catalog.paymentMethods.map((m) => m.label + (m.last4 ? ` ••${m.last4}` : "")).join(", ")}.`,
        "First decide the outcome. Only a real expense, income or transfer with at least some readable detail is a transaction — partly readable is still a transaction (confidence low, unknown fields empty). A receipt-like image too blurry, dark or cropped to make out is unreadable; an image or message with no transaction in it is irrelevant. For unreadable/irrelevant, reply in message like a regular chat assistant (what you see, why you cannot use it, what to send instead) and leave every extraction field empty or 0 — never invent a transaction to fill the form.",
        "For a transaction, fill the form exactly. Amounts in whole cents. Report names exactly as stated — do not invent people, categories or payment methods that were not mentioned. Leave unknown fields empty or 0. Categories in order, first is primary. A person's split amount only when stated, otherwise null — never guess amounts. Itemise receipt lines when visible: item name exactly as printed (e.g. \"2x Coffee\"), amount is the line total, tax and tip separate. Set confidence low when the input is ambiguous or partly unreadable.",
        args.text ? `Input: ${args.text}` : "Input: the attached photo.",
      ].join("\n");
      // One finish for both engines: no transaction → chat reply,
      // no draft; a transaction → catalog-matched draft + holds.
      const finish = (raw: RawExtraction, engine: "gemini" | "builtin") => {
        if (raw.outcome !== "transaction") {
          return {
            ok: true, outcome: raw.outcome,
            message: intakeReply(raw.outcome, raw.message),
            draft: null, holds: [], engine,
          };
        }
        const { draft, holds } = resolveExtraction(raw, catalog);
        if (isEmptyDraft(draft)) {
          const outcome = args.image ? "unreadable" as const : "irrelevant" as const;
          return {
            ok: true, outcome, message: intakeReply(outcome, raw.message),
            draft: null, holds: [], engine,
          };
        }
        return {
          ok: true, outcome: "transaction" as const, message: "",
          draft, holds, engine,
        };
      };
      // Gemini first — it is the connected reader for describe/photo.
      try {
        const gemini = await geminiExtractRotating(ctx, {
            prompt,
            image,
            responseSchemaJson: JSON.stringify(geminiSchema(extractionSchema)),
          });
        if (gemini.ok) {
          const raw = extractionSchema.parse(JSON.parse(gemini.json) as unknown);
          return finish(raw, "gemini");
        }
      } catch {
        // fall through to the built-in reader
      }
      try {
        const images = image && (image.mimeType === "image/jpeg" || image.mimeType === "image/png")
          ? [{ dataBase64: image.dataBase64, mimeType: image.mimeType as "image/jpeg" | "image/png" }]
          : undefined;
        const raw = await ctx.inference.complete(prompt, { schema: extractionSchema, images });
        return finish(raw, "builtin");
      } catch {
        return {
          ok: false, outcome: "error" as const,
          message: "I couldn't read that just now — give it another try in a moment, or add it manually below.",
          draft: null, holds: [], engine: "none" as const,
        };
      }
    },
  }),

  /* 4a2. Statement reading — Gemini reads a PDF/photo statement into
         lines for the same import flow. The file is never stored. */
  extractStatement: defineAction({
    description: "Reads a PDF or photo bank/card statement with the connected Gemini key and returns its lines (date, merchant, signed cents) for review before import. Saves nothing.",
    privileged: [
      privilegedContracts.geminiExtract, privilegedContracts.sanitizeImage,
      privilegedContracts.extractPdfText,
    ],
    request: z.object({
      actorId: actorIn,
      sessionId: sessionIn,
      file: z.object({
        name: z.string().max(160).default(""),
        dataBase64: z.string().max(base64Cap(UPLOAD_LIMITS.statement)),
        mimeType: z.string().max(80),
      }),
    }),
    response: z.object({
      ok: z.boolean(),
      lines: z.array(statementLineSchema),
      error: z.string(),
    }),
    async handler(ctx, args) {
      const actor = await requireActor(ctx, args.actorId, args.sessionId);
      await enforceRateLimit(ctx, RATE_LIMITS.statementReads, String(actor.id));
      // Statement gate: real PDF/image by content, size-limited,
      // images re-saved fresh. The file is extracted, never stored.
      let file: { dataBase64: string; mimeType: string };
      try {
        const cleaned = await cleanUpload(args.file, {
          maxBytes: UPLOAD_LIMITS.statement, allowPdf: true, label: "Statement",
        }, hostReEncoder(ctx));
        file = { dataBase64: bytesToBase64(cleaned.bytes), mimeType: cleaned.mimeType };
      } catch (error) {
        return {
          ok: false, lines: [],
          error: error instanceof Error ? error.message : "Use a PDF or photo of the statement.",
        };
      }
      // No connected key is its own clear error — statement
      // reading has no built-in fallback.
      if (!(await storedGeminiKeys(ctx)).length && !process.env.GEMINI_API_KEY) {
        return {
          ok: false, lines: [],
          error: "Gemini key isn't connected — add it in Config → Admin → API Keys, then upload again.",
        };
      }
      const instructions = [
        "First decide the outcome: a readable bank/card statement, a statement too blurry/dark/cropped to read (unreadable), or not a statement at all (irrelevant). For unreadable/irrelevant, reply in message like a regular chat assistant (what you see, why you cannot use it, what to send instead) and return no lines — never invent lines.",
        "For a statement, read every transaction line. Amounts in signed whole cents: negative for money out (purchases, fees, withdrawals), positive for money in (payments, refunds, deposits).",
        "Dates as YYYY-MM-DD (use the statement year when a line shows only month/day). Merchant as printed, cleaned of reference numbers.",
        "Skip opening/closing balances, totals, interest summaries and headers — transaction lines only. Do not invent lines you cannot read.",
      ].join("\n");
      const responseSchemaJson =
        JSON.stringify(geminiSchema(statementLinesSchema));
      const readChunk = async (
        prompt: string, image: typeof file | null,
      ) => {
        const gemini = await geminiExtractRotating(ctx,
          { prompt, image, responseSchemaJson });
        if (!gemini.ok) throw new Error(gemini.error);
        return statementLinesSchema.parse(
          JSON.parse(gemini.json) as unknown);
      };
      try {
        // PDF with a real text layer: send the text (a few KB,
        // in page chunks) instead of the whole file (megabytes
        // of embedded fonts around that text — the upload
        // whose connection kept getting reset). Scanned PDFs
        // and photos, and PDFs whose text cannot be pulled
        // out, send the file itself as before.
        let chunks: string[] | null = null;
        if (file.mimeType === "application/pdf") {
          try {
            const extracted = await ctx.executePrivileged(
              privilegedContracts.extractPdfText,
              { dataBase64: file.dataBase64 },
            );
            const joined = extracted.pages.join("\n");
            if (extracted.ok && joined.length >= 300
              && /\d+\.\d{2}/.test(joined)) {
              chunks = [];
              let current = "";
              for (const page of extracted.pages) {
                if (current && current.length + page.length > 24_000) {
                  chunks.push(current);
                  current = "";
                }
                current += (current ? "\n\n" : "") + page;
              }
              if (current) chunks.push(current);
            }
          } catch { chunks = null; }
        }
        if (chunks && chunks.length > 40) {
          return {
            ok: false, lines: [],
            error: "That statement is too long to read in one go — split it into smaller PDFs, or use the CSV export.",
          };
        }
        const results = [];
        if (chunks) {
          for (const chunk of chunks) {
            results.push(await readChunk(
              instructions
                + "\n\nStatement text extracted from the PDF "
                + "(columns separated by spaces; a line may wrap):\n"
                + chunk,
              null,
            ));
          }
        } else {
          results.push(await readChunk(instructions, file));
        }
        const lines = results.flatMap((parsed) =>
          parsed.outcome === "statement"
            ? parsed.lines.filter((l) =>
              /^\d{4}-\d{2}-\d{2}$/.test(l.date) && l.amountCents !== 0)
            : []);
        if (lines.length > 0) {
          return { ok: true, lines: lines.slice(0, 500), error: "" };
        }
        // Unreadable / not a statement: the model's own chat reply,
        // shown as a warning in the sheet — nothing is imported.
        const first = results[0];
        return {
          ok: false, lines: [],
          error: first?.message.trim().slice(0, 400)
            || (first?.outcome === "unreadable"
              ? "I can't quite read that statement — it looks too blurry or cropped. Could you try a clearer photo, the PDF, or the CSV export?"
              : "That doesn't look like a bank or card statement, so there are no lines to import. Try the statement PDF/photo, or the CSV export."),
        };
      } catch (error) {
        return {
          ok: false, lines: [],
          error: statementGeminiError(
            error instanceof Error ? error.message : ""),
        };
      }
    },
  }),

  /* 4a3. Connected Gemini key (Admin → API Keys): the key is
         connected here and extraction runs on it. Status returns
         only the masked fingerprint; the secret never leaves the
         server and is never logged. */
  geminiKeyStatus: defineAction({
    description: "Reports the Gemini key connected in Admin API Keys (masked fingerprint, live-proved) that extraction runs on (admin). Never returns the key value.",
    privileged: [
      privilegedContracts.geminiStatus,
      privilegedContracts.geminiPing,
    ],
    request: z.object({
      actorId: actorIn,
      sessionId: sessionIn,
    }),
    response: z.object({
      connected: z.boolean(), fingerprint: z.string(), error: z.string(),
      keyId: z.number().nullable(),
      keys: z.array(z.object({
        id: z.number(), fingerprint: z.string(), available: z.boolean(), label: z.string(),
      })),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.actorId, args.sessionId);
      const r = await geminiConnected(ctx);
      return { connected: r.connected, error: r.error, keyId: r.keyId,
        fingerprint: r.keys[0]?.fingerprint ?? "", keys: r.keys };
    },
  }),

  /* 4a4. Gemini connection test (Admin → API Keys → Test). */
  testGemini: defineAction({
    description: "Tests the connected Gemini key with one tiny live call (admin).",
    privileged: [
      privilegedContracts.geminiStatus,
      privilegedContracts.geminiPing,
    ],
    request: z.object({
      actorId: actorIn,
      sessionId: sessionIn,
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const actor = await requireAdmin(ctx, args.actorId, args.sessionId);
      await enforceRateLimit(ctx, RATE_LIMITS.geminiKey, String(actor.id));
      geminiConnectedCache = null; // Test always re-proves live.
      const { connected, error, keyId } = await geminiConnected(ctx);
      return connected
        ? { ok: true, error: "" }
        : {
          ok: false,
          error: error || (keyId === null
            ? "No Gemini key connected — paste it here to connect."
            : "Gemini key not reachable."),
        };
    },
  }),

  /* 4a5. Connect/replace the Gemini key: live-tested first, saved
         only if Google accepts it. Replacing revokes the old
         connected row so exactly one key is live. */
  saveGeminiKey: defineAction({
    description: "Connects or replaces the Gemini API key extraction runs on (admin): live-tests the pasted key, stores it server-side, returns only its masked fingerprint.",
    privileged: [privilegedContracts.geminiPing],
    request: z.object({
      actorId: actorIn,
      sessionId: sessionIn,
      secret: z.string().trim().min(20).max(200),
    }),
    response: z.object({ fingerprint: z.string() }),
    async handler(ctx, args) {
      const actor = await requireAdmin(ctx, args.actorId, args.sessionId);
      await enforceRateLimit(ctx, RATE_LIMITS.geminiKey, String(actor.id));
      if (/\s/.test(args.secret)) {
        throw new Error("That key has spaces in it — paste the full key only.");
      }
      const ping = await pingGeminiKey(ctx, args.secret);
      if (!ping.ok) {
        throw new Error(ping.error);
      }
      const db = ctx.db<typeof schema>();
      const fingerprint = geminiFingerprint(args.secret);
      const existing = await storedGeminiKeys(ctx);
      const [row] = await db.insert(schema.apiKeys).values({
        label: `Key ${existing.length + 1}`, provider: "gemini",
        prefix: fingerprint, fingerprint, secret: args.secret,
      }).returning({ id: schema.apiKeys.id });
      if (!row) throw new Error("Could not save the Gemini key");
      geminiConnectedCache = null;
      await writeLog(ctx, actor.name, "api_key.created",
        "Added a Gemini key",
        "api_key", row.id,
        diffFields(
          null,
          { fingerprint },
          { fingerprint: "fingerprint" }));
      ctx.invalidateQueries();
      return { fingerprint };
    },
  }),

  /* 4a6. Disconnect the Gemini key (secret wiped, row revoked). */
  removeGeminiKey: defineAction({
    description: "Disconnects the Gemini API key extraction runs on (admin): wipes the stored secret.",
    request: z.object({
      actorId: actorIn,
      sessionId: sessionIn,
      id: z.number().nullable().default(null),
    }),
    response: okOut,
    async handler(ctx, args) {
      const actor = await requireAdmin(ctx, args.actorId, args.sessionId);
      const all = await storedGeminiKeys(ctx);
      const stored = args.id === null ? all[0] : all.find((k) => k.id === args.id);
      if (args.id !== null && !stored) {
        throw new Error("That key no longer exists.");
      }
      if (stored) {
        const db = ctx.db<typeof schema>();
        await db.update(schema.apiKeys).set({ revoked: 1, secret: "" })
          .where(eq(schema.apiKeys.id, stored.id));
        await writeLog(ctx, actor.name, "api_key.revoked",
          "Disconnected the Gemini key", "api_key", stored.id,
          diffFields({ fingerprint: stored.fingerprint }, null,
            { fingerprint: "fingerprint" }));
      }
      geminiConnectedCache = null;
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  /* 4b. Statement import — exact matches discarded, near matches saved
         flagged for review, the rest saved flagged until split. The
         statement file itself is never stored. */
  importStatement: defineAction({
    description: "Imports parsed statement lines into the Ledger: lines already present are discarded, possible matches within 3 days are saved flagged for review, and the rest are saved flagged for categorising and splitting.",
    request: z.object({
      actorId: actorIn,
      sessionId: sessionIn,
      lines: z.array(statementLineSchema).min(1).max(500),
      paidById: z.number().nullable(),
      paymentMethodId: z.number().nullable(),
    }),
    response: z.object({
      saved: z.number(), discarded: z.number(), flagged: z.number(),
      // Every line in ONE list, in statement order, each marked
      // added or discarded — the result card shows the whole
      // import as one thing, not two separate lists.
      // amountCents keeps the statement's sign (negative = out).
      lines: z.array(z.object({
        date: z.string(), merchant: z.string(), amountCents: z.number(),
        status: z.enum(["added", "discarded"]), detail: z.string(),
      })),
    }),
    async handler(ctx, args) {
      const actor = await requireActor(ctx, args.actorId, args.sessionId);
      const db = ctx.db<typeof schema>();
      // Validate the whole batch before saving any of it: payer and
      // method must exist, dates must be real, amounts bounded.
      if (args.paidById !== null) {
        const [payer] = await db.select({ id: schema.users.id, role: schema.users.role })
          .from(schema.users).where(eq(schema.users.id, args.paidById));
        if (!payer) throw new Error("That payer no longer exists — pick someone else.");
        if (payer.role === "developer") {
          throw new Error("The developer account can't be part of a transaction — pick someone else as payer.");
        }
      }
      if (args.paymentMethodId !== null) {
        const [method] = await db.select({ id: schema.paymentMethods.id })
          .from(schema.paymentMethods)
          .where(eq(schema.paymentMethods.id, args.paymentMethodId));
        if (!method) throw new Error("That payment method no longer exists — pick another.");
      }
      for (const line of args.lines) {
        const parsed = /^\d{4}-\d{2}-\d{2}$/.test(line.date)
          ? new Date(`${line.date}T00:00:00Z`) : null;
        if (!parsed || Number.isNaN(parsed.getTime())
          || parsed.toISOString().slice(0, 10) !== line.date) {
          throw new Error("A statement line has an unreadable date — check the lines and try again.");
        }
        if (line.amountCents === 0
          || Math.abs(line.amountCents) > 100_000_000) {
          throw new Error("A statement line has an amount that can't be right — check the lines and try again.");
        }
      }
      // Duplicate matching only against transactions the importer
      // can see — another person's identical line must neither
      // discard this import nor leak into its result notes.
      const allExisting = await db.select().from(schema.transactions);
      const existingParticipation = await participationByTxn(ctx, allExisting);
      const existing = allExisting.filter((t) => {
        const mine = existingParticipation.get(t.id);
        return mine !== undefined && canSeeTransaction(actor, mine);
      });
      const norm = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
      const merchantSimilar = (a: string, b: string) => {
        const na = norm(a);
        const nb = norm(b);
        return na.length > 0 && nb.length > 0
          && (na.includes(nb.slice(0, 8)) || nb.includes(na.slice(0, 8)));
      };
      const dayGap = (a: string, b: string) => {
        const ta = Date.parse(`${a}T00:00:00Z`);
        const tb = Date.parse(`${b}T00:00:00Z`);
        return Number.isNaN(ta) || Number.isNaN(tb)
          ? Number.POSITIVE_INFINITY
          : Math.abs(ta - tb) / 86_400_000;
      };
      let saved = 0;
      let discarded = 0;
      let flagged = 0;
      const resultLines: Array<{
        date: string; merchant: string; amountCents: number;
        status: "added" | "discarded"; detail: string;
      }> = [];
      const seenInBatch = new Set<string>();
      for (const line of args.lines) {
        const amount = Math.abs(line.amountCents);
        const batchKey = `${line.date}|${amount}|${norm(line.merchant)}`;
        if (seenInBatch.has(batchKey)) {
          discarded += 1;
          resultLines.push({
            date: line.date, merchant: line.merchant,
            amountCents: line.amountCents, status: "discarded",
            detail: "Duplicate in this statement",
          });
          continue;
        }
        seenInBatch.add(batchKey);
        const sameAmount = existing.filter((t) =>
          t.amountCents === amount && merchantSimilar(t.merchant, line.merchant));
        const exact = sameAmount.find((t) => t.date === line.date);
        if (exact) {
          discarded += 1;
          resultLines.push({
            date: line.date, merchant: line.merchant,
            amountCents: line.amountCents, status: "discarded",
            detail: `Already in Ledger (${exact.merchant} · ${exact.date})`,
          });
          continue;
        }
        const near = sameAmount.find((t) => dayGap(t.date, line.date) <= 3);
        await saveTransactionRow(ctx, {
          actorId: args.actorId, sessionId: null,
          id: null, type: line.amountCents < 0 ? "expense" : "income",
          date: line.date, merchant: line.merchant, amountCents: amount,
          taxCents: 0, tipCents: 0,
          paidById: args.paidById, paymentMethodId: args.paymentMethodId,
          source: "statement",
          note: near ? `Possible match already in Ledger: ${near.merchant} · ${near.date}` : "",
          needsReview: near !== undefined, duplicateOk: false,
          categoryIds: [], attachmentsAdd: [], removeAttachmentIds: [], splits: [], items: [],
        });
        saved += 1;
        if (near) flagged += 1;
        resultLines.push({
          date: line.date, merchant: line.merchant,
          amountCents: line.amountCents, status: "added",
          detail: near
            ? `Possible match already in Ledger: ${near.merchant} · ${near.date}`
            : "",
        });
      }
      await writeLog(ctx, actor.name, "statement.imported",
        `Matched statement lines: ${saved} saved (${flagged} flagged for review) · ${discarded} already in ledger`,
        "statement", null,
        diffFields(null,
          { saved, flagged, discarded },
          { saved: "saved to ledger", flagged: "flagged for review", discarded: "already there, discarded" }));
      ctx.invalidateQueries();
      return { saved, discarded, flagged, lines: resultLines };
    },
  }),

  /* 5. Config — categories + payment methods */
  saveCategory: defineAction({
    description: "Creates or updates a category.",
    request: z.object({
      actorId: actorIn,
      sessionId: sessionIn,
      id: z.number().nullable(), name: z.string().trim().min(1).max(40),
      icon: z.string().max(30), color: colorIn,
      aliases: z.string().max(200).default(""),
      active: z.boolean().default(true),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const actor = await requireActor(ctx, args.actorId, args.sessionId);
      const db = ctx.db<typeof schema>();
      const all = await db.select().from(schema.categories);
      const nameClash = all.find((c) =>
        c.id !== args.id && c.name.trim().toLowerCase() === args.name.trim().toLowerCase());
      if (nameClash) {
        throw new Error(`A category named “${nameClash.name}” already exists — category names must be unique.`);
      }
      const clash = all.find((c) => c.icon === args.icon && c.id !== args.id);
      if (clash) {
        throw new Error(`That icon is already used by ${clash.name} — pick a different one so categories stay recognisable.`);
      }
      const before = args.id === null ? null : all.find((c) => c.id === args.id) ?? null;
      if (args.id !== null && !before) {
        throw new Error("That category no longer exists.");
      }
      const values = {
        name: args.name, icon: args.icon, color: args.color,
        aliases: args.aliases, active: args.active ? 1 : 0,
      };
      let id = args.id;
      if (id === null) {
        const [row] = await db.insert(schema.categories)
          .values(values).returning({ id: schema.categories.id });
        if (!row) throw new Error("Could not save category");
        id = row.id;
      } else {
        await db.update(schema.categories).set(values).where(eq(schema.categories.id, id));
      }
      const verb = args.id === null ? "category.created"
        : before && before.active === 1 && !args.active ? "category.deactivated"
        : before && before.active === 0 && args.active ? "category.restored"
        : "category.updated";
      await writeLog(ctx, actor.name, verb,
        verb === "category.created" ? `Created category ${args.name}`
          : verb === "category.deactivated" ? `Deactivated category ${args.name}`
          : verb === "category.restored" ? `Reactivated category ${args.name}`
          : `Updated category ${args.name}`,
        "category", id,
        diffFields(
          before ? { name: before.name, icon: before.icon, color: before.color, aliases: before.aliases, active: before.active === 1 } : null,
          { name: args.name, icon: args.icon, color: args.color, aliases: args.aliases, active: args.active },
          { name: "name", icon: "icon", color: "color", aliases: "aliases", active: "active" },
        ));
      ctx.invalidateQueries();
      return { id };
    },
  }),

  deleteCategory: defineAction({
    description: "Deletes a category; transactions keep existing without it.",
    request: idIn,
    response: okOut,
    async handler(ctx, args) {
      const actor = await requireActor(ctx, args.actorId, args.sessionId);
      const db = ctx.db<typeof schema>();
      const [gone] = await db.select().from(schema.categories)
        .where(eq(schema.categories.id, args.id));
      if (!gone) throw new Error("That category no longer exists.");
      await db.delete(schema.transactionCategories)
        .where(eq(schema.transactionCategories.categoryId, args.id));
      await db.delete(schema.categories).where(eq(schema.categories.id, args.id));
      await writeLog(ctx, actor.name, "category.deleted",
        `Deleted category ${gone?.name ?? `#${args.id}`}`, "category", args.id,
        diffFields(
          gone ? { name: gone.name, icon: gone.icon, color: gone.color, aliases: gone.aliases, active: gone.active === 1 } : null,
          null,
          { name: "name", icon: "icon", color: "color", aliases: "aliases", active: "active" },
        ));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  savePaymentMethod: defineAction({
    description: "Creates or updates a payment method.",
    request: z.object({
      actorId: actorIn,
      sessionId: sessionIn,
      id: z.number().nullable(), ownerId: z.number().nullable(),
      label: z.string().trim().min(1).max(60),
      last4: last4In, color: colorIn,
      styleIcon: z.string().max(30).default(""),
      aliases: z.string().max(200).default(""),
      reconcilable: z.boolean().default(true),
      active: z.boolean().default(true),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const actor = await requireActor(ctx, args.actorId, args.sessionId);
      const db = ctx.db<typeof schema>();
      const allMethods = await db.select().from(schema.paymentMethods);
      const existing = args.id === null ? undefined
        : allMethods.find((m) => m.id === args.id);
      if (args.id !== null && !existing) {
        throw new Error("That card no longer exists.");
      }
      if (!canManagePaymentMethod(actor, existing ? existing.ownerId : args.ownerId)
        || !canSetPaymentMethodOwner(
          actor, existing ? existing.ownerId : undefined, args.ownerId)) {
        throw new Error("You can only manage your own cards.");
      }
      if (args.ownerId !== null) {
        const [owner] = await db.select({ id: schema.users.id, role: schema.users.role })
          .from(schema.users).where(eq(schema.users.id, args.ownerId));
        if (!owner) throw new Error("That card owner no longer exists — pick someone else.");
        if (owner.role === "developer") {
          throw new Error("The developer account can't own a card — pick someone else.");
        }
      }
      const labelClash = allMethods.find((m) =>
        m.id !== args.id && m.active === 1 && args.active
        && m.label.trim().toLowerCase() === args.label.trim().toLowerCase());
      if (labelClash) {
        throw new Error(`“${labelClash.label}” already exists — bank/card names must be unique.`);
      }
      const before = args.id === null ? null
        : allMethods.find((m) => m.id === args.id) ?? null;
      const values = {
        ownerId: args.ownerId, label: args.label,
        last4: args.last4, color: args.color, styleIcon: args.styleIcon,
        aliases: args.aliases,
        reconcilable: args.reconcilable ? 1 : 0, active: args.active ? 1 : 0,
      };
      let id = args.id;
      if (id === null) {
        const [row] = await db.insert(schema.paymentMethods).values(values).returning({ id: schema.paymentMethods.id });
        if (!row) throw new Error("Could not save payment method");
        id = row.id;
      } else {
        await db.update(schema.paymentMethods).set(values).where(eq(schema.paymentMethods.id, id));
      }
      const restored = before !== null && before.active === 0 && args.active;
      await writeLog(ctx, actor.name,
        args.id === null ? "payment_method.added" : restored ? "payment_method.restored" : "payment_method.edited",
        args.id === null ? `Added ${args.label}` : restored ? `Restored ${args.label}` : `Edited ${args.label}`,
        "payment_method", id,
        diffFields(
          before ? { label: before.label, last4: before.last4, color: before.color, style: before.styleIcon, reconcilable: before.reconcilable === 1, active: before.active === 1 } : null,
          { label: args.label, last4: args.last4, color: args.color, style: args.styleIcon, reconcilable: args.reconcilable, active: args.active },
          { label: "name", last4: "last 4", color: "color", style: "style", reconcilable: "reconcilable", active: "active" },
        ));
      ctx.invalidateQueries();
      return { id };
    },
  }),

  deletePaymentMethod: defineAction({
    description: "Deletes a payment method; transactions keep existing without it.",
    request: idIn,
    response: okOut,
    async handler(ctx, args) {
      const actor = await requireActor(ctx, args.actorId, args.sessionId);
      const db = ctx.db<typeof schema>();
      const [gone] = await db.select().from(schema.paymentMethods)
        .where(eq(schema.paymentMethods.id, args.id));
      if (!gone) throw new Error("That card no longer exists.");
      if (!canDeletePaymentMethod(actor, gone.ownerId)) {
        throw new Error("You can only delete your own cards.");
      }
      await db.batch([
        db.update(schema.transactions).set({ paymentMethodId: null })
          .where(eq(schema.transactions.paymentMethodId, args.id)),
        db.delete(schema.paymentMethods).where(eq(schema.paymentMethods.id, args.id)),
      ]);
      await writeLog(ctx, actor.name, "payment_method.deleted",
        `Deleted ${gone?.label ?? `#${args.id}`}`, "payment_method", args.id,
        diffFields(
          gone ? { label: gone.label, last4: gone.last4, color: gone.color, style: gone.styleIcon, reconcilable: gone.reconcilable === 1, active: gone.active === 1 } : null,
          null,
          { label: "name", last4: "last 4", color: "color", style: "style", reconcilable: "reconcilable", active: "active" },
        ));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deactivatePaymentMethod: defineAction({
    description: "Deactivates a payment method so it leaves the wallet stack and pickers, keeping its history.",
    request: idIn,
    response: okOut,
    async handler(ctx, args) {
      const actor = await requireActor(ctx, args.actorId, args.sessionId);
      const db = ctx.db<typeof schema>();
      const [method] = await db.select().from(schema.paymentMethods)
        .where(eq(schema.paymentMethods.id, args.id));
      if (!method) throw new Error("That card no longer exists.");
      if (!canManagePaymentMethod(actor, method.ownerId)) {
        throw new Error("You can only manage your own cards.");
      }
      await db.update(schema.paymentMethods).set({ active: 0 })
        .where(eq(schema.paymentMethods.id, args.id));
      await writeLog(ctx, actor.name, "payment_method.deactivated",
        `Archived ${method.label}`, "payment_method", args.id,
        [{ field: "active", old: String(method.active === 1), new: "false" }]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  replacePaymentMethod: defineAction({
    description: "Replaces a payment method with a new one for the same owner; the old card is deactivated and linked to its replacement.",
    request: z.object({
      actorId: actorIn, sessionId: sessionIn, id: z.number(),
      label: z.string().trim().min(1).max(60), last4: last4In,
      color: colorIn, styleIcon: z.string().max(30).default(""),
      aliases: z.string().max(200).default(""),
      reconcilable: z.boolean().default(true),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const actor = await requireActor(ctx, args.actorId, args.sessionId);
      const db = ctx.db<typeof schema>();
      const [old] = await db.select().from(schema.paymentMethods)
        .where(eq(schema.paymentMethods.id, args.id));
      if (!old) throw new Error("That card no longer exists.");
      if (!canManagePaymentMethod(actor, old.ownerId)) {
        throw new Error("You can only manage your own cards.");
      }
      const allMethods = await db.select().from(schema.paymentMethods);
      const labelClash = allMethods.find((m) =>
        m.id !== args.id && m.active === 1
        && m.label.trim().toLowerCase() === args.label.trim().toLowerCase());
      if (labelClash) {
        throw new Error(`“${labelClash.label}” already exists — bank/card names must be unique.`);
      }
      const [row] = await db.insert(schema.paymentMethods).values({
        ownerId: old.ownerId, label: args.label, last4: args.last4,
        color: args.color, styleIcon: args.styleIcon || old.styleIcon,
        aliases: args.aliases,
        reconcilable: args.reconcilable ? 1 : 0, active: 1,
      }).returning({ id: schema.paymentMethods.id });
      if (!row) throw new Error("Could not replace card");
      await db.update(schema.paymentMethods)
        .set({ active: 0, replacedById: row.id })
        .where(eq(schema.paymentMethods.id, args.id));
      await writeLog(ctx, actor.name, "payment_method.replaced",
        `Replaced ${old.label}${old.last4 ? ` •••• ${old.last4}` : ""} → ${args.label}${args.last4 ? ` •••• ${args.last4}` : ""}`,
        "payment_method", args.id,
        [
          { field: "active", old: "true", new: "false" },
          { field: "replaced by", old: "—", new: `${args.label}${args.last4 ? ` •••• ${args.last4}` : ""}` },
        ]);
      await writeLog(ctx, actor.name, "payment_method.added",
        `Added ${args.label} (replaces ${old.label})`, "payment_method", row.id,
        diffFields(null,
          { label: args.label, last4: args.last4, color: args.color, style: args.styleIcon || old.styleIcon, reconcilable: args.reconcilable, active: true },
          { label: "name", last4: "last 4", color: "color", style: "style", reconcilable: "reconcilable", active: "active" }));
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  saveLedgerDefault: defineAction({
    description: "Saves (or clears, with an empty value) the signed-in person's default Ledger filters, sorting and grouping.",
    request: z.object({ actorId: actorIn, sessionId: sessionIn, value: z.string().max(4000) }),
    response: okOut,
    async handler(ctx, args) {
      const actor = await requireActor(ctx, args.actorId, args.sessionId);
      const db = ctx.db<typeof schema>();
      const [existing] = await db.select().from(schema.userPreferences)
        .where(eq(schema.userPreferences.userId, actor.id));
      if (existing) {
        await db.update(schema.userPreferences).set({ ledgerDefault: args.value })
          .where(eq(schema.userPreferences.userId, actor.id));
      } else {
        await db.insert(schema.userPreferences)
          .values({ userId: actor.id, ledgerDefault: args.value });
      }
      if ((existing?.ledgerDefault ?? "") !== args.value) {
        await writeLog(ctx, actor.name, "user.updated",
          args.value ? "Saved default Ledger view" : "Cleared default Ledger view",
        "user", actor.id,
        [{
          field: "default Ledger view",
          old: existing?.ledgerDefault ? "custom view" : "—",
            new: args.value ? "custom view" : "—",
          }]);
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  saveRowIconMode: defineAction({
    description: "Saves the signed-in person's default home row icon: attachment image or category icon.",
    request: z.object({
      actorId: actorIn, sessionId: sessionIn,
      mode: z.enum(["attachment", "category"]),
    }),
    response: okOut,
    async handler(ctx, args) {
      const actor = await requireActor(ctx, args.actorId, args.sessionId);
      const db = ctx.db<typeof schema>();
      const [existing] = await db.select().from(schema.userPreferences)
        .where(eq(schema.userPreferences.userId, actor.id));
      if (existing) {
        await db.update(schema.userPreferences).set({ rowIcon: args.mode })
          .where(eq(schema.userPreferences.userId, actor.id));
      } else {
        await db.insert(schema.userPreferences)
          .values({ userId: actor.id, rowIcon: args.mode });
      }
      if ((existing?.rowIcon ?? "attachment") !== args.mode) {
        await writeLog(ctx, actor.name, "user.updated",
          `Default row icon: ${args.mode === "attachment" ? "attachment image" : "category icon"}`,
          "user", actor.id,
          diffFields(
            { rowIcon: existing?.rowIcon ?? "attachment" },
            { rowIcon: args.mode },
            { rowIcon: "default row icon" },
          ));
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  setDefaultAttachment: defineAction({
    description: "Makes one attachment the transaction's default image (shown as its icon and preview); exactly one per transaction.",
    request: z.object({
      actorId: actorIn, sessionId: sessionIn,
      transactionId: z.number(), attachmentId: z.number(),
    }),
    response: okOut,
    async handler(ctx, args) {
      const actor = await requireActor(ctx, args.actorId, args.sessionId);
      const db = ctx.db<typeof schema>();
      const [txnRow] = await db.select().from(schema.transactions)
        .where(eq(schema.transactions.id, args.transactionId));
      if (!txnRow) throw new Error("That attachment no longer exists.");
      await requireCanTouchTransaction(ctx, actor, txnRow);
      const rows = await db.select().from(schema.attachments)
        .where(eq(schema.attachments.transactionId, args.transactionId));
      const target = rows.find((a) => a.id === args.attachmentId);
      if (!target) throw new Error("That attachment no longer exists.");
      await db.batch([
        db.update(schema.attachments).set({ isDefault: 0 })
          .where(eq(schema.attachments.transactionId, args.transactionId)),
        db.update(schema.attachments).set({ isDefault: 1 })
          .where(eq(schema.attachments.id, args.attachmentId)),
      ]);
      const previousDefault = rows.find((a) => a.isDefault === 1);
      if (previousDefault?.id !== target.id) {
        const [txn] = await db.select().from(schema.transactions)
          .where(eq(schema.transactions.id, args.transactionId));
        await writeLog(ctx, actor.name, "transaction.updated",
          `Set default image on ${txn?.merchant || "transaction"}`,
          "transaction", args.transactionId,
          [{
            field: "default image",
            old: previousDefault?.name ?? "—",
            new: target.name,
          }]);
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  /* 6. Admin — people + API keys (admin role only, enforced in auth.ts) */
  saveUser: defineAction({
    description: "Creates or updates a user (admin): display name, username, access (split-only / account user / account admin / account developer), email, colour and active status.",
    privileged: [privilegedContracts.sanitizeImage],
    request: z.object({
      actorId: actorIn,
      sessionId: sessionIn,
      id: z.number().nullable(), name: z.string().trim().min(1).max(40),
      username: z.string().trim().max(30).default(""),
      email: z.string().trim().max(120), role: z.enum(["admin", "member", "developer"]),
      color: colorIn, aliases: z.string().max(200).default(""),
      hasAccount: z.boolean().default(true),
      active: z.boolean(),
      avatar: uploadIn(base64Cap(UPLOAD_LIMITS.avatar)).nullable().default(null),
      removeAvatar: z.boolean().default(false),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const actor = await requireAdmin(ctx, args.actorId, args.sessionId);
      const db = ctx.db<typeof schema>();
      const all = await db.select().from(schema.users);
      const before = args.id === null ? null : all.find((u) => u.id === args.id) ?? null;
      if (args.id !== null && !before) {
        throw new Error("That person no longer exists.");
      }
      const username = (args.username || args.name.replace(/\s+/g, ""))
        .replace(/^@/, "").toLowerCase();
      if (!/^[a-z0-9._-]+$/.test(username)) {
        throw new Error("Username can only use letters, numbers, dots, dashes and underscores.");
      }
      if (all.some((u) => u.id !== args.id && u.username.toLowerCase() === username)) {
        throw new Error(`@${username} is already taken — pick another username.`);
      }
      // Deactivating someone never demands an email first.
      if (args.hasAccount && args.active && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(args.email)) {
        throw new Error("An account needs a valid email — add one, or make them split-only.");
      }
      if (before && actor.id === before.id && !args.active) {
        throw new Error("You can't deactivate yourself — another admin has to do that.");
      }
      // The last active admin can never lose admin/account/active,
      // or nobody could administer the app.
      const activeAdmins = all.filter(
        (u) => u.role === "admin" && u.hasAccount === 1 && u.active === 1,
      );
      if (before && activeAdmins.length === 1 && activeAdmins[0]?.id === before.id
        && (!args.hasAccount || args.role !== "admin" || !args.active)) {
        throw new Error(`${before.name} is the last active admin — make someone else an admin first.`);
      }
      // A developer is never part of any transaction, so an existing
      // participant cannot be converted — it is a separate account.
      if (before && args.hasAccount && args.role === "developer"
        && before.role !== "developer"
        && await userInTransactions(ctx, before.id)) {
        throw new Error(`${before.name} is already in transactions — the developer account has to be a separate person.`);
      }
      // Avatar gate before any write: real image, size-limited,
      // re-saved fresh — a rejected photo must not half-save.
      const cleanedAvatar = args.avatar
        ? await cleanUpload(args.avatar, {
          maxBytes: UPLOAD_LIMITS.avatar, allowPdf: false, label: "Profile image",
        }, hostReEncoder(ctx))
        : null;
      const access = accessLabel(args.role, args.hasAccount);
      // Deactivating, removing the account, or changing the email
      // (by another admin) cuts every live sign-in: sessions and
      // device credentials revoked, Clerk unlinked, backup code
      // rotated — the old identity can't walk back in.
      const cutAccess = before !== null && actor.id !== before.id
        && (!args.active || !args.hasAccount
          || (args.hasAccount && args.email !== before.email));
      const values = {
        name: args.name, username,
        email: args.hasAccount ? args.email : "",
        role: args.hasAccount ? args.role : ("member" as const),
        color: args.color, aliases: args.aliases,
        hasAccount: args.hasAccount ? 1 : 0, active: args.active ? 1 : 0,
        // Account holders always have a backup code ready.
        oneTimeCode: args.hasAccount
          ? (cutAccess ? newOneTimeCode()
            : before?.oneTimeCode || newOneTimeCode()) : "",
        ...(cutAccess ? { clerkUserId: "" } : {}),
      };
      let id = args.id;
      if (id === null) {
        const [row] = await db.insert(schema.users).values({ ...values, sortOrder: Math.max(0, ...all.map((u) => u.sortOrder)) + 1 }).returning({ id: schema.users.id });
        if (!row) throw new Error("Could not save user");
        id = row.id;
      } else {
        await db.update(schema.users).set(values).where(eq(schema.users.id, id));
      }
      if (cutAccess && before) {
        await db.update(schema.sessions).set({ revoked: 1 })
          .where(eq(schema.sessions.userId, before.id));
        await db.delete(schema.deviceCredentials)
          .where(eq(schema.deviceCredentials.userId, before.id));
      }
      if (args.avatar || args.removeAvatar) {
        if (before?.avatarBlobKey) {
          await ctx.blobs.delete(before.avatarBlobKey).catch(() => undefined);
        }
        let avatarBlobKey = "";
        if (cleanedAvatar) {
          avatarBlobKey = randomUploadKey("avatars", cleanedAvatar.extension);
          await ctx.blobs.put(avatarBlobKey, cleanedAvatar.bytes, {
            contentType: cleanedAvatar.mimeType,
          });
        }
        await db.update(schema.users).set({ avatarBlobKey })
          .where(eq(schema.users.id, id));
      }
      const verb = args.id === null ? "user.created"
        : before && before.active === 1 && !args.active ? "user.deactivated"
        : before && before.active === 0 && args.active ? "user.restored"
        : "user.updated";
      await writeLog(ctx, actor.name, verb,
        verb === "user.created" ? `Added ${args.name} (@${username}) · ${access}`
          : verb === "user.deactivated" ? `Deactivated ${args.name}`
          : verb === "user.restored" ? `Reactivated ${args.name}`
          : `Updated ${args.name} · ${access}`,
        "user", id,
        diffFields(
          before ? {
            name: before.name, username: `@${before.username}`,
            access: accessLabel(before.role, before.hasAccount === 1),
            email: before.email, active: before.active === 1,
          } : null,
          {
            name: args.name, username: `@${username}`, access,
            email: values.email, active: args.active,
          },
          { name: "display name", username: "username", access: "access", email: "email", active: "active" },
        ));
      ctx.invalidateQueries();
      return { id };
    },
  }),

  reorderUsers: defineAction({
    description: "Saves Admin People drag order (admin). Ids in display order.",
    request: z.object({
      actorId: actorIn, sessionId: sessionIn,
      ids: z.array(z.number()).min(1).max(500),
    }),
    response: okOut,
    async handler(ctx, args) {
      const actor = await requireAdmin(ctx, args.actorId, args.sessionId);
      const db = ctx.db<typeof schema>();
      const ids = [...new Set(args.ids)];
      const all = await db.select({ id: schema.users.id }).from(schema.users);
      if (ids.length !== all.length || ids.some((id) => !all.some((u) => u.id === id))) {
        throw new Error("People changed — refresh and try again.");
      }
      for (const [i, id] of ids.entries()) {
        await db.update(schema.users).set({ sortOrder: i + 1 })
          .where(eq(schema.users.id, id));
      }
      await writeLog(ctx, actor.name, "user.updated", "Reordered people", "user", null);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  bulkUpdateUsers: defineAction({
    description: "Batch access/active change for selected people (admin).",
    request: z.object({
      actorId: actorIn, sessionId: sessionIn,
      ids: z.array(z.number()).min(1).max(500),
      access: z.enum(["split", "user", "admin", "developer"]).nullable().default(null),
      active: z.boolean().nullable().default(null),
    }),
    response: okOut,
    async handler(ctx, args) {
      const actor = await requireAdmin(ctx, args.actorId, args.sessionId);
      const db = ctx.db<typeof schema>();
      const ids = [...new Set(args.ids)];
      const all = await db.select().from(schema.users);
      const targets = ids.map((id) => all.find((u) => u.id === id));
      if (targets.some((u) => !u)) throw new Error("People changed — refresh and try again.");
      const people = targets as typeof all;
      if (args.active === false && ids.includes(actor.id)) {
        throw new Error("You can't deactivate yourself — another admin has to do that.");
      }
      if (args.access && args.access !== "split") {
        const noEmail = people.find((u) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(u.email));
        if (noEmail) throw new Error(`${noEmail.name} needs a valid email for an account.`);
      }
      // A developer is never part of any transaction.
      if (args.access === "developer") {
        for (const u of people) {
          if (u.role !== "developer" && await userInTransactions(ctx, u.id)) {
            throw new Error(`${u.name} is already in transactions — the developer account has to be a separate person.`);
          }
        }
      }
      const accessRole = (access: string) =>
        access === "admin" ? "admin" as const
          : access === "developer" ? "developer" as const : "member" as const;
      // Last active admin must survive the batch.
      const after = all.map((u) => {
        if (!ids.includes(u.id)) return u;
        return {
          ...u,
          hasAccount: args.access ? (args.access === "split" ? 0 : 1) : u.hasAccount,
          role: args.access ? accessRole(args.access) : u.role,
          active: args.active === null ? u.active : args.active ? 1 : 0,
        };
      });
      if (!after.some((u) => u.role === "admin" && u.hasAccount === 1 && u.active === 1)) {
        throw new Error("Keep at least one active admin.");
      }
      for (const u of people) {
        const cutAccess = actor.id !== u.id
          && (args.active === false || args.access === "split");
        await db.update(schema.users).set({
          ...(args.access ? {
            hasAccount: args.access === "split" ? 0 : 1,
            role: accessRole(args.access),
            ...(args.access === "split" ? { email: "", oneTimeCode: "", clerkUserId: "" } : {}),
            ...(args.access !== "split" && !u.oneTimeCode ? { oneTimeCode: newOneTimeCode() } : {}),
          } : {}),
          ...(args.active === null ? {} : { active: args.active ? 1 : 0 }),
          ...(cutAccess ? { clerkUserId: "" } : {}),
        }).where(eq(schema.users.id, u.id));
        if (cutAccess) {
          await db.update(schema.sessions).set({ revoked: 1 })
            .where(eq(schema.sessions.userId, u.id));
          await db.delete(schema.deviceCredentials)
            .where(eq(schema.deviceCredentials.userId, u.id));
        }
      }
      const label = args.access
        ? accessLabel(accessRole(args.access), args.access !== "split")
        : args.active ? "Active" : "Inactive";
      await writeLog(ctx, actor.name, "user.updated",
        `${people.length} people · ${label}`, "user", null);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  regenerateOneTimeCode: defineAction({
    description: "Regenerates a user's one-time backup code immediately (admin); used=true records that the old code was used and resets it.",
    request: idIn.extend({ used: z.boolean().default(false) }),
    response: z.object({ code: z.string() }),
    async handler(ctx, args) {
      const actor = await requireAdmin(ctx, args.actorId, args.sessionId);
      await enforceRateLimit(
        ctx, RATE_LIMITS.codeKeyGeneration, String(actor.id));
      const db = ctx.db<typeof schema>();
      const [user] = await db.select().from(schema.users)
        .where(eq(schema.users.id, args.id));
      if (!user) throw new Error("That person no longer exists.");
      if (user.hasAccount !== 1) {
        throw new Error("Split-only people have no sign-in code — give them an account first.");
      }
      const code = newOneTimeCode();
      await db.update(schema.users).set({ oneTimeCode: code })
        .where(eq(schema.users.id, args.id));
      // The code itself never lands in the log.
      await writeLog(ctx, actor.name,
        args.used ? "user.code_used" : "user.code_regenerated",
        args.used
          ? `One-time code used and auto-reset for ${user.name}`
          : `One-time code regenerated for ${user.name}`,
        "user", args.id,
        [{ field: "one-time code", old: "previous code (hidden)", new: "new code (hidden)" }]);
      ctx.invalidateQueries();
      return { code };
    },
  }),

  createApiKey: defineAction({
    privileged: [privilegedContracts.geminiPing],
    description: "Adds an API key (admin). Splitt keys are generated here and returned once (only the prefix is stored); a pasted Gemini key is live-tested, stored server-side, and becomes the key extraction runs on — only its masked fingerprint is ever shown.",
    request: z.object({
      actorId: actorIn, sessionId: sessionIn, label: z.string().trim().min(1).max(60),
      provider: z.enum(["splitt", "gemini"]).default("splitt"),
      secret: z.string().trim().max(200).default(""),
    }),
    response: z.object({ id: z.number(), key: z.string() }),
    async handler(ctx, args) {
      const actor = await requireAdmin(ctx, args.actorId, args.sessionId);
      await enforceRateLimit(
        ctx, RATE_LIMITS.codeKeyGeneration, String(actor.id));
      if (args.provider === "gemini") {
        await enforceRateLimit(ctx, RATE_LIMITS.geminiKey, String(actor.id));
      }
      const db = ctx.db<typeof schema>();
      let key = "";
      let prefix = "";
      let fingerprint = "";
      if (args.provider === "gemini") {
        if (args.secret.length < 20 || /\s/.test(args.secret)) {
          throw new Error("Paste the full Gemini key first.");
        }
        const ping = await pingGeminiKey(ctx, args.secret);
        if (!ping.ok) {
          throw new Error(ping.error);
        }
        fingerprint = geminiFingerprint(args.secret);
        prefix = fingerprint;
      } else {
        const raw = randomHex(18);
        key = `sk-splitt-${raw}`;
        prefix = key.slice(0, 14);
        fingerprint = `${prefix}••••`;
      }
      const [row] = await db.insert(schema.apiKeys)
        .values({
          label: args.label, provider: args.provider, prefix, fingerprint,
          secret: args.provider === "gemini" ? args.secret : "",
        })
        .returning({ id: schema.apiKeys.id });
      if (args.provider === "gemini") geminiConnectedCache = null;
      if (!row) throw new Error("Could not create API key");
      await writeLog(ctx, actor.name, "api_key.created",
        `Added ${args.provider === "gemini" ? "Gemini" : "Splitt"} key ${args.label}`,
        "api_key", row.id,
        diffFields(null,
          { label: args.label, provider: args.provider, fingerprint },
          { label: "label", provider: "provider", fingerprint: "fingerprint" }));
      ctx.invalidateQueries();
      return { id: row.id, key };
    },
  }),

  updateApiKey: defineAction({
    description: "Renames an API key (admin). The key material itself never changes.",
    request: z.object({
      actorId: actorIn, sessionId: sessionIn, id: z.number(), label: z.string().trim().min(1).max(60),
    }),
    response: okOut,
    async handler(ctx, args) {
      const actor = await requireAdmin(ctx, args.actorId, args.sessionId);
      const db = ctx.db<typeof schema>();
      const [before] = await db.select().from(schema.apiKeys)
        .where(eq(schema.apiKeys.id, args.id));
      if (!before) throw new Error("That key no longer exists.");
      await db.update(schema.apiKeys).set({ label: args.label })
        .where(eq(schema.apiKeys.id, args.id));
      await writeLog(ctx, actor.name, "api_key.updated",
        `Renamed key ${before.label} → ${args.label}`, "api_key", args.id,
        diffFields({ label: before.label }, { label: args.label }, { label: "label" }));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  revokeApiKey: defineAction({
    description: "Revokes an API key.",
    request: idIn,
    response: okOut,
    async handler(ctx, args) {
      const actor = await requireAdmin(ctx, args.actorId, args.sessionId);
      const db = ctx.db<typeof schema>();
      const [before] = await db.select().from(schema.apiKeys)
        .where(eq(schema.apiKeys.id, args.id));
      if (!before) throw new Error("That key no longer exists.");
      await db.update(schema.apiKeys).set({ revoked: 1, secret: "" }).where(eq(schema.apiKeys.id, args.id));
      geminiConnectedCache = null;
      await writeLog(ctx, actor.name, "api_key.revoked",
        `Revoked key ${before?.label ?? `#${args.id}`}`, "api_key", args.id,
        [{ field: "active", old: String(before?.revoked !== 1), new: "false" }]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteApiKey: defineAction({
    description: "Deletes an API key record (admin).",
    request: idIn,
    response: okOut,
    async handler(ctx, args) {
      const actor = await requireAdmin(ctx, args.actorId, args.sessionId);
      const db = ctx.db<typeof schema>();
      const [before] = await db.select().from(schema.apiKeys)
        .where(eq(schema.apiKeys.id, args.id));
      if (!before) throw new Error("That key no longer exists.");
      await db.delete(schema.apiKeys).where(eq(schema.apiKeys.id, args.id));
      await writeLog(ctx, actor.name, "api_key.deleted",
        `Deleted key ${before?.label ?? `#${args.id}`}`, "api_key", args.id,
        diffFields(
          before ? { label: before.label, provider: before.provider, fingerprint: before.fingerprint } : null,
          null,
          { label: "label", provider: "provider", fingerprint: "fingerprint" },
        ));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),


  /* Bookkeeper personal tokens — each account holder creates their
     own for their own AI assistant (own usage). Raw token returned
     once; only its hash is stored. Nobody can create, see or revoke
     another person's token, admin included. */
  createPersonalToken: defineAction({
    description: "Creates a bookkeeper token for the signed-in account, shown once.",
    request: z.object({
      actorId: actorIn, sessionId: sessionIn,
      label: z.string().trim().min(1).max(60),
    }),
    response: z.object({ id: z.number(), token: z.string() }),
    async handler(ctx, args) {
      const actor = await requireActor(ctx, args.actorId, args.sessionId);
      await enforceRateLimit(ctx, RATE_LIMITS.codeKeyGeneration, String(actor.id));
      const db = ctx.db<typeof schema>();
      const token = `splitt_pat_${randomHex(24)}`;
      const [row] = await db.insert(schema.personalTokens).values({
        userId: actor.id, label: args.label,
        tokenHash: await hashSessionId(token),
        prefix: `splitt_pat_…${token.slice(-4)}`, scopes: "read write",
      }).returning({ id: schema.personalTokens.id });
      if (!row) throw new Error("Could not create token");
      await writeLog(ctx, actor.name, "bookkeeper_token.created",
        `Created bookkeeper token ${args.label}`, "bookkeeper_token", row.id);
      ctx.invalidateQueries();
      return { id: row.id, token };
    },
  }),

  revokePersonalToken: defineAction({
    description: "Revokes one of the signed-in account's own bookkeeper tokens.",
    request: idIn,
    response: okOut,
    async handler(ctx, args) {
      const actor = await requireActor(ctx, args.actorId, args.sessionId);
      const db = ctx.db<typeof schema>();
      const [before] = await db.select().from(schema.personalTokens)
        .where(eq(schema.personalTokens.id, args.id));
      if (!before || before.userId !== actor.id) {
        throw new Error("That token no longer exists.");
      }
      await db.update(schema.personalTokens).set({ revoked: 1 })
        .where(eq(schema.personalTokens.id, args.id));
      await writeLog(ctx, actor.name, "bookkeeper_token.revoked",
        `Revoked bookkeeper token ${before.label}`, "bookkeeper_token", args.id);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

} satisfies ActionsModule;
