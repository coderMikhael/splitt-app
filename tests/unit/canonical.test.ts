// Canonical record invariants + split resolution (locked Dec 21).
import { describe, expect, test } from "bun:test";
import {
  canonicalIssues, resolveSplits, type CanonicalTransaction,
} from "../../server/src/canonical";

const base: CanonicalTransaction = {
  id: null, type: "expense", date: "2026-12-01", merchant: "Cafe",
  amountCents: 1200, taxCents: 0, tipCents: 0, categoryIds: [10],
  paidById: 1, paymentMethodId: 20, source: "manual", note: "",
  needsReview: false, duplicateOk: false,
  splits: [
    { userId: 1, amountCents: 600 },
    { userId: 2, amountCents: 600 },
  ],
  items: [],
};

describe("resolveSplits", () => {
  test("stated amount exact, unstated share the remainder equally", () => {
    expect(resolveSplits([
      { userId: 1, amountCents: 700 },
      { userId: 2, amountCents: null },
      { userId: 3, amountCents: null },
    ], 1000)).toEqual([
      { userId: 1, amountCents: 700 },
      { userId: 2, amountCents: 150 },
      { userId: 3, amountCents: 150 },
    ]);
  });
  test("all unstated = even, remainder cents deterministic", () => {
    expect(resolveSplits([
      { userId: 1, amountCents: null },
      { userId: 2, amountCents: null },
    ], 1001)).toEqual([
      { userId: 1, amountCents: 501 },
      { userId: 2, amountCents: 500 },
    ]);
  });
  test("all stated returned as stated, even when wrong (judged later)", () => {
    expect(resolveSplits([
      { userId: 1, amountCents: 700 },
      { userId: 2, amountCents: 700 },
    ], 1000)).toEqual([
      { userId: 1, amountCents: 700 },
      { userId: 2, amountCents: 700 },
    ]);
  });
  test("personal (no splits) stays empty", () => {
    expect(resolveSplits([], 1000)).toEqual([]);
  });
});

describe("canonicalIssues", () => {
  test("clean record has no issues; personal expense is valid", () => {
    expect(canonicalIssues(base)).toEqual([]);
    expect(canonicalIssues({ ...base, splits: [] })).toEqual([]);
  });
  test("split sum mismatch is a readable diff", () => {
    const issues = canonicalIssues({
      ...base,
      splits: [
        { userId: 1, amountCents: 700 },
        { userId: 2, amountCents: 700 },
      ],
    });
    expect(issues.some((i) => i.includes("Splits add up to $14.00"))).toBe(true);
  });
  test("items + tax + tip mismatch is a diff, tax/tip separate", () => {
    const issues = canonicalIssues({
      ...base, taxCents: 100, tipCents: 100,
      items: [{
        name: "2x Coffee", amountCents: 800,
        assignments: [
          { userId: 1, amountCents: null },
          { userId: 2, amountCents: null },
        ],
      }],
    });
    expect(issues.some((i) => i.includes("Items + tax + tip is $10.00"))).toBe(true);
  });
  test("item totals vs split mismatch flagged, never rewritten", () => {
    const issues = canonicalIssues({
      ...base,
      splits: [
        { userId: 1, amountCents: 900 },
        { userId: 2, amountCents: 300 },
      ],
      items: [{
        name: "2x Coffee", amountCents: 1200,
        assignments: [
          { userId: 1, amountCents: null },
          { userId: 2, amountCents: null },
        ],
      }],
    });
    expect(issues.some((i) => i.includes("but the split says"))).toBe(true);
  });
  test("mandatory per type; transfer needs recipient", () => {
    const issues = canonicalIssues({
      ...base, type: "transfer", categoryIds: [], splits: [],
      paidById: null, paymentMethodId: null,
    });
    expect(issues).toContain("Who sent it?");
    expect(issues).toContain("Who received it?");
    expect(issues.some((i) => i.includes("category"))).toBe(false);
  });
  test("unassigned item and fixed-amount overflow flagged", () => {
    const issues = canonicalIssues({
      ...base,
      items: [
        { name: "Milk", amountCents: 600, assignments: [] },
        {
          name: "Eggs", amountCents: 600,
          assignments: [{ userId: 1, amountCents: 700 }],
        },
      ],
    });
    expect(issues.some((i) => i.includes("not assigned"))).toBe(true);
    expect(issues.some((i) => i.includes("“Eggs”"))).toBe(true);
  });
});
