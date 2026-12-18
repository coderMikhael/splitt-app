// Money for the UI. Allocation itself lives in ONE place —
// server/src/money.ts (exact cents, deterministic remainder, custom
// overrides, item reconciliation, totals invariant) — and is re-exported
// here so the form, the Ledger and the server can never disagree.
// This file adds only display formatting and balance/debt views.
import type { Transaction, User } from "./types";

export {
  allocateCents,
  customSplit,
  evenSplit,
  fmtCell,
  fmtCents as fmt,
  itemIsCustom,
  itemShares,
  itemTotalCents,
  itemisedBreakdown,
  itemisedSplit,
  splitsAddUp,
  splitsMatchItems,
  sumCents,
  uniqueIds,
} from "../../../server/src/money";
export type {
  ItemAssignment,
  ItemisedBreakdown,
  ItemLike,
  PersonBreakdown,
} from "../../../server/src/money";

export const parseMoney = (text: string): number => {
  const n = Number(text.replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
};

export const centsToInput = (cents: number): string =>
  cents === 0 ? "" : (cents / 100).toFixed(2);

/**
 * Net balance per user from clean (unflagged) expenses + transfers.
 * Positive = the group owes them. Income is personal, never split debt.
 * Exact cents: flagged rows are excluded whole, never rounded in.
 */
export function netBalances(
  transactions: Transaction[],
  flaggedIds: Set<number>,
): Map<number, number> {
  const net = new Map<number, number>();
  const add = (userId: number | null, cents: number) => {
    if (userId !== null) net.set(userId, (net.get(userId) ?? 0) + cents);
  };
  for (const t of transactions) {
    if (flaggedIds.has(t.id) || t.type === "income") continue;
    add(t.paidById, t.amountCents);
    for (const s of t.splits) add(s.userId, -s.amountCents);
  }
  return net;
}

export interface Settlement { fromId: number; toId: number; amountCents: number }

/**
 * Pairwise balance of each person against `me` only, from the
 * transactions `me` can see: positive = they owe me, negative = I
 * owe them. Global net/simplification needs everyone's
 * transactions, which the visibility rule no longer sends — for a
 * non-developer the pairwise figures are the exact ones.
 */
export function pairwiseBalances(
  transactions: Transaction[],
  flaggedIds: Set<number>,
  me: number,
): Map<number, number> {
  const owed = new Map<number, number>();
  const add = (userId: number, cents: number) => {
    if (userId !== me && cents !== 0) {
      owed.set(userId, (owed.get(userId) ?? 0) + cents);
    }
  };
  for (const t of transactions) {
    if (flaggedIds.has(t.id) || t.type === "income") continue;
    if (t.paidById === me) {
      for (const s of t.splits) add(s.userId, s.amountCents);
    } else if (t.paidById !== null) {
      const mine = t.splits.find((s) => s.userId === me);
      if (mine) add(t.paidById, -mine.amountCents);
    }
  }
  return owed;
}

/** Settlements straight from pairwise balances — no routing
 *  through third parties whose full balance is not visible. */
export function pairwiseSettlements(
  transactions: Transaction[],
  flaggedIds: Set<number>,
  me: number,
): Settlement[] {
  return [...pairwiseBalances(transactions, flaggedIds, me).entries()]
    .filter(([, cents]) => cents !== 0)
    .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]) || a[0] - b[0])
    .map(([userId, cents]) => cents > 0
      ? { fromId: userId, toId: me, amountCents: cents }
      : { fromId: me, toId: userId, amountCents: -cents });
}

/**
 * Fewest payments: greedily match biggest debtor with biggest creditor.
 * Exact to the cent (no tolerance), deterministic ties by user id, so
 * settlements always zero everyone out completely.
 */
export function simplifyDebts(net: Map<number, number>): Settlement[] {
  const byAmountThenId = (
    a: { id: number; amount: number },
    b: { id: number; amount: number },
  ) => b.amount - a.amount || a.id - b.id;
  const debtors = [...net.entries()].filter(([, v]) => v < 0)
    .map(([id, v]) => ({ id, amount: -v })).sort(byAmountThenId);
  const creditors = [...net.entries()].filter(([, v]) => v > 0)
    .map(([id, v]) => ({ id, amount: v })).sort(byAmountThenId);
  const out: Settlement[] = [];
  let d = 0;
  let c = 0;
  while (d < debtors.length && c < creditors.length) {
    const debtor = debtors[d];
    const creditor = creditors[c];
    if (!debtor || !creditor) break;
    const pay = Math.min(debtor.amount, creditor.amount);
    if (pay > 0) out.push({ fromId: debtor.id, toId: creditor.id, amountCents: pay });
    debtor.amount -= pay;
    creditor.amount -= pay;
    if (debtor.amount === 0) d += 1;
    if (creditor.amount === 0) c += 1;
  }
  return out;
}

export const userById = (users: User[], id: number | null): User | undefined =>
  users.find((u) => u.id === id);
