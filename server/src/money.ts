// Domain money math — the one implementation, shared by server and client.
// Portable by design: no runtime imports, integer cents everywhere.
//
// Properties (from the repo money.ts, kept as invariants here):
//  1. Exact whole cents — no floats ever leave this module.
//  2. Deterministic remainder — largest-remainder allocation, ties broken
//     by the order people are listed in, so the same input always produces
//     the same split on every device and every run.
//  3. Totals invariant — allocated shares always sum to the total exactly.
//  4. Custom overrides — locked shares stay exact; the remaining total is
//     redistributed over everyone else.
//  5. Item reconciliation — items + tax + tip are reconciled to the charged
//     total (discounts/fees spread proportionally), still exact to the cent.

export interface WeightedShare { userId: number; weight: number }
export interface SplitShare { userId: number; amountCents: number }
/**
 * One person included in one item. `amountCents: null` = an equal share
 * of whatever remains; a value = that person's fixed amount for this
 * item (typed in the table). Fixed amounts stay exact and the rest of
 * the item redistributes equally over the people without a fixed
 * amount. When everyone has a fixed amount they must sum to the item
 * total exactly (checked before persist).
 */
// amountCents null/undefined = equal share (zod nullable infers optional
// under this tsconfig); a number = fixed custom amount.
export interface ItemAssignment { userId: number; amountCents?: number | null }
export interface ItemLike {
  /** The line total as printed — quantity does not exist anywhere
   *  ("2x Coffee" is the name, this is what the line cost). */
  amountCents: number;
  assignments: ItemAssignment[];
}

export const itemTotalCents = (item: ItemLike): number => item.amountCents;

export const itemIsCustom = (item: ItemLike): boolean =>
  item.assignments.some((a) => a.amountCents != null);

/**
 * Each included person's share of one item, exact cents. People with a
 * typed (fixed) amount keep it; everyone else splits the remainder of
 * the item equally. Fixed amounts over the item total leave the rest
 * at zero — the form/server flags that before saving.
 */
export function itemShares(item: ItemLike): Map<number, number> {
  const ids = uniqueIds(item.assignments.map((a) => a.userId));
  if (!itemIsCustom(item)) return evenSplit(ids, itemTotalCents(item));
  const fixed = new Map<number, number>();
  for (const a of item.assignments) {
    if (a.amountCents != null) fixed.set(a.userId, a.amountCents);
  }
  return customSplit(ids, fixed, itemTotalCents(item)).shares;
}

export const sumCents = (shares: Array<{ amountCents: number }>): number =>
  shares.reduce((sum, s) => sum + s.amountCents, 0);

export const fmtCents = (cents: number): string =>
  `${cents < 0 ? "−" : ""}$${(Math.abs(cents) / 100).toLocaleString("en-US", {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  })}`;

/** Table-cell money: same number, no $ (the row label carries it). */
export const fmtCell = (cents: number): string =>
  `${cents < 0 ? "−" : ""}${(Math.abs(cents) / 100).toLocaleString("en-US", {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  })}`;

/** Dedupe ids, preserving first-seen order (the deterministic tie-break order). */
export function uniqueIds(ids: number[]): number[] {
  return [...new Set(ids)];
}

/**
 * Largest-remainder allocation of `totalCents` across weighted shares.
 * Guarantees: whole cents, sum === totalCents, deterministic tie-breaks.
 * Negative totals (discounts) allocate the absolute value, then negate.
 */
export function allocateCents(totalCents: number, shares: WeightedShare[]): Map<number, number> {
  const out = new Map<number, number>();
  const entries = shares.filter((s) => s.weight > 0);
  if (entries.length === 0) return out;
  if (totalCents < 0) {
    const positive = allocateCents(-totalCents, entries);
    for (const [userId, cents] of positive) out.set(userId, -cents);
    return out;
  }
  const totalWeight = entries.reduce((sum, s) => sum + s.weight, 0);
  const exact = entries.map((s, index) => {
    const raw = (totalCents * s.weight) / totalWeight;
    const floor = Math.floor(raw);
    return { userId: s.userId, index, floor, remainder: raw - floor };
  });
  let leftover = totalCents - exact.reduce((sum, e) => sum + e.floor, 0);
  // Biggest fractional remainder first; equal remainders keep list order.
  const ranked = [...exact].sort(
    (a, b) => b.remainder - a.remainder || a.index - b.index,
  );
  const bonus = new Set<number>();
  for (const entry of ranked) {
    if (leftover <= 0) break;
    bonus.add(entry.index);
    leftover -= 1;
  }
  for (const entry of exact) {
    out.set(entry.userId, entry.floor + (bonus.has(entry.index) ? 1 : 0));
  }
  return out;
}

