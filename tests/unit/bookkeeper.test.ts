// Bookkeeper auth gate + write diff (no DB: bad tokens and invalid
// fills must be rejected before any save path runs).
import { describe, expect, test } from "bun:test";
import {
  bookkeeperWriteIssues, resolveBookkeeperActor,
} from "../../server/src/bookkeeper";
import { canSeeTransaction } from "../../server/src/security";

const noDb = {
  db: () => { throw new Error("db must not be touched"); },
} as never;

describe("bookkeeper token gate", () => {
  test("missing/malformed token rejected without touching DB", async () => {
    expect(await resolveBookkeeperActor(noDb, "")).toBeNull();
    expect(await resolveBookkeeperActor(noDb, "hello")).toBeNull();
    expect(await resolveBookkeeperActor(noDb, "splitt_pat_short")).toBeNull();
  });
});

describe("bookkeeper visibility (same rule as app)", () => {
  const txn = { paidById: 1, createdById: 1, splitUserIds: [1, 2] };
  test("admin restricted, developer sees all", () => {
    expect(canSeeTransaction({ id: 9, role: "admin" }, txn)).toBe(false);
    expect(canSeeTransaction({ id: 2, role: "member" }, txn)).toBe(true);
    expect(canSeeTransaction({ id: 20, role: "developer" }, txn)).toBe(true);
  });
});

describe("bookkeeper write diff", () => {
  const valid = {
    id: null, type: "expense", date: "2026-12-01", merchant: "Cafe",
    amountCents: 1200, taxCents: 0, tipCents: 0, categoryIds: [10],
    paidById: 1, paymentMethodId: 20, source: "ai", note: "",
    needsReview: false, duplicateOk: false,
    splits: [
      { userId: 1, amountCents: 700 },
      { userId: 2, amountCents: null },
    ],
    items: [],
  };
  test("stated + unstated split is valid", () => {
    expect(bookkeeperWriteIssues(valid)).toEqual([]);
  });
  test("split sum mismatch returns diff, not a save", () => {
    const issues = bookkeeperWriteIssues({
      ...valid,
      splits: [
        { userId: 1, amountCents: 700 },
        { userId: 2, amountCents: 700 },
      ],
    });
    expect(issues.some((i) => i.includes("Splits add up"))).toBe(true);
  });
  test("missing mandatory fields are diff lines", () => {
    const issues = bookkeeperWriteIssues({
      ...valid, date: "", paidById: null, categoryIds: [],
    });
    expect(issues.length).toBeGreaterThanOrEqual(3);
  });
  test("quantity-shaped item is rejected by schema shape", () => {
    const issues = bookkeeperWriteIssues({
      ...valid,
      items: [{ name: "Coffee", quantity: 2, unitCents: 600, assignments: [] }],
    });
    expect(issues.length).toBeGreaterThan(0);
  });
});
