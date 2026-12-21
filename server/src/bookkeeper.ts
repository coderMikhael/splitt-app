// AI-agent bookkeeper: each account holder's own assistant acts
// with their personal token, on their own AI usage. The token
// resolves to exactly one actor and every tool enforces the same
// visibility rule as the app — admin restricted too, developer
// sees all and is in no transaction. Writes go through the same
// canonical validation + save path as the form; an invalid fill
// returns a readable diff and saves nothing.
import { asc, desc, eq } from "drizzle-orm";
import { z } from "@hatch/space-sdk";
import type { Ctx } from "@hatch/space-sdk";
import * as schema from "./schema.js";
import { hashSessionId, type Actor } from "./auth.js";
import {
  canSeeTransaction, enforceRateLimit, RATE_LIMITS,
} from "./security.js";
import {
  canonicalIssues, canonicalTransactionInSchema, resolveSplits,
} from "./canonical.js";
import {
  groupBy, requireCanTouchTransaction, saveTransactionRow,
  uploadIn, validateTransaction, writeLog, type TransactionIn,
} from "./actions.js";
import { base64Cap, UPLOAD_LIMITS } from "./uploads.js";

export interface BookkeeperActor extends Actor { scopes: string[] }

/** Resolve a bearer token to its actor. Raw token never stored —
 *  lookup is by SHA-256 hash, revoked/inactive/split-only rejected. */
export async function resolveBookkeeperActor(
  ctx: Ctx, token: string,
): Promise<BookkeeperActor | null> {
  if (!token.startsWith("splitt_pat_") || token.length < 30) return null;
  const db = ctx.db<typeof schema>();
  const [row] = await db.select().from(schema.personalTokens)
    .where(eq(schema.personalTokens.tokenHash, await hashSessionId(token)));
  if (!row || row.revoked === 1) return null;
  const [user] = await db.select().from(schema.users)
    .where(eq(schema.users.id, row.userId));
  if (!user || user.active !== 1 || user.hasAccount !== 1) return null;
  await db.update(schema.personalTokens)
    .set({ lastUsedAt: new Date() })
    .where(eq(schema.personalTokens.id, row.id));
  return {
    id: user.id, name: user.name, role: user.role, active: true,
    scopes: row.scopes.split(" ").filter(Boolean),
  };
}

const attachmentIn = uploadIn(base64Cap(UPLOAD_LIMITS.attachment));

const writeIn = canonicalTransactionInSchema.extend({
  attachmentsAdd: z.array(attachmentIn).max(10).default([]),
  removeAttachmentIds: z.array(z.number()).max(20).default([]),
});

export const BOOKKEEPER_TOOLS = [
  {
    name: "catalog",
    description: "People, categories and payment methods you may use, with IDs. Developer is never listed as a person.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_transactions",
    description: "Transactions visible to this token's account, newest first, canonical record shape.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 200 },
        search: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "add_transaction",
    description: "Add one canonical transaction. Split amountCents null = equal share of remainder; stated amounts kept exact. Invalid = diff returned, nothing saved.",
    inputSchema: {
      type: "object",
      properties: { transaction: { type: "object" } },
      required: ["transaction"], additionalProperties: false,
    },
  },
  {
    name: "edit_transaction",
    description: "Replace one visible transaction (id required) with the canonical record given. Invalid = diff returned, nothing saved.",
    inputSchema: {
      type: "object",
      properties: { transaction: { type: "object" } },
      required: ["transaction"], additionalProperties: false,
    },
  },
  {
    name: "balances",
    description: "Who owes whom from visible, unflagged transactions. Non-developer: pairwise against you. Developer: net per person.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "upload_attachment",
    description: "Attach a receipt (base64) to a visible transaction through the same upload gate as the app.",
    inputSchema: {
      type: "object",
      properties: {
        transactionId: { type: "integer" },
        attachment: { type: "object" },
      },
      required: ["transactionId", "attachment"], additionalProperties: false,
    },
  },
] as const;

type Row<T> = T extends { $inferSelect: infer R } ? R : never;

type ToolResult = { text: string; isError?: boolean };
const ok = (value: unknown): ToolResult => ({ text: JSON.stringify(value) });
const diff = (issues: string[]): ToolResult => ({
  text: `Not saved — fix these first:\n${issues.map((i) => `- ${i}`).join("\n")}`,
  isError: true,
});

