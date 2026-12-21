// The ONE canonical transaction record (locked Dec 21, 2026).
//
// Every route — manual form, AI intake, statement line, bookkeeper
// agent — produces exactly this record and only this. Extraction,
// the form draft and the save action all derive from these schemas;
// there is no second shape to translate through. Money is whole
// cents. Item = one amountCents; quantity does not exist anywhere
// (OCR takes the receipt line as printed: "2x Coffee" is the name,
// the line total is the amount).
//
// Boundary rule: the model speaks names (extractionSchema in
// intake.ts is generated from the names variant below); code
// resolves names to catalog IDs; the record itself only ever
// carries IDs. Unknown name/category/method = blank + flag,
// never a guessed match.
import { z } from "@hatch/space-sdk";
import {
  customSplit, evenSplit, fmtCents, itemisedSplit, sumCents, uniqueIds,
  type ItemLike,
} from "./money.js";

export const txnTypeSchema = z.enum(["expense", "income", "transfer"]);
export const txnSourceSchema = z.enum(["manual", "ai", "statement"]);

/** One person's share. amountCents null = share the remainder
 *  equally (stated amounts are kept exact, unstated are equal —
 *  never guessed). Resolved records always carry exact cents. */
export const canonicalSplitInSchema = z.object({
  userId: z.number().int(),
  amountCents: z.number().int().min(0).nullable(),
});
export const canonicalSplitSchema = z.object({
  userId: z.number().int(),
  amountCents: z.number().int().min(0),
});

export const canonicalItemSchema = z.object({
  name: z.string().max(120),
  amountCents: z.number().int().min(0),
  assignments: z.array(z.object({
    userId: z.number().int(),
    amountCents: z.number().int().min(0).nullable(),
  })).max(20),
});
export type CanonicalItem = z.infer<typeof canonicalItemSchema>;

/** The record as saved/read. id/createdAt/updatedAt/createdById are
 *  system-set; attachments are metadata here (upload transport is
 *  separate and never part of the record the AI fills). */
export const canonicalTransactionSchema = z.object({
  id: z.number().int().nullable(),
  type: txnTypeSchema,
  date: z.string().max(10), // YYYY-MM-DD or blank, never defaulted by AI
  merchant: z.string().trim().max(120),
  amountCents: z.number().int().min(0).max(100_000_000),
  taxCents: z.number().int().min(0).max(100_000_000),
  tipCents: z.number().int().min(0).max(100_000_000),
  categoryIds: z.array(z.number().int()).max(10), // ordered, first = primary
  paidById: z.number().int().nullable(),
  paymentMethodId: z.number().int().nullable(),
  source: txnSourceSchema,
  note: z.string().max(500),
  needsReview: z.boolean(),
  duplicateOk: z.boolean(),
  splits: z.array(canonicalSplitSchema).max(20),
  items: z.array(canonicalItemSchema).max(100),
});
export type CanonicalTransaction = z.infer<typeof canonicalTransactionSchema>;

/** What a filler (form / AI resolution / bookkeeper) hands to save:
 *  the canonical record with split amounts still nullable. */
export const canonicalTransactionInSchema = canonicalTransactionSchema.extend({
  splits: z.array(canonicalSplitInSchema).max(20),
});
export type CanonicalTransactionIn = z.infer<typeof canonicalTransactionInSchema>;

/**
 * Resolve nullable split amounts to exact cents: stated amounts
 * stay exact, the remainder splits equally over the unstated.
 * All-unstated = even split. All-stated = returned as stated
 * (the invariant check then judges the sum).
 */
export function resolveSplits(
  splits: Array<{ userId: number; amountCents?: number | null }>,
  amountCents: number,
): Array<{ userId: number; amountCents: number }> {
  const ids = uniqueIds(splits.map((s) => s.userId));
  if (ids.length === 0) return [];
  const fixed = new Map(
    splits.filter((s) => s.amountCents != null)
      .map((s) => [s.userId, s.amountCents as number]),
  );
  if (fixed.size === 0) {
    return [...evenSplit(ids, amountCents).entries()]
      .map(([userId, cents]) => ({ userId, amountCents: cents }));
  }
  return [...customSplit(ids, fixed, amountCents).shares.entries()]
    .map(([userId, cents]) => ({ userId, amountCents: cents }));
}

const isRealDate = (iso: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso;
};

/**
 * Canonical invariants as readable diff lines — what was read vs
 * what does not add up. An empty list means the record is clean.
 * Missing mandatory fields are issues here (flagged row), not
 * hard errors: the Ledger holds flagged rows until fixed. Hard
 * errors (unknown IDs, developer in a transaction, duplicate
 * people) stay in validateTransaction in actions.ts.
 */