/** Even split: equal weights, remainder cents to the earliest-listed people. */
export function evenSplit(userIds: number[], totalCents: number): Map<number, number> {
  return allocateCents(
    totalCents,
    uniqueIds(userIds).map((userId) => ({ userId, weight: 1 })),
  );
}

export interface CustomSplitResult {
  shares: Map<number, number>;
  /** True when locked shares alone exceed the total — caller must surface it. */
  overLockedByCents: number;
}

/**
 * Custom split with overrides. Locked people keep their exact cents; the
 * rest of the total is redistributed evenly over the unlocked people.
 * When everyone is locked, shares are returned as locked (the form/server
 * then checks the totals invariant before saving).
 */
export function customSplit(
  userIds: number[],
  lockedCents: ReadonlyMap<number, number> | Record<number, number>,
  totalCents: number,
): CustomSplitResult {
  const ids = uniqueIds(userIds);
  const locked = lockedCents instanceof Map
    ? lockedCents
    : new Map(Object.entries(lockedCents).map(([k, v]) => [Number(k), v]));
  const shares = new Map<number, number>();
  const unlocked: number[] = [];
  let lockedTotal = 0;
  for (const userId of ids) {
    const cents = locked.get(userId);
    if (cents === undefined) {
      unlocked.push(userId);
    } else {
      shares.set(userId, cents);
      lockedTotal += cents;
    }
  }
  const remaining = totalCents - lockedTotal;
  if (unlocked.length > 0) {
    if (remaining >= 0) {
      for (const [userId, cents] of evenSplit(unlocked, remaining)) {
        shares.set(userId, cents);
      }
    } else {
      for (const userId of unlocked) shares.set(userId, 0);
    }
  }
  // Return in the caller's people order, not lock order.
  const ordered = new Map<number, number>();
  for (const userId of ids) ordered.set(userId, shares.get(userId) ?? 0);
  return {
    shares: ordered,
    overLockedByCents: Math.max(0, lockedTotal - totalCents),
  };
}

/**
 * Itemised split reconciled to the charged total.
 * Each item is shared by the people included in it — equally, or by their
 * custom amounts for that item; then the difference between the item
 * subtotal and `totalCents` (tax + tip, or a discount/fee when the
 * receipt total differs) is spread proportionally to item subtotals.
 * Unassigned items are not silently dropped: their cost lands in that
 * difference, and the row is flagged until someone is assigned.
 */
export function itemisedSplit(
  items: ItemLike[],
  taxCents: number,
  tipCents: number,
  totalCents?: number,
): Map<number, number> {
  const subtotal = new Map<number, number>();
  const assignees: number[] = [];
  for (const item of items) {
    for (const a of item.assignments) {
      if (!assignees.includes(a.userId)) assignees.push(a.userId);
    }
    for (const [userId, cents] of itemShares(item)) {
      subtotal.set(userId, (subtotal.get(userId) ?? 0) + cents);
    }
  }
  if (assignees.length === 0) return subtotal;
  const itemsTotal = [...subtotal.values()].reduce((a, b) => a + b, 0);
  const target = totalCents ?? itemsTotal + taxCents + tipCents;
  const difference = target - itemsTotal;
  if (difference === 0) return subtotal;
  const weights = assignees.map((userId) => ({
    userId,
    // Proportional to what each person ordered; equal when subtotals are 0.
    weight: itemsTotal > 0 ? (subtotal.get(userId) ?? 0) : 1,
  })).filter((w) => w.weight > 0);
  const spread = allocateCents(
    difference,
    weights.length > 0 ? weights : assignees.map((userId) => ({ userId, weight: 1 })),
  );
  const out = new Map<number, number>();
  for (const userId of assignees) {
    out.set(userId, (subtotal.get(userId) ?? 0) + (spread.get(userId) ?? 0));
  }
  return out;
}

export interface ItemBreakdownRow {
  totalCents: number;
  /** Each assignee's share of this item, in assignment order. */
  shares: SplitShare[];
}

