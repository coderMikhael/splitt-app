// Security review (Dec 18, 2026): card ownership/IDOR rules,
// rate-limit window math, generic sign-in errors.
// Run: bun test tests/unit
import { describe, expect, test } from "bun:test";
import {
  canDeletePaymentMethod, canManagePaymentMethod, canSeeTransaction,
  canSetPaymentMethodOwner, rateWindow,
} from "../../server/src/security";
import { genericClerkError } from "../../server/src/clerk";

const admin = { id: 1, role: "admin" as const };
const member = { id: 2, role: "member" as const };
const developer = { id: 9, role: "developer" as const };

describe("payment method ownership", () => {
  test("member manages own and shared cards, never someone else's", () => {
    expect(canManagePaymentMethod(member, 2)).toBe(true);
    expect(canManagePaymentMethod(member, null)).toBe(true);
    expect(canManagePaymentMethod(member, 3)).toBe(false);
    expect(canManagePaymentMethod(admin, 3)).toBe(true);
  });

  test("member deletes only their own card; shared delete is admin-only", () => {
    expect(canDeletePaymentMethod(member, 2)).toBe(true);
    expect(canDeletePaymentMethod(member, null)).toBe(false);
    expect(canDeletePaymentMethod(member, 3)).toBe(false);
    expect(canDeletePaymentMethod(admin, null)).toBe(true);
  });

  test("member cannot claim a shared card or reassign any owner", () => {
    // Claim-then-delete: setting self as owner of a shared card.
    expect(canSetPaymentMethodOwner(member, null, 2)).toBe(false);
    expect(canSetPaymentMethodOwner(member, 2, null)).toBe(false);
    expect(canSetPaymentMethodOwner(member, 2, 3)).toBe(false);
    // Unchanged owner is fine; creating own/shared is fine.
    expect(canSetPaymentMethodOwner(member, null, null)).toBe(true);
    expect(canSetPaymentMethodOwner(member, 2, 2)).toBe(true);
    expect(canSetPaymentMethodOwner(member, undefined, 2)).toBe(true);
    expect(canSetPaymentMethodOwner(member, undefined, null)).toBe(true);
    expect(canSetPaymentMethodOwner(member, undefined, 3)).toBe(false);
    expect(canSetPaymentMethodOwner(admin, null, 3)).toBe(true);
  });
});

describe("transaction visibility", () => {
  const txn = (partial: object = {}) => ({
    paidById: 3, createdById: 3, splitUserIds: [3, 4],
    assignedUserIds: [] as number[], ...partial,
  });
  test("payer and split members see it, everyone else does not", () => {
    expect(canSeeTransaction({ id: 3, role: "member" }, txn())).toBe(true);
    expect(canSeeTransaction({ id: 4, role: "member" }, txn())).toBe(true);
    expect(canSeeTransaction(member, txn())).toBe(false);
  });
  test("rule applies to admin too", () => {
    expect(canSeeTransaction(admin, txn())).toBe(false);
    expect(canSeeTransaction(admin, txn({ paidById: 1 }))).toBe(true);
    expect(canSeeTransaction(admin, txn({ splitUserIds: [1, 3] }))).toBe(true);
  });
  test("item assignment counts as within the split", () => {
    expect(canSeeTransaction(member, txn({ assignedUserIds: [2] }))).toBe(true);
  });
  test("developer sees everything without being part of it", () => {
    expect(canSeeTransaction(developer, txn())).toBe(true);
    expect(canSeeTransaction(developer,
      txn({ paidById: null, createdById: 3, splitUserIds: [] }))).toBe(true);
  });
  test("creator keeps a no-payer row until a payer is set", () => {
    const incomplete = txn({ paidById: null, createdById: 2, splitUserIds: [] });
    expect(canSeeTransaction(member, incomplete)).toBe(true);
    expect(canSeeTransaction(admin, incomplete)).toBe(false);
    // Once someone else is payer and creator is not in the split,
    // the plain rule applies and the row leaves the creator's view.
    expect(canSeeTransaction(member,
      txn({ paidById: 3, createdById: 2, splitUserIds: [3] }))).toBe(false);
  });
  test("developer manages cards like admin", () => {
    expect(canManagePaymentMethod(developer, 3)).toBe(true);
    expect(canDeletePaymentMethod(developer, 3)).toBe(true);
    expect(canSetPaymentMethodOwner(developer, null, 3)).toBe(true);
  });
});

describe("rateWindow", () => {
  const W = 15 * 60_000;
  test("attempts up to the limit pass, the next is blocked", () => {
    let state = rateWindow(1000 - W, 0, 1000, 5, W);
    expect(state).toEqual({ windowStartMs: 1000, count: 1, allowed: true });
    for (let i = 2; i <= 5; i++) {
      state = rateWindow(state.windowStartMs, state.count, 1000 + i, 5, W);
      expect(state.allowed).toBe(true);
    }
    state = rateWindow(state.windowStartMs, state.count, 2000, 5, W);
    expect(state.count).toBe(6);
    expect(state.allowed).toBe(false);
  });

  test("window expiry starts a fresh window", () => {
    const state = rateWindow(1000, 99, 1000 + W, 5, W);
    expect(state).toEqual({ windowStartMs: 1000 + W, count: 1, allowed: true });
  });

  test("just inside the window still counts against it", () => {
    const state = rateWindow(1000, 5, 1000 + W - 1, 5, W);
    expect(state.allowed).toBe(false);
  });
});

describe("genericClerkError", () => {
  test("account-existence text never reaches the screen", () => {
    const fallback = "That email and password don't match.";
    expect(genericClerkError("Couldn't find your account.", fallback))
      .toBe(fallback);
    expect(genericClerkError("Password is incorrect.", fallback))
      .toBe(fallback);
    expect(genericClerkError(undefined, fallback)).toBe(fallback);
  });

  test("lockout gets a plain wait message", () => {
    expect(genericClerkError("Account locked.", "x"))
      .toContain("wait a bit");
    expect(genericClerkError("Too many requests.", "x"))
      .toContain("wait a bit");
  });
});
