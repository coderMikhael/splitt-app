// Money invariants — exact cents, deterministic remainder, totals
// always sum. Run: bun test tests/unit
import { describe, expect, test } from "bun:test";
import {
  allocateCents, customSplit, evenSplit, fmtCell, fmtCents,
  itemShares, itemisedBreakdown, itemisedSplit, splitsAddUp,
  splitsMatchItems,
} from "../../server/src/money";
import {
  centsToInput, netBalances, pairwiseBalances, pairwiseSettlements,
  parseMoney, simplifyDebts,
} from "../../client/src/lib/money";
import type { Transaction } from "../../client/src/lib/types";

const sum = (m: Map<number, number>) => [...m.values()].reduce((a, b) => a + b, 0);

describe("allocateCents / evenSplit", () => {
  test("remainder cents go to earliest-listed, sum exact", () => {
    const shares = evenSplit([1, 2, 3], 1000);
    expect([...shares.entries()]).toEqual([[1, 334], [2, 333], [3, 333]]);
    expect(sum(shares)).toBe(1000);
  });
  test("deterministic across runs and dedupes ids", () => {
    expect(evenSplit([2, 2, 1], 101)).toEqual(evenSplit([2, 1], 101));
  });
  test("negative totals (discounts) negate exactly", () => {
    const shares = allocateCents(-100, [
      { userId: 1, weight: 1 }, { userId: 2, weight: 1 }, { userId: 3, weight: 1 },
    ]);
    expect(sum(shares)).toBe(-100);
    expect(shares.get(1)).toBe(-34);
  });
  test("weighted shares sum exact", () => {
    const shares = allocateCents(999, [
      { userId: 1, weight: 2 }, { userId: 2, weight: 1 },
    ]);
    expect(sum(shares)).toBe(999);
  });
  test("no people, no shares", () => {
    expect(evenSplit([], 500).size).toBe(0);
  });
});

describe("customSplit", () => {
  test("locked stays exact, remainder redistributes", () => {
    const { shares, overLockedByCents } = customSplit([1, 2, 3], { 1: 500 }, 1000);
    expect([...shares.entries()]).toEqual([[1, 500], [2, 250], [3, 250]]);
    expect(overLockedByCents).toBe(0);
  });
  test("over-locked is reported, unlocked get zero", () => {
    const { shares, overLockedByCents } = customSplit([1, 2], { 1: 1200 }, 1000);
    expect(shares.get(2)).toBe(0);
    expect(overLockedByCents).toBe(200);
  });
});

describe("items", () => {
  const items = [
    { amountCents: 1000, assignments: [
      { userId: 1, amountCents: null }, { userId: 2, amountCents: null }] },
    { amountCents: 600, assignments: [
      { userId: 2, amountCents: null }] },
  ];
  test("itemShares equal and custom", () => {
    expect([...itemShares(items[0]!).entries()]).toEqual([[1, 500], [2, 500]]);
    const custom = { amountCents: 1000, assignments: [
      { userId: 1, amountCents: 700 }, { userId: 2, amountCents: null }] };
    expect([...itemShares(custom).entries()]).toEqual([[1, 700], [2, 300]]);
  });
  test("itemisedSplit reconciles tax+tip to charged total", () => {
    const totals = itemisedSplit(items, 128, 200, 1928);
    expect(sum(totals)).toBe(1928);
  });
  test("discount (total below items) spreads negative, exact", () => {
    const totals = itemisedSplit(items, 0, 0, 1500);
    expect(sum(totals)).toBe(1500);
  });
  test("breakdown columns and rows sum to the total", () => {
    const b = itemisedBreakdown(items, 128, 200, 1928);
    expect(b.people.reduce((a, p) => a + p.totalCents, 0)).toBe(1928);
    for (const person of b.people) {
      expect(person.itemsCents + person.extrasCents).toBe(person.totalCents);
      expect(person.taxCents + person.tipCents + person.remainderCents)
        .toBe(person.extrasCents);
    }
    expect(b.subtotalCents).toBe(1600);
    expect(b.remainderCents).toBe(0);
  });
  test("splitsMatchItems / splitsAddUp", () => {
    const totals = itemisedSplit(items, 128, 200, 1928);
    const splits = [...totals.entries()]
      .map(([userId, amountCents]) => ({ userId, amountCents }));
    expect(splitsMatchItems(items, 128, 200, 1928, splits)).toBe(true);
    expect(splitsAddUp(splits, 1928)).toBe(true);
    expect(splitsAddUp(splits, 1929)).toBe(false);
    expect(splitsAddUp([], 1929)).toBe(true);
  });
});