export function canonicalIssues(
  txn: CanonicalTransaction,
): string[] {
  const issues: string[] = [];
  if (txn.date && !isRealDate(txn.date)) {
    issues.push(`Date “${txn.date}” is not a real calendar date.`);
  }
  // Mandatory per type (spec): missing = flagged, never invented.
  if (!txn.date) issues.push("No date — add one.");
  if (!txn.merchant) {
    issues.push(txn.type === "income" ? "No source — add one." : "No merchant — add one.");
  }
  if (txn.amountCents <= 0) issues.push("No amount — add one.");
  if (txn.type === "expense" && txn.paidById === null) issues.push("Who paid?");
  if (txn.type === "transfer" && txn.paidById === null) issues.push("Who sent it?");
  if (txn.type === "transfer" && txn.splits.length === 0) {
    issues.push("Who received it?");
  }
  if (txn.type !== "transfer" && txn.paymentMethodId === null) {
    issues.push(txn.type === "income"
      ? "No received-in method — pick one."
      : "No payment method — pick one.");
  }
  if (txn.type !== "transfer" && txn.categoryIds.length === 0) {
    issues.push("No category — pick one.");
  }
  // Totals invariants, exact cents.
  if (txn.splits.length > 0 && sumCents(txn.splits) !== txn.amountCents) {
    issues.push(
      `Splits add up to ${fmtCents(sumCents(txn.splits))}, total is ${fmtCents(txn.amountCents)} — difference ${fmtCents(Math.abs(txn.amountCents - sumCents(txn.splits)))}.`,
    );
  }
  const realItems = txn.items.filter(
    (i) => i.name.trim() !== "" || i.amountCents > 0);
  if (realItems.length > 0) {
    const itemsTotal = realItems.reduce((s, i) => s + i.amountCents, 0)
      + txn.taxCents + txn.tipCents;
    if (txn.amountCents > 0 && itemsTotal !== txn.amountCents) {
      issues.push(
        `Items + tax + tip is ${fmtCents(itemsTotal)}, total is ${fmtCents(txn.amountCents)} — difference ${fmtCents(Math.abs(txn.amountCents - itemsTotal))}.`,
      );
    }
    const unassigned = realItems.filter((i) => i.assignments.length === 0);
    if (unassigned.length > 0) {
      issues.push(
        `${unassigned.length} item${unassigned.length === 1 ? "" : "s"} not assigned to anyone yet.`,
      );
    }
    // Per-person item totals (+ proportional tax/tip) vs splits:
    // a difference is a flag, never silently rewritten. Only when
    // the split claims to come from items (same people both sides)
    // — a deliberately custom split is the user's call.
    if (txn.splits.length > 0 && unassigned.length === 0) {
      const fromItems = itemisedSplit(
        realItems as ItemLike[], txn.taxCents, txn.tipCents, txn.amountCents);
      const splitIds = new Set(txn.splits.map((s) => s.userId));
      const samePeople = fromItems.size === splitIds.size
        && [...fromItems.keys()].every((id) => splitIds.has(id));
      if (samePeople) {
        for (const split of txn.splits) {
          const itemTotal = fromItems.get(split.userId) ?? 0;
          if (itemTotal !== split.amountCents) {
            issues.push(
              `Items give one person ${fmtCents(itemTotal)} but the split says ${fmtCents(split.amountCents)} — check the item assignments or the split.`,
            );
            break;
          }
        }
      }
    }
    for (const item of realItems) {
      const fixed = item.assignments.filter((a) => a.amountCents !== null);
      if (fixed.length === 0) continue;
      const fixedTotal = fixed.reduce((s, a) => s + (a.amountCents ?? 0), 0);
      const hasUnfixed = item.assignments.some((a) => a.amountCents === null);
      if (fixedTotal > item.amountCents
        || (!hasUnfixed && fixedTotal !== item.amountCents)) {
        issues.push(
          `Amounts on “${item.name || "an item"}” add up to ${fmtCents(fixedTotal)}, item total is ${fmtCents(item.amountCents)}.`,
        );
      }
    }
  }
  if (txn.taxCents + txn.tipCents > txn.amountCents && txn.amountCents > 0) {
    issues.push(
      `Tax + tip (${fmtCents(txn.taxCents + txn.tipCents)}) is more than the total (${fmtCents(txn.amountCents)}).`,
    );
  }
  return [...new Set(issues)];
}
