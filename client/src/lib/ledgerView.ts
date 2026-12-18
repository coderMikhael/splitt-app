// Ledger view state: period + pills + stackable filters + sort + grouping.
// Held in App memory (survives switching screens, not a refresh). Only the
// explicit "Make default" choice is persisted, per person, on the server.
import type { Flag } from "./flags";

export type Pill = "all" | "attention";
export type Grouping = "day" | "month" | "year" | "category";
export type SortKey =
  | "date" | "amount" | "merchant" | "added"
  | "sr" | "id" | "tag" | "paidBy" | "method";
export type Period =
  | { kind: "month"; month: string } // YYYY-MM
  | { kind: "range"; from: string; to: string } // YYYY-MM-DD inclusive
  | { kind: "all" };

export interface LedgerFilters {
  types: string[]; // expense | income | transfer
  categoryIds: number[];
  paidByIds: number[];
  splitWithIds: number[];
  excludeUserIds: number[];
  paymentMethodIds: number[];
  sources: string[]; // manual | ai | statement
  amountMin: string; // dollars as typed, "" = unset
  amountMax: string;
  hasItems: boolean;
  hasAttachment: boolean;
  reconcilableOnly: boolean;
}

export interface LedgerView {
  period: Period;
  pill: Pill;
  flag: Flag | null; // sub-tab inside Needs Attention
  search: string;
  filters: LedgerFilters;
  sortKey: SortKey;
  sortDir: "desc" | "asc";
  grouping: Grouping;
}

export const emptyFilters = (): LedgerFilters => ({
  types: [], categoryIds: [], paidByIds: [], splitWithIds: [],
  excludeUserIds: [], paymentMethodIds: [], sources: [],
  amountMin: "", amountMax: "", hasItems: false, hasAttachment: false,
  reconcilableOnly: false,
});

export const currentMonth = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

export function shiftMonth(month: string, delta: number): string {
  const [y = 2026, m = 1] = month.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export const baselineView = (): LedgerView => ({
  period: { kind: "month", month: currentMonth() },
  pill: "all",
  flag: null,
  search: "",
  filters: emptyFilters(),
  sortKey: "date",
  sortDir: "desc",
  grouping: "day",
});

/** Count of active filter-sheet constraints (for the Filters badge). */
export function activeFilterCount(view: LedgerView): number {
  const f = view.filters;
  return f.types.length + f.categoryIds.length + f.paidByIds.length
    + f.splitWithIds.length + f.excludeUserIds.length
    + f.paymentMethodIds.length + f.sources.length
    + (f.amountMin ? 1 : 0) + (f.amountMax ? 1 : 0)
    + (f.hasItems ? 1 : 0) + (f.hasAttachment ? 1 : 0)
    + (f.reconcilableOnly ? 1 : 0)
    + (view.sortKey !== "date" || view.sortDir !== "desc" ? 1 : 0)
    + (view.grouping !== "day" ? 1 : 0);
}

/** Is a transaction inside the chosen period? Shared by the Ledger
 *  list, its Review count and the nav badge so all three agree. */
export function inPeriod(t: { date: string }, period: Period): boolean {
  if (period.kind === "all") return true;
  if (!t.date) return false;
  if (period.kind === "month") return t.date.slice(0, 7) === period.month;
  return t.date >= period.from && t.date <= period.to;
}

export const serializeView = (view: LedgerView): string => JSON.stringify(view);

/** Parse a saved default defensively; anything off-shape falls back. */
export function parseView(raw: string): LedgerView | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<LedgerView>;
    const base = baselineView();
    if (!parsed || typeof parsed !== "object") return null;
    return {
      period: parsed.period && typeof parsed.period === "object" ? parsed.period : base.period,
      // Older saved defaults may name a removed pill — fall back to All.
      pill: parsed.pill === "attention" ? "attention" : "all",
      flag: parsed.flag ?? null,
      search: typeof parsed.search === "string" ? parsed.search : "",
      filters: { ...emptyFilters(), ...(parsed.filters ?? {}) },
      sortKey: parsed.sortKey ?? base.sortKey,
      sortDir: parsed.sortDir ?? base.sortDir,
      grouping: parsed.grouping ?? base.grouping,
    };
  } catch {
    return null;
  }
}