export interface PersonBreakdown {
  userId: number;
  /** Sum of this person's item shares — the part traced to items. */
  itemsCents: number;
  /** This person's proportional share of the tax / tip rows. */
  taxCents: number;
  tipCents: number;
  /** Discount (<0) / extra-fees (>0) share: total − items − tax − tip. */
  remainderCents: number;
  /** Tax + tip + remainder (signed; total − items). */
  extrasCents: number;
  totalCents: number;
}

/**
 * The one itemised breakdown the UI renders as a table: people are the
 * columns, items are the rows, each cell is that person's share of that
 * item. Below the items: subtotal → tax → tip → remainder (discount when
 * negative, extra/fees when positive) → total, every row carrying each
 * person's value, so each column sums top to bottom into that person's
 * total. A person's total is never a separate number.
 */
export interface ItemisedBreakdown {
  rows: ItemBreakdownRow[];
  subtotalCents: number;
  /** Cost of items nobody is assigned to yet (spread for now, flagged). */
  unassignedCents: number;
  taxCents: number;
  tipCents: number;
  /** total − subtotal − tax − tip: discount (<0) or extra/fees (>0). */
  remainderCents: number;
  totalCents: number;
  people: PersonBreakdown[];
}

export function itemisedBreakdown(
  items: ItemLike[],
  taxCents: number,
  tipCents: number,
  totalCents: number,
): ItemisedBreakdown {
  const rows: ItemBreakdownRow[] = items.map((item) => ({
    totalCents: itemTotalCents(item),
    shares: [...itemShares(item).entries()]
      .map(([userId, amountCents]) => ({ userId, amountCents })),
  }));
  const subtotalCents = rows.reduce((sum, r) => sum + r.totalCents, 0);
  const unassignedCents = rows.reduce(
    (sum, r) => sum + (r.shares.length === 0 ? r.totalCents : 0), 0,
  );
  const totals = itemisedSplit(items, taxCents, tipCents, totalCents);
  const itemsByUser = new Map<number, number>();
  for (const row of rows) {
    for (const share of row.shares) {
      itemsByUser.set(share.userId, (itemsByUser.get(share.userId) ?? 0) + share.amountCents);
    }
  }
  // Tax and tip rows: each person's proportional share (by item subtotal,
  // equal when subtotals are all zero). The remainder row is the residual
  // per person, so every column still sums exactly to the person's total
  // and every row sums exactly to its label amount.
  const assignees = [...totals.keys()];
  const itemsTotal = [...itemsByUser.values()].reduce((a, b) => a + b, 0);
  const spreadRow = (cents: number): Map<number, number> => {
    if (cents === 0 || assignees.length === 0) return new Map();
    const weights = assignees
      .map((userId) => ({
        userId,
        weight: itemsTotal > 0 ? (itemsByUser.get(userId) ?? 0) : 1,
      }))
      .filter((w) => w.weight > 0);
    return allocateCents(
      cents,
      weights.length > 0 ? weights : assignees.map((userId) => ({ userId, weight: 1 })),
    );
  };
  const taxShares = spreadRow(taxCents);
  const tipShares = spreadRow(tipCents);
  const people = [...totals.entries()].map(([userId, total]) => {
    const itemsCents = itemsByUser.get(userId) ?? 0;
    const tax = taxShares.get(userId) ?? 0;
    const tip = tipShares.get(userId) ?? 0;
    return {
      userId,
      itemsCents,
      taxCents: tax,
      tipCents: tip,
      remainderCents: total - itemsCents - tax - tip,
      extrasCents: total - itemsCents,
      totalCents: total,
    };
  });
  return {
    rows,
    subtotalCents,
    unassignedCents,
    taxCents,
    tipCents,
    remainderCents: totalCents - subtotalCents - taxCents - tipCents,
    totalCents,
    people,
  };
}

/**
 * True when saved splits are exactly the itemised totals — i.e. the split
 * really was built from the items, not customised afterwards. The UI uses
 * this to decide whether it may present items as the source of the totals.
 */
export function splitsMatchItems(
  items: ItemLike[],
  taxCents: number,
  tipCents: number,
  totalCents: number,
  splits: SplitShare[],
): boolean {
  if (items.length === 0 || splits.length === 0) return false;
  const totals = itemisedSplit(items, taxCents, tipCents, totalCents);
  return splits.length === totals.size
    && splits.every((s) => totals.get(s.userId) === s.amountCents);
}

/** The totals invariant, checked before any split is persisted. */
export function splitsAddUp(shares: SplitShare[], totalCents: number): boolean {
  return shares.length === 0 || sumCents(shares) === totalCents;
}