/** Visible transactions in canonical shape (attachments as metadata). */
async function visibleTransactions(ctx: Ctx, actor: Actor) {
  const db = ctx.db<typeof schema>();
  const [txns, splits, items, assignments, txnCats, attachments] =
    await Promise.all([
      db.select().from(schema.transactions)
        .orderBy(desc(schema.transactions.date), desc(schema.transactions.id)),
      db.select().from(schema.splits),
      db.select().from(schema.items).orderBy(asc(schema.items.id)),
      db.select().from(schema.itemAssignments),
      db.select().from(schema.transactionCategories)
        .orderBy(asc(schema.transactionCategories.position)),
      db.select().from(schema.attachments),
    ]) as [
      Row<typeof schema.transactions>[], Row<typeof schema.splits>[],
      Row<typeof schema.items>[], Row<typeof schema.itemAssignments>[],
      Row<typeof schema.transactionCategories>[],
      Row<typeof schema.attachments>[],
    ];
  const splitsByTxn = groupBy(splits, (s) => s.transactionId);
  const itemsByTxn = groupBy(items, (i) => i.transactionId);
  const assignmentsByItem = groupBy(assignments, (a) => a.itemId);
  const catsByTxn = groupBy(txnCats, (c) => c.transactionId);
  const attachmentsByTxn = groupBy(attachments, (a) => a.transactionId);
  return txns
    .filter((t) => canSeeTransaction(actor, {
      paidById: t.paidById, createdById: t.createdById,
      splitUserIds: (splitsByTxn.get(t.id) ?? []).map((s) => s.userId),
      assignedUserIds: (itemsByTxn.get(t.id) ?? [])
        .flatMap((i) => (assignmentsByItem.get(i.id) ?? []).map((a) => a.userId)),
    }))
    .map((t) => ({
      id: t.id, type: t.type, date: t.date, merchant: t.merchant,
      amountCents: t.amountCents, taxCents: t.taxCents, tipCents: t.tipCents,
      categoryIds: (catsByTxn.get(t.id) ?? []).map((c) => c.categoryId),
      paidById: t.paidById, paymentMethodId: t.paymentMethodId,
      source: t.source, note: t.note, needsReview: t.needsReview === 1,
      duplicateOk: t.duplicateOk === 1,
      splits: (splitsByTxn.get(t.id) ?? [])
        .map((s) => ({ userId: s.userId, amountCents: s.amountCents })),
      items: (itemsByTxn.get(t.id) ?? []).map((i) => ({
        name: i.name, amountCents: i.quantity * i.unitCents,
        assignments: (assignmentsByItem.get(i.id) ?? [])
          .map((a) => ({ userId: a.userId, amountCents: a.amountCents })),
      })),
      attachments: (attachmentsByTxn.get(t.id) ?? []).map((a) => ({
        id: a.id, name: a.name, mimeType: a.mimeType,
      })),
      createdById: t.createdById,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
    }));
}

/** Pure pre-save check: schema + canonical invariants as a diff.
 *  Empty = safe to save. Exported for tests. */
export function bookkeeperWriteIssues(raw: unknown): string[] {
  const parsed = writeIn.safeParse(raw);
  if (!parsed.success) {
    return parsed.error.issues.map(
      (i) => `${i.path.join(".") || "transaction"}: ${i.message}`);
  }
  return canonicalIssues({
    ...parsed.data,
    splits: resolveSplits(parsed.data.splits, parsed.data.amountCents),
  });
}

async function writeTransaction(
  ctx: Ctx, actor: BookkeeperActor, raw: unknown, editing: boolean,
): Promise<ToolResult> {
  const parsed = writeIn.safeParse(raw);
  if (!parsed.success) {
    return diff(parsed.error.issues.map(
      (i) => `${i.path.join(".") || "transaction"}: ${i.message}`));
  }
  const input: TransactionIn = {
    ...parsed.data, actorId: actor.id, sessionId: null,
    source: "ai",
  };
  if (editing && input.id === null) return diff(["id is required to edit."]);
  if (!editing) input.id = null;
  const issues = bookkeeperWriteIssues(raw);
  // Mandatory-field gaps may save as flagged rows in the app, but a
  // bookkeeper fill must be complete — diff, never a silent row.
  if (issues.length > 0) return diff(issues);
  const db = ctx.db<typeof schema>();
  if (input.id !== null) {
    const [before] = await db.select().from(schema.transactions)
      .where(eq(schema.transactions.id, input.id));
    if (!before) return diff(["That transaction no longer exists."]);
    await requireCanTouchTransaction(ctx, actor, before);
  }
  await validateTransaction(ctx, input);
  const id = await saveTransactionRow(ctx, input);
  await writeLog(ctx, actor.name,
    editing ? "transaction.updated" : "transaction.created",
    `${editing ? "Edited" : "Added"} ${input.merchant || "transaction"} (bookkeeper)`,
    "transaction", id);
  return ok({ id, saved: true });
}