describe("formatting / parsing (one implementation)", () => {
  test("fmtCents and fmtCell agree", () => {
    expect(fmtCents(123456)).toBe("$1,234.56");
    expect(fmtCell(123456)).toBe("1,234.56");
    expect(fmtCents(-500)).toBe("−$5.00");
    expect(fmtCell(0)).toBe("0.00");
  });
  test("parseMoney / centsToInput round-trip", () => {
    expect(parseMoney("12.34")).toBe(1234);
    expect(parseMoney("$1,234.5")).toBe(123450);
    expect(parseMoney("")).toBe(0);
    expect(centsToInput(1234)).toBe("12.34");
    expect(centsToInput(0)).toBe("");
  });
});

describe("balances / settlement", () => {
  const txn = (partial: Partial<Transaction>): Transaction => ({
    id: 1, type: "expense", date: "2026-12-01", merchant: "X",
    amountCents: 3000, taxCents: 0, tipCents: 0, categoryIds: [],
    paidById: 1, paymentMethodId: null, source: "manual", note: "",
    needsReview: false, duplicateOk: false, createdById: 1,
    createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", attachments: [],
    splits: [
      { userId: 1, amountCents: 1000 },
      { userId: 2, amountCents: 1000 },
      { userId: 3, amountCents: 1000 },
    ],
    items: [],
    ...partial,
  });
  test("netBalances excludes flagged and income", () => {
    const net = netBalances(
      [txn({}), txn({ id: 2 }), txn({ id: 3, type: "income" })],
      new Set([2]),
    );
    expect(net.get(1)).toBe(2000);
    expect(net.get(2)).toBe(-1000);
    expect(net.get(3)).toBe(-1000);
  });
  test("pairwise balances are exact from visible transactions only", () => {
    // Me = 1. I paid 3000 split 1/2/3; 2 paid 2000 split 1/2;
    // a transaction between 2 and 3 is not mine and never arrives.
    const txns = [
      txn({}),
      txn({ id: 2, paidById: 2, amountCents: 2000, splits: [
        { userId: 1, amountCents: 1000 },
        { userId: 2, amountCents: 1000 },
      ] }),
      txn({ id: 3, type: "income" }),
      txn({ id: 4 }),
    ];
    const owed = pairwiseBalances(txns, new Set([4]), 1);
    expect(owed.get(2)).toBe(0); // owes me 1000, I owe them 1000
    expect(owed.get(3)).toBe(1000);
    expect(pairwiseSettlements(txns, new Set([4]), 1)).toEqual([
      { fromId: 3, toId: 1, amountCents: 1000 },
    ]);
    // My pairwise total equals my global net from the same rows.
    const net = netBalances(txns, new Set([4]));
    expect([...owed.values()].reduce((a, b) => a + b, 0)).toBe(net.get(1));
  });
  test("simplifyDebts zeroes everyone, fewest payments", () => {
    const net = new Map([[1, 2000], [2, -1000], [3, -1000]]);
    const payments = simplifyDebts(net);
    expect(payments).toEqual([
      { fromId: 2, toId: 1, amountCents: 1000 },
      { fromId: 3, toId: 1, amountCents: 1000 },
    ]);
    const after = new Map(net);
    for (const p of payments) {
      after.set(p.fromId, (after.get(p.fromId) ?? 0) + p.amountCents);
      after.set(p.toId, (after.get(p.toId) ?? 0) - p.amountCents);
    }
    expect([...after.values()]).toEqual([0, 0, 0]);
  });
});
