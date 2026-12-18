// Flag criteria — hold checks on saved rows. There is one Ledger list;
// a row that fails any check stays in that same list, highlighted with
// flag chips, and excluded from balances until fixed. Fixing the row
// clears the highlight — there is no separate place for flagged rows.
import type { Transaction } from "./types";

export type Flag =
  | "incomplete"
  | "no-split"
  | "uncategorised"
  | "unassigned-items"
  | "mismatch"
  | "duplicate"
  | "review";

export const FLAG_LABELS: Record<Flag, string> = {
  incomplete: "Incomplete",
  "no-split": "No split",
  uncategorised: "No category",
  "unassigned-items": "Items unassigned",
  mismatch: "Doesn't add up",
  duplicate: "Duplicate?",
  review: "Needs review",
};

const normMerchant = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Duplicate = same date + same amount + same merchant (fuzzy). Never auto-deleted.
 *  Bucketed by date+amount first — comparing every pair is O(n²)
 *  and ran on every state load. */
export function duplicateIds(transactions: Transaction[]): Set<number> {
  const ids = new Set<number>();
  const buckets = new Map<string, Transaction[]>();
  for (const t of transactions) {
    if (!t.date || t.amountCents <= 0) continue;
    const key = `${t.date}|${t.amountCents}`;
    const bucket = buckets.get(key);
    if (bucket) bucket.push(t);
    else buckets.set(key, [t]);
  }
  for (const bucket of buckets.values()) {
    if (bucket.length < 2) continue;
    const norms = bucket.map((t) => normMerchant(t.merchant));
    for (let i = 0; i < bucket.length; i += 1) {
      for (let j = i + 1; j < bucket.length; j += 1) {
        const a = bucket[i];
        const b = bucket[j];
        const ma = norms[i];
        const mb = norms[j];
        if (!a || !b || !ma || !mb) continue;
        if (ma.includes(mb.slice(0, 6)) || mb.includes(ma.slice(0, 6))) {
          ids.add(a.id);
          ids.add(b.id);
        }
      }
    }
  }
  return ids;
}

function flagsFor(t: Transaction, dupIds: Set<number>): Flag[] {
  const flags: Flag[] = [];
  // Mandatory fields per type.
  const missing =
    !t.date || t.amountCents <= 0 ||
    (t.type === "expense" && (!t.merchant || t.paidById === null || t.paymentMethodId === null)) ||
    (t.type === "income" && (!t.merchant || t.paymentMethodId === null)) ||
    (t.type === "transfer" && (t.paidById === null || t.splits.length === 0));
  if (missing) flags.push("incomplete");
  if (t.type === "expense" && t.splits.length === 0) flags.push("no-split");
  if (t.type !== "transfer" && t.categoryIds.length === 0) flags.push("uncategorised");
  if (t.items.some((item) => item.assignments.length === 0)) {
    flags.push("unassigned-items");
  }
  const splitTotal = t.splits.reduce((sum, s) => sum + s.amountCents, 0);
  if (t.splits.length > 0 && splitTotal !== t.amountCents) flags.push("mismatch");
  if (dupIds.has(t.id) && !t.duplicateOk) flags.push("duplicate");
  if (t.needsReview) flags.push("review");
  return flags;
}

/** Map of transaction id → flags, only for flagged rows. */
export function flagMap(transactions: Transaction[]): Map<number, Flag[]> {
  const dupIds = duplicateIds(transactions);
  const out = new Map<number, Flag[]>();
  for (const t of transactions) {
    const flags = flagsFor(t, dupIds);
    if (flags.length > 0) out.set(t.id, flags);
  }
  return out;
}

/**
 * Discrepancies are shown only to the person who paid. If nobody is marked
 * as payer yet, the person who added the row sees it (someone has to fix
 * the missing payer). Everyone else sees a normal row. The developer
 * account sees every discrepancy — it is never the payer.
 */
export function visibleFlags(
  t: Transaction,
  flags: Flag[],
  currentUserId: number,
  isDeveloper = false,
): Flag[] {
  if (flags.length === 0 || isDeveloper) return flags;
  const mine = t.paidById !== null
    ? t.paidById === currentUserId
    : t.createdById === currentUserId;
  return mine ? flags : [];
}

/** Duplicate partners of a transaction (same date + amount + merchant). */
export function duplicatePartners(
  transactions: Transaction[],
  txn: Transaction,
): Transaction[] {
  const dupIds = duplicateIds(transactions);
  if (!dupIds.has(txn.id)) return [];
  return transactions.filter(
    (t) => t.id !== txn.id && dupIds.has(t.id)
      && t.date === txn.date && t.amountCents === txn.amountCents,
  );
}