export async function callBookkeeperTool(
  ctx: Ctx, actor: BookkeeperActor, name: string, args: Record<string, unknown>,
): Promise<ToolResult> {
  const write = ["add_transaction", "edit_transaction", "upload_attachment"]
    .includes(name);
  if (write && !actor.scopes.includes("write")) {
    return { text: "This token is read-only.", isError: true };
  }
  if (!write && !actor.scopes.includes("read")) {
    return { text: "This token cannot read.", isError: true };
  }
  await enforceRateLimit(ctx, RATE_LIMITS.bookkeeper, String(actor.id));
  if (write) {
    await enforceRateLimit(ctx, RATE_LIMITS.bookkeeperWrite, String(actor.id));
  }
  const db = ctx.db<typeof schema>();
  switch (name) {
    case "catalog": {
      const [users, categories, methods, visible] = await Promise.all([
        db.select().from(schema.users)
          .orderBy(asc(schema.users.sortOrder), asc(schema.users.id)),
        db.select().from(schema.categories).orderBy(asc(schema.categories.id)),
        db.select().from(schema.paymentMethods)
          .orderBy(asc(schema.paymentMethods.id)),
        visibleTransactions(ctx, actor),
      ]);
      const visibleMethodIds = new Set(
        visible.map((t) => t.paymentMethodId).filter((id) => id !== null));
      return ok({
        me: { id: actor.id, name: actor.name, role: actor.role },
        people: users
          .filter((u) => u.role !== "developer")
          .map((u) => ({ id: u.id, name: u.name, aliases: u.aliases, active: u.active === 1 })),
        categories: categories.filter((c) => c.active === 1)
          .map((c) => ({ id: c.id, name: c.name, aliases: c.aliases })),
        paymentMethods: methods
          .filter((m) => actor.role === "developer" || actor.role === "admin"
            || m.ownerId === null || m.ownerId === actor.id
            || visibleMethodIds.has(m.id))
          .map((m) => ({
            id: m.id, label: m.label, last4: m.last4,
            ownerId: m.ownerId, aliases: m.aliases, active: m.active === 1,
          })),
      });
    }
    case "list_transactions": {
      const limit = Math.min(200, Math.max(1, Number(args.limit) || 50));
      const search = String(args.search ?? "").toLowerCase();
      const all = await visibleTransactions(ctx, actor);
      return ok(all
        .filter((t) => !search || t.merchant.toLowerCase().includes(search)
          || t.note.toLowerCase().includes(search))
        .slice(0, limit));
    }
    case "add_transaction":
      return writeTransaction(ctx, actor, args.transaction, false);
    case "edit_transaction":
      return writeTransaction(ctx, actor, args.transaction, true);
    case "balances": {
      const visible = await visibleTransactions(ctx, actor);
      const clean = visible.filter((t) => t.type !== "income" && !t.needsReview
        && canonicalIssues(t).length === 0);
      if (actor.role === "developer") {
        const net = new Map<number, number>();
        for (const t of clean) {
          if (t.paidById !== null) {
            net.set(t.paidById, (net.get(t.paidById) ?? 0) + t.amountCents);
          }
          for (const s of t.splits) {
            net.set(s.userId, (net.get(s.userId) ?? 0) - s.amountCents);
          }
        }
        return ok([...net.entries()]
          .map(([userId, netCents]) => ({ userId, netCents })));
      }
      // Pairwise against me: positive = they owe me.
      const pairwise = new Map<number, number>();
      for (const t of clean) {
        for (const s of t.splits) {
          if (t.paidById === actor.id && s.userId !== actor.id) {
            pairwise.set(s.userId, (pairwise.get(s.userId) ?? 0) + s.amountCents);
          } else if (s.userId === actor.id && t.paidById !== null
            && t.paidById !== actor.id) {
            pairwise.set(t.paidById,
              (pairwise.get(t.paidById) ?? 0) - s.amountCents);
          }
        }
      }
      return ok([...pairwise.entries()]
        .map(([userId, owesMeCents]) => ({ userId, owesMeCents })));
    }
    case "upload_attachment": {
      const transactionId = Number(args.transactionId);
      const [before] = await db.select().from(schema.transactions)
        .where(eq(schema.transactions.id, transactionId));
      if (!before) return diff(["That transaction no longer exists."]);
      await requireCanTouchTransaction(ctx, actor, before);
      const visible = await visibleTransactions(ctx, actor);
      const current = visible.find((t) => t.id === transactionId);
      if (!current) return diff(["That transaction no longer exists."]);
      return writeTransaction(ctx, actor, {
        ...current,
        attachmentsAdd: [args.attachment],
        removeAttachmentIds: [],
      }, true);
    }
    default:
      return { text: `Unknown tool: ${name}`, isError: true };
  }
}
