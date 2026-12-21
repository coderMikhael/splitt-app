// Ledger — the one list. All / Review pills sit above the widget
// cards (Summary, Debt Settlement, Split breakdown — same collapsed
// height, each expandable). Below desktop width only the first card
// shows; the other two appear only after scrolling the card rail
// sideways (dots underneath). Split breakdown auto-scrolls into
// view when a filter is applied. On desktop all three sit across.
// Below the cards:
// search-everything and stackable filters + sorting. Grouping
// (Daily default / Monthly / Yearly year → month → day / Category) is
// chosen inside the Filters sheet only — never shown on the home screen.
// View state lives in
// App memory: it survives switching screens, not a refresh — unless the
// person taps "Make default", which persists it on the server.
// Only your own amounts are summarised; discrepancies show only to the payer.
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, CalendarDays, Check, CheckCheck, ChevronDown, ChevronLeft, ChevronRight, Image as ImageIcon, ListFilter, Pin, RotateCcw, Search, Tag, Trash2, X } from "lucide-react";
import type { RowIconMode, State, Transaction, User } from "../lib/types";
import { visibleFlags, FLAG_LABELS, type Flag } from "../lib/flags";
import { useIsTabletUp } from "../lib/useMediaQuery";
import { fmt, fmtCell, netBalances, pairwiseBalances, pairwiseSettlements, parseMoney, simplifyDebts, userById } from "../lib/money";
import { fmtDate, monthLabel } from "../lib/parse";
import { activeFilterCount, baselineView, emptyFilters, inPeriod, parseView, serializeView, shiftMonth, type LedgerFilters, type LedgerView, type Period, type Pill } from "../lib/ledgerView";
import { TxnRow } from "../components/TxnRow";
import { FilterSheet, PeriodSheet } from "./ledger/Sheets";
import { LedgerTable, type SplitShare } from "../components/LedgerTable";
import type { AttachmentUpload } from "./TxnDetail";
import { Avatar, CategoryIcon, Chip, EmptyState, PAGE_FRAME, Segmented, Sheet, searchInputClass, searchWrapClass } from "../components/ui";
import {
  AnimatedMoney, Collapse, HoldToConfirm, SkeletonRows, staggerStyle, useGlidePill,
  useSkeletonHandoff,
} from "../components/motion";

// #5 skeleton handoff shows on first Ledger entry per session,
// then on every All/Review, period, filter, grouping or sort
// change while mounted — never on search keystrokes.
let ledgerEntered = false;

const myShare = (t: Transaction, me: number): number => {
  const split = t.splits.find((s) => s.userId === me);
  if (split) return split.amountCents;
  return t.splits.length === 0 && t.paidById === me ? t.amountCents : 0;
};

const periodLabel = (period: Period): string => {
  if (period.kind === "all") return "All time";
  if (period.kind === "month") return monthLabel(period.month);
  return `${fmtDate(period.from)} – ${fmtDate(period.to)}`;
};

// Small-window contextual label: "Dec 2026" instead of the full
// "December 2026" so card text never overflows a narrow window.
const periodShortLabel = (period: Period): string => {
  if (period.kind === "all") return "All time";
  if (period.kind === "month") {
    const d = new Date(`${period.month}-01T00:00:00`);
    return Number.isNaN(d.getTime()) ? period.month
      : d.toLocaleDateString("en-US", { month: "short", year: "numeric" });
  }
  return `${fmtDate(period.from)} – ${fmtDate(period.to)}`;
};

const dayLabel = (date: string): string => {
  if (!date) return "No date";
  const today = new Date();
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  if (date === iso(today)) return "Today";
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (date === iso(yesterday)) return "Yesterday";
  return new Date(`${date}T00:00:00`).toLocaleDateString("en-US", {
    weekday: "short", month: "short", day: "numeric", year: "numeric",
  });
};

export function Ledger({
  state, currentUser, flagsById, view, onViewChange, savedDefault, onMakeDefault, onOpen, onSettle,
  onEdit, onDelete, onDeleteMany, onBulkCategory, onToggleReview, onKeepDuplicate, onAttach, onSaveSplit,
  onSetDefaultAttachment, rowIconMode, savedRowIconMode, onRowIconModeChange,
  onKeepRowIconDefault,
}: {
  state: State;
  currentUser: User;
  /** All flags, computed once in App (badge/detail share it). */
  flagsById: Map<number, Flag[]>;
  view: LedgerView;
  onViewChange: (view: LedgerView) => void;
  savedDefault: string;
  onMakeDefault: (value: string) => void;
  onOpen: (txn: Transaction) => void;
  onSettle: (fromId: number, toId: number, amountCents: number) => void;
  /** Desktop table: detail expands under the row, splits edit inline. */
  onEdit: (txn: Transaction) => void;
  onDelete: (txn: Transaction) => void;
  onDeleteMany: (txns: Transaction[]) => void;
  onBulkCategory: (txns: Transaction[], categoryId: number | null) => Promise<void>;
  onToggleReview: (txn: Transaction) => void;
  onKeepDuplicate: (txn: Transaction) => void;
  onAttach: (
    txn: Transaction, add: AttachmentUpload[], removeId: number | null,
  ) => Promise<void>;
  onSaveSplit: (txn: Transaction, splits: SplitShare[]) => Promise<void>;
  onSetDefaultAttachment: (txn: Transaction, attachmentId: number) => Promise<void>;
  /** Tiny home toggle (phone/tablet): row icon = attachment or category. */
  rowIconMode: RowIconMode;
  savedRowIconMode: RowIconMode;
  onRowIconModeChange: (mode: RowIconMode) => void;
  onKeepRowIconDefault: () => void;
}) {
  const [summaryExpanded, setSummaryExpanded] = useState(false);
  const [settlementExpanded, setSettlementExpanded] = useState(false);
  const [breakdownOpen, setBreakdownOpen] = useState(false);
  const [periodOpen, setPeriodOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);
  // Mobile batch selection: long-press a row to enter, tap rows to
  // toggle, X exits. null = not selecting.
  const [selectedIds, setSelectedIds] = useState<Set<number> | null>(null);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [categorySheetOpen, setCategorySheetOpen] = useState(false);
  const exitSelection = () => {
    setSelectedIds(null);
    setConfirmBulkDelete(false);
    setCategorySheetOpen(false);
  };
  const toggleSelected = (txn: Transaction) => setSelectedIds((prev) => {
    const next = new Set(prev ?? []);
    if (next.has(txn.id)) next.delete(txn.id); else next.add(txn.id);
    return next;
  });
  // Row-icon toggle pill: measured by the shared glide hook, never
  // a hand-computed offset — the shell stretches aria-labelled
  // buttons to a 32px minimum width on touch screens, so any
  // assumed button width puts the pill between the two icons.
  const rowIconGlide = useGlidePill(rowIconMode, "attachment|category");
  const searchExpanded = searchFocused;
  const skeletonSignature = JSON.stringify([
    view.pill, view.flag, view.period,
    { ...view.filters, amountMin: "", amountMax: "" },
    view.grouping, view.sortKey, view.sortDir,
  ]);
  const listPhase = useSkeletonHandoff(skeletonSignature, !ledgerEntered);
  useEffect(() => { ledgerEntered = true; }, []);
  const [toggled, setToggled] = useState<Set<string>>(new Set());
  // Card rail (below desktop): which card is in view, for the dots.
  const cardRailRef = useRef<HTMLDivElement>(null);
  const [activeCard, setActiveCard] = useState(0);
  const scrollToCard = (index: number) => {
    const rail = cardRailRef.current;
    if (!rail) return;
    const card = rail.children[index] as HTMLElement | undefined;
    if (card) rail.scrollTo({ left: card.offsetLeft - rail.offsetLeft, behavior: "smooth" });
  };
  const me = currentUser.id;
  const set = (patch: Partial<LedgerView>) => onViewChange({ ...view, ...patch });
  const setFilters = (filters: LedgerFilters) => set({ filters });

  // Tablet and desktop get the same Excel table (person columns
  // scroll sideways); phone keeps its card list unchanged.
  const isTabletUp = useIsTabletUp();
  const myFlags = useMemo(() => {
    const out = new Map<number, Flag[]>();
    for (const t of state.transactions) {
      const visible = visibleFlags(
        t, flagsById.get(t.id) ?? [], me, currentUser.role === "developer");
      if (visible.length > 0) out.set(t.id, visible);
    }
    return out;
  }, [state.transactions, flagsById, me, currentUser.role]);
  const flaggedIds = useMemo(() => new Set(flagsById.keys()), [flagsById]);
  const isDeveloper = currentUser.role === "developer";
  const net = useMemo(
    () => netBalances(state.transactions, flaggedIds),
    [state.transactions, flaggedIds],
  );
  // Visibility rule: a non-developer only holds their own
  // transactions, so their settlements are pairwise-exact against
  // each person. The developer holds everything and keeps the
  // global fewest-payments simplification between everyone.
  const pairwise = useMemo(
    () => pairwiseBalances(state.transactions, flaggedIds, me),
    [state.transactions, flaggedIds, me],
  );
  const myBalance = isDeveloper
    ? 0
    : [...pairwise.values()].reduce((sum, cents) => sum + cents, 0);
  const settlements = useMemo(
    () => isDeveloper
      ? simplifyDebts(net)
      : pairwiseSettlements(state.transactions, flaggedIds, me),
    [isDeveloper, net, state.transactions, flaggedIds, me],
  );

  // Period stats in one pass, memoised — these used to recompute
  // on every render, including each search keystroke.
  const { periodTxns, mySpend, periodIncome, periodPaid, reviewCount } =
    useMemo(() => {
      const periodTxns = state.transactions.filter((t) => inPeriod(t, view.period));
      let mySpend = 0;
      let periodIncome = 0;
      let periodPaid = 0;
      let reviewCount = 0;
      for (const t of periodTxns) {
        if (t.type === "expense") {
          mySpend += myShare(t, me);
          if (t.paidById === me) periodPaid += t.amountCents;
        } else if (t.type === "income") {
          periodIncome += t.paidById === me ? t.amountCents : myShare(t, me);
        }
        if (myFlags.has(t.id)) reviewCount += 1;
      }
      return { periodTxns, mySpend, periodIncome, periodPaid, reviewCount };
    }, [state.transactions, view.period, me, myFlags]);

  // Search text per transaction, built once per data load —
  // rebuilding it for every row on every keystroke made typing lag.
  const haystacks = useMemo(() => {
    const userName = new Map(state.users.map((u) => [u.id, u.name]));
    const categoryName = new Map(state.categories.map((c) => [c.id, c.name]));
    const methodById = new Map(state.paymentMethods.map((m) => [m.id, m]));
    const out = new Map<number, string>();
    for (const t of state.transactions) {
      const people = [t.paidById, ...t.splits.map((s) => s.userId),
        ...t.items.flatMap((i) => i.assignments.map((a) => a.userId))]
        .map((id) => (id === null ? "" : userName.get(id) ?? "")).join(" ");
      const cats = t.categoryIds
        .map((id) => categoryName.get(id) ?? "").join(" ");
      const method = t.paymentMethodId === null
        ? undefined : methodById.get(t.paymentMethodId);
      out.set(t.id, [
        t.merchant, t.note, t.type, t.source, t.date, fmtDate(t.date),
        String(t.amountCents), fmtCell(t.amountCents),
        fmt(t.amountCents), people, cats,
        method?.label ?? "", method?.last4 ?? "",
        t.items.map((i) => i.name).join(" "),
      ].join(" ").toLowerCase());
    }
    return out;
  }, [state.transactions, state.users, state.categories, state.paymentMethods]);

  const visible = useMemo(() => {
    const f = view.filters;
    const q = view.search.trim().toLowerCase().replace(/[$,]/g, "");
    const rows = state.transactions.filter((t) => {
      if (!inPeriod(t, view.period)) return false;
      if (view.pill === "attention") {
        const flags = myFlags.get(t.id) ?? [];
        if (flags.length === 0) return false;
        if (view.flag && !flags.includes(view.flag)) return false;
      }
      if (f.types.length > 0 && !f.types.includes(t.type)) return false;
      if (f.categoryIds.length > 0
        && !f.categoryIds.some((id) => t.categoryIds.includes(id))) return false;
      if (f.paidByIds.length > 0 && (t.paidById === null || !f.paidByIds.includes(t.paidById))) return false;
      if (f.splitWithIds.length > 0
        && !f.splitWithIds.some((id) => t.splits.some((s) => s.userId === id))) return false;
      if (f.excludeUserIds.length > 0 && (
        (t.paidById !== null && f.excludeUserIds.includes(t.paidById))
        || t.splits.some((s) => f.excludeUserIds.includes(s.userId))
      )) return false;
      if (f.paymentMethodIds.length > 0
        && (t.paymentMethodId === null || !f.paymentMethodIds.includes(t.paymentMethodId))) return false;
      if (f.sources.length > 0 && !f.sources.includes(t.source)) return false;
      if (f.amountMin && t.amountCents < parseMoney(f.amountMin)) return false;
      if (f.amountMax && t.amountCents > parseMoney(f.amountMax)) return false;
      if (f.hasItems && t.items.length === 0) return false;
      if (f.hasAttachment && t.attachments.length === 0) return false;
      if (f.reconcilableOnly) {
        const method = state.paymentMethods.find((m) => m.id === t.paymentMethodId);
        if (!method?.reconcilable) return false;
      }
      if (q && !q.split(/\s+/).every(
        (word) => (haystacks.get(t.id) ?? "").includes(word))) return false;
      return true;
    });
    const dir = view.sortDir === "desc" ? -1 : 1;
    return [...rows].sort((a, b) => {
      let cmp = 0;
      if (view.sortKey === "amount") cmp = a.amountCents - b.amountCents;
      else if (view.sortKey === "merchant") cmp = a.merchant.localeCompare(b.merchant);
      else if (view.sortKey === "added") cmp = a.createdAt.localeCompare(b.createdAt);
      else if (view.sortKey === "sr" || view.sortKey === "id") cmp = a.id - b.id;
      else if (view.sortKey === "tag") {
        const tagOf = (t: Transaction) => state.categories.find(
          (c) => c.id === t.categoryIds[0])?.name ?? "";
        cmp = tagOf(a).localeCompare(tagOf(b));
      } else if (view.sortKey === "paidBy") {
        cmp = (userById(state.users, a.paidById)?.name ?? "")
          .localeCompare(userById(state.users, b.paidById)?.name ?? "");
      } else if (view.sortKey === "method") {
        const methodOf = (t: Transaction) => state.paymentMethods.find(
          (m) => m.id === t.paymentMethodId)?.label ?? "";
        cmp = methodOf(a).localeCompare(methodOf(b));
      }
      else cmp = (a.date || "").localeCompare(b.date || "") || a.id - b.id;
      return cmp * dir;
    });
  }, [state.transactions, state.users, state.categories,
    state.paymentMethods, view, myFlags, me, haystacks]);

  // Split breakdown for the current view/filter: per-person paid,
  // share and net over exactly the visible transactions.
  const breakdown = useMemo(() => {
    const rows = new Map<number, { paid: number; share: number }>();
    const bump = (id: number | null, paid: number, share: number) => {
      if (id === null) return;
      const row = rows.get(id) ?? { paid: 0, share: 0 };
      row.paid += paid;
      row.share += share;
      rows.set(id, row);
    };
    for (const t of visible) {
      if (t.type === "expense") {
        bump(t.paidById, t.amountCents, 0);
        for (const sp of t.splits) bump(sp.userId, 0, sp.amountCents);
      } else if (t.type === "transfer") {
        bump(t.paidById, t.amountCents, 0);
        for (const sp of t.splits) bump(sp.userId, 0, sp.amountCents);
      } else {
        bump(t.paidById, 0, t.amountCents);
      }
    }
    return [...rows.entries()]
      .map(([userId, row]) => ({ userId, ...row, net: row.paid - row.share }))
      .filter((row) => row.paid !== 0 || row.share !== 0)
      .sort((a, b) => b.share - a.share);
  }, [visible]);

  // ---- grouping -----------------------------------------------------------
  interface DayGroup { key: string; label: string; txns: Transaction[] }
  interface MonthGroup { key: string; label: string; days: DayGroup[]; txns: Transaction[] }
  interface WrapGroup {
    key: string; label: string; sub?: string; days: DayGroup[];
    // Yearly only: year → months, and a month opens into its days.
    months?: MonthGroup[]; txns: Transaction[];
  }
  const byDay = (txns: Transaction[]): DayGroup[] => {
    const map = new Map<string, Transaction[]>();
    for (const t of txns) {
      const day = map.get(t.date);
      if (day) day.push(t);
      else map.set(t.date, [t]);
    }
    return [...map.entries()]
      .sort((a, b) => (view.sortDir === "desc" ? b[0].localeCompare(a[0]) : a[0].localeCompare(b[0])))
      .map(([date, dayTxns]) => ({ key: `day-${date}`, label: dayLabel(date), txns: dayTxns }));
  };
  const groups: WrapGroup[] = useMemo(() => {
    if (view.grouping === "day") {
      return [{ key: "all", label: "", days: byDay(visible), txns: visible }];
    }
    if (view.grouping === "category") {
      const map = new Map<string, Transaction[]>();
      for (const t of visible) {
        const primaryId = t.categoryIds[0];
        const name = state.categories.find((c) => c.id === primaryId)?.name
          ?? (t.type === "transfer" ? "Transfers" : "Uncategorised");
        map.set(name, [...(map.get(name) ?? []), t]);
      }
      return [...map.entries()]
        .map(([name, txns]) => ({
          key: `cat-${name}`, label: name, days: byDay(txns), txns,
        }))
        .sort((a, b) => b.txns.length - a.txns.length);
    }
    const byKey = (txns: Transaction[], len: number): Array<[string, Transaction[]]> => {
      const map = new Map<string, Transaction[]>();
      for (const t of txns) {
        const key = t.date ? t.date.slice(0, len) : "No date";
        map.set(key, [...(map.get(key) ?? []), t]);
      }
      return [...map.entries()]
        .sort((a, b) => (view.sortDir === "desc" ? b[0].localeCompare(a[0]) : a[0].localeCompare(b[0])));
    };
    if (view.grouping === "year") {
      // Yearly: group by year, then by month inside the year. Tapping a
      // month opens it grouped by dates (months start closed).
      return byKey(visible, 4).map(([year, txns]) => ({
        key: `year-${year}`,
        label: year,
        days: byDay(txns),
        months: byKey(txns, 7).map(([month, monthTxns]) => ({
          key: `year-${year}-month-${month}`,
          label: month === "No date" ? month : monthLabel(month),
          days: byDay(monthTxns),
          txns: monthTxns,
        })),
        txns,
      }));
    }
    return byKey(visible, 7).map(([key, txns]) => ({
      key: `month-${key}`,
      label: key === "No date" ? key : monthLabel(key),
      days: byDay(txns), txns,
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, view.grouping, view.sortDir, state.categories]);

  const isCollapsed = (key: string, defaultCollapsed: boolean): boolean =>
    toggled.has(key) ? !defaultCollapsed : defaultCollapsed;
  const toggleGroup = (key: string) => setToggled((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  // A day's total from your side: your expense shares and transfers
  // out, minus income and transfers credited to you. Positive reads
  // as a plain amount; a net credit reads +$50.00 in green. The word
  // "yours" never appears.
  const netForMe = (txns: Transaction[]): number => txns.reduce((sum, t) => {
    if (t.type === "expense") return sum + myShare(t, me);
    if (t.type === "income") {
      return sum - (t.paidById === me ? t.amountCents : myShare(t, me));
    }
    if (t.paidById === me) return sum + t.amountCents;
    return sum - (t.splits.find((sp) => sp.userId === me)?.amountCents ?? 0);
  }, 0);
  const netLabel = (txns: Transaction[]) => {
    const net = netForMe(txns);
    return net < 0
      ? <span className="font-semibold text-[var(--success)]">+{fmt(-net)}</span>
      : <span>{fmt(net)}</span>;
  };

  const renderRows = (txns: Transaction[]) => (
    <div className="space-y-2.5 px-2 sm:space-y-3.5 sm:px-0">
      {txns.map((t, i) => (
        // Entrance animation only for the first screenful — animating
        // every row in a long list creates hundreds of layers.
        <div key={t.id} className={i < 10 ? "animate-row-in" : undefined}
          style={i < 10 ? staggerStyle(i) : undefined}>
          <TxnRow state={state} txn={t} currentUserId={me}
            iconMode={rowIconMode}
            selecting={selectedIds !== null}
            selected={selectedIds?.has(t.id) ?? false}
            onLongPress={(txn) => setSelectedIds(new Set([txn.id]))}
            onToggleSelect={toggleSelected}
            flags={myFlags.get(t.id) ?? []} onOpen={onOpen} />
        </div>
      ))}
    </div>
  );
  // `first` = the list's first day, sitting right under the
  // row-icon switch, so it needs less air above it than later days.
  const renderDays = (days: DayGroup[], first = false) => days.map((day, dayIndex) => (
    <section key={day.key} aria-label={day.label}>
      {/* Date headers recede: flat, light, italic — the raised
          transaction cards pop out in front of them. */}
      <h3 className={`animate-row-in mx-2 mb-3 flex items-baseline justify-between px-1.5 sm:mx-0 ${
        first && dayIndex === 0 ? "mt-3" : "mt-7"
      }`}>
        <span className="text-[13px] font-normal text-[var(--dim)] italic">{day.label}</span>
        <span className="money text-[13px] font-normal text-[var(--dim)] italic"
          title="Your share for this day">
          your share {netLabel(day.txns)}
        </span>
      </h3>
      {renderRows(day.txns)}
    </section>
  ));

  // Months inside a year start closed; tapping one opens its dates.
  const renderMonths = (months: MonthGroup[]) => months.map((month) => {
    const collapsed = isCollapsed(month.key, true);
    return (
      <section key={month.key} aria-label={month.label}>
        <button type="button" onClick={() => toggleGroup(month.key)}
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? "Open" : "Close"} ${month.label}, grouped by dates`}
          className="mt-4 flex w-full items-center gap-2.5 rounded-2xl bg-[var(--surface)] px-5 py-4 text-left shadow-sm transition active:scale-[0.99]">
          <span className="flex-1 text-[13px] font-normal text-[var(--dim)] italic">
            {month.label}
            <span className="ml-2">{month.txns.length}</span>
          </span>
          <span className="money text-[13px] font-normal text-[var(--dim)] italic">
            {netLabel(month.txns)}
          </span>
          <ChevronDown size={17}
            className={`text-[var(--dim)] transition-transform duration-300 ${collapsed ? "-rotate-90" : ""}`} />
        </button>
        <Collapse open={!collapsed}><div className="px-0.5">{renderDays(month.days)}</div></Collapse>
      </section>
    );
  });

  // ---- default-view prompt -------------------------------------------------
  const savedView = parseView(savedDefault);
  const reference = savedView ?? baselineView();
  const isDirty = serializeView(view) !== serializeView(reference);
  const makeDefault = () => {
    // Making the plain baseline the default clears any saved default.
    onMakeDefault(serializeView(view) === serializeView(baselineView())
      ? "" : serializeView(view));
  };

  const filterCount = activeFilterCount(view);
  // Split breakdown is always the third widget card (tablet/desktop
  // always visible; phone swipe trio). A filter/search applied on
  // phone brings it into view automatically — the Review pill alone
  // does not move the rail.
  const isFiltered = filterCount > 0 || view.search.trim() !== "";
  // Only two pills: All and Review.
  const pills: Array<{ value: Pill; label: string; ariaLabel: string }> = [
    { value: "all", label: "All", ariaLabel: "All transactions" },
    {
      value: "attention", label: "Review",
      ariaLabel: reviewCount > 0
        ? `Review, ${reviewCount} transactions` : "Review",
    },
  ];
  const presentFlags = (Object.keys(FLAG_LABELS) as Flag[])
    .filter((f) => [...myFlags.values()].some((v) => v.includes(f)));

  // Removable chips for each active constraint.
  const activeChips: Array<{ label: string; clear: () => void }> = [];
  const f = view.filters;
  const nameOf = (id: number) => userById(state.users, id)?.name ?? "?";
  f.types.forEach((type) => activeChips.push({
    label: type, clear: () => setFilters({ ...f, types: f.types.filter((x) => x !== type) }),
  }));
  f.categoryIds.forEach((id) => activeChips.push({
    label: state.categories.find((c) => c.id === id)?.name ?? "Category",
    clear: () => setFilters({ ...f, categoryIds: f.categoryIds.filter((x) => x !== id) }),
  }));
  f.paidByIds.forEach((id) => activeChips.push({
    label: `Paid by ${nameOf(id)}`,
    clear: () => setFilters({ ...f, paidByIds: f.paidByIds.filter((x) => x !== id) }),
  }));
  f.splitWithIds.forEach((id) => activeChips.push({
    label: `Split with ${nameOf(id)}`,
    clear: () => setFilters({ ...f, splitWithIds: f.splitWithIds.filter((x) => x !== id) }),
  }));
  f.excludeUserIds.forEach((id) => activeChips.push({
    label: `Excluding ${nameOf(id)}`,
    clear: () => setFilters({ ...f, excludeUserIds: f.excludeUserIds.filter((x) => x !== id) }),
  }));
  f.paymentMethodIds.forEach((id) => activeChips.push({
    label: state.paymentMethods.find((m) => m.id === id)?.label ?? "Card",
    clear: () => setFilters({ ...f, paymentMethodIds: f.paymentMethodIds.filter((x) => x !== id) }),
  }));
  f.sources.forEach((source) => activeChips.push({
    label: `via ${source}`,
    clear: () => setFilters({ ...f, sources: f.sources.filter((x) => x !== source) }),
  }));
  // Amount is Min–Max only: one chip for the range, never separate
  // individual-amount chips.
  if (f.amountMin || f.amountMax) activeChips.push({
    label: f.amountMin && f.amountMax
      ? `$${f.amountMin} – $${f.amountMax}`
      : f.amountMin ? `Min $${f.amountMin}` : `Max $${f.amountMax}`,
    clear: () => setFilters({ ...f, amountMin: "", amountMax: "" }),
  });
  if (f.hasItems) activeChips.push({ label: "Itemised", clear: () => setFilters({ ...f, hasItems: false }) });
  if (f.hasAttachment) activeChips.push({ label: "With attachment", clear: () => setFilters({ ...f, hasAttachment: false }) });
  if (f.reconcilableOnly) activeChips.push({ label: "Reconcilable", clear: () => setFilters({ ...f, reconcilableOnly: false }) });
  if (view.sortKey !== "date" || view.sortDir !== "desc") {
    activeChips.push({
      label: `Sorted by ${view.sortKey} ${view.sortDir === "desc" ? "↓" : "↑"}`,
      clear: () => set({ sortKey: "date", sortDir: "desc" }),
    });
  }

  // Collapsed cards are summarised only — per-person lines and
  // Settle buttons appear when the card is expanded.


  // When a filter is applied, the Split breakdown opens itself so
  // the filtered split is right there — no hunting, no sideways
  // scrolling. Clearing the filter leaves it as the user left it.
  const filterWasApplied = useRef(false);
  useEffect(() => {
    if (isFiltered && !filterWasApplied.current) {
      setBreakdownOpen(true);
      // Bring the third card into view on the rail (desktop already
      // shows it, so only scroll below the lg breakpoint).
      if (window.innerWidth < 1024) scrollToCard(2);
    }
    filterWasApplied.current = isFiltered;
  }, [isFiltered]);

  // Below desktop the cards are a sideways rail: each card is the
  // full rail width and snaps, so only Summary shows at first and
  // Debt Settlement / Split breakdown appear only after scrolling.
  // Desktop: three across. Same collapsed height everywhere.
  const cardClass = (_expanded: boolean) =>
    "flex min-h-[208px] w-full shrink-0 snap-start flex-col overflow-hidden rounded-[26px] bg-[var(--ink-card)] px-5 py-5 text-[var(--on-ink)] transition-[min-height] duration-500 sm:min-h-[232px] sm:rounded-[30px] sm:px-6 sm:py-5 lg:w-auto lg:shrink";
  const cardHandle = (
    expanded: boolean, toggle: () => void, label: string, expandText: string,
  ) => (
    <button type="button" aria-expanded={expanded}
      aria-label={expanded ? `Collapse ${label}` : `Expand ${label}`}
      onClick={toggle}
      className="mt-auto flex w-full shrink-0 items-center justify-center gap-1 pt-2.5 text-[13px] font-bold opacity-80 transition active:scale-[0.98]">
      <span key={expanded ? "less" : "more"} className="animate-chip-in inline-block">
        {expanded ? "Show less" : expandText}
      </span>
      <ChevronDown size={15} aria-hidden
        className={`transition-transform duration-300 ${expanded ? "rotate-180" : ""}`} />
    </button>
  );
  // Developer: everyone's global net. Anyone else: each person's
  // position against you only (their other transactions are not
  // yours to see), plus your own total — still summing to zero.
  const balanceRows = isDeveloper
    ? [...net.entries()].filter(([, cents]) => cents !== 0)
      .sort((a, b) => b[1] - a[1])
    : [
      ...(myBalance !== 0 ? [[me, myBalance] as [number, number]] : []),
      ...[...pairwise.entries()]
        .filter(([, cents]) => cents !== 0)
        .map(([userId, cents]) => [userId, -cents] as [number, number]),
    ].sort((a, b) => b[1] - a[1]);

  // Row-icon switch (phone/tablet): tiny, unlabeled, sitting right
  // on top of the rows' image column — centred over the 48px icon
  // (card border + px-5/px-6 padding puts its centre 45px/49px in;
  // the 54px switch starts 18px/22px in). The pin exists only while
  // the switch is away from the saved default: it springs in beside
  // the switch, and springs back out when pinned or switched back.
  const pinVisible = rowIconMode !== savedRowIconMode;
  const rowIconSwitch = (
    <div className="mt-4 flex items-center md:hidden">
      <span role="group" aria-label="Row icon"
        ref={rowIconGlide.wrapRef as React.RefObject<HTMLSpanElement>}
        className="relative ml-[26px] flex items-center gap-0.5 rounded-full bg-[var(--surface)] p-0.5 shadow-sm sm:ml-[22px]">
        {/* #4 glide pill behind the row-icon toggle too — sized and
            positioned from the measured button, so it always sits
            exactly behind the selected icon. min-w-0 on the buttons
            (and the pin) defeats the shell's 32px minimum width for
            aria-labelled buttons, which stretched these 24px
            circles into ovals and pushed the tag icon out from
            under the pill. */}
        {rowIconGlide.pill && (
          <span aria-hidden className="absolute rounded-full bg-[var(--text)]"
            style={rowIconGlide.pillStyle()} />
        )}
        <button type="button" aria-label="Show attachment as row icon"
          ref={rowIconGlide.register("attachment")}
          aria-pressed={rowIconMode === "attachment"}
          onClick={() => onRowIconModeChange("attachment")}
          className={`relative z-10 grid h-6 min-h-6 w-6 min-w-0 place-items-center rounded-full transition active:scale-90 ${
            rowIconMode === "attachment" ? "text-[var(--bg)]" : "text-[var(--dim)]"
          }`}>
          <span className={rowIconMode === "attachment" ? "animate-icon-pop grid place-items-center" : "grid place-items-center"}>
            <ImageIcon size={13} />
          </span>
        </button>
        <button type="button" aria-label="Show category icon as row icon"
          ref={rowIconGlide.register("category")}
          aria-pressed={rowIconMode === "category"}
          onClick={() => onRowIconModeChange("category")}
          className={`relative z-10 grid h-6 min-h-6 w-6 min-w-0 place-items-center rounded-full transition active:scale-90 ${
            rowIconMode === "category" ? "text-[var(--bg)]" : "text-[var(--dim)]"
          }`}>
          <span className={rowIconMode === "category" ? "animate-icon-pop grid place-items-center" : "grid place-items-center"}>
            <Tag size={13} />
          </span>
        </button>
      </span>
      {/* Reserved slot: the pin fades/scales in place instead of
          expanding its width and clipping itself mid-animation. */}
      <span aria-hidden={!pinVisible} inert={!pinVisible}
        className={`pin-reveal ml-1.5 flex w-6 shrink-0 ${
          pinVisible
            ? "scale-100 opacity-100"
            : "pointer-events-none scale-50 opacity-0"
        }`}>
        <button type="button" aria-label="Keep as default"
          onClick={onKeepRowIconDefault}
          className="grid h-6 min-h-6 w-6 min-w-0 shrink-0 place-items-center rounded-full bg-[var(--accent)] text-white transition active:scale-90">
          <Pin size={12} />
        </button>
      </span>
    </div>
  );

  return (
    <div className={`${PAGE_FRAME} pt-5 pb-36 lg:pb-20`}>
      {/* All / Review pills above the widget cards — tab pill glide */}
      <div className="lg:max-w-md">
        <Segmented tone="bar" label="Ledger filter"
          value={view.pill}
          onChange={(pill) => set({ pill, flag: pill === "attention" ? view.flag : null })}
          options={pills.map((pill) => ({
            value: pill.value, label: pill.label, ariaLabel: pill.ariaLabel,
            badge: pill.value === "attention" ? reviewCount : undefined,
          }))} />
      </div>
      {/* Widget cards: below desktop, a snap rail showing one card
          at a time — the other two only after scrolling sideways.
          Desktop: three across. */}
      <div
        ref={cardRailRef}
        aria-label="Summary, debt settlement and split breakdown cards"
        onScroll={(e) => {
          const rail = e.currentTarget;
          const index = Math.min(2, Math.max(0,
            Math.round(rail.scrollLeft / Math.max(1, rail.clientWidth))));
          // Only re-render when the card actually changes — a
          // setState per scroll event re-rendered the whole list.
          if (index !== activeCard) setActiveCard(index);
        }}
        className="mt-4 flex snap-x snap-mandatory items-start gap-3.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:gap-4 lg:grid lg:snap-none lg:grid-cols-3 lg:overflow-visible"
      >
        <section aria-label="Summary" className={cardClass(summaryExpanded)}>
          <p className="font-display text-sm font-extrabold tracking-wide uppercase opacity-70">
Summary
          </p>
          <div className="mt-4 flex items-center gap-2">
            {view.period.kind === "month" && (
              <button type="button" aria-label="Previous month"
                onClick={() => set({ period: { kind: "month", month: shiftMonth((view.period as { month: string }).month, -1) } })}
                className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-white/10 transition active:scale-95">
                <ChevronLeft size={16} />
              </button>
            )}
            <button type="button" onClick={() => setPeriodOpen(true)}
              aria-label={`Period: ${periodLabel(view.period)}. Tap to change month, year or date range`}
              className="flex min-w-0 items-center gap-1.5 rounded-full bg-white/10 px-3 py-1.5 text-sm font-bold whitespace-nowrap transition active:scale-95">
              <CalendarDays size={15} className="shrink-0" />
              <span key={periodLabel(view.period)} className="animate-pop-in inline-block">
                <span className="sm:hidden">{periodShortLabel(view.period)}</span>
                <span className="hidden sm:inline">{periodLabel(view.period)}</span>
              </span>
              <ChevronDown size={14} className="shrink-0 opacity-70" />
            </button>
            {view.period.kind === "month" && (
              <button type="button" aria-label="Next month"
                onClick={() => set({ period: { kind: "month", month: shiftMonth((view.period as { month: string }).month, 1) } })}
                className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-white/10 transition active:scale-95">
                <ChevronRight size={16} />
              </button>
            )}
          </div>
          <p className="font-display mt-3.5 truncate text-[34px] leading-[1.15] font-extrabold tracking-tight sm:mt-4 sm:text-5xl">
            <AnimatedMoney cents={mySpend} format={fmt} />
          </p>
          <p className="mt-1.5 text-[13px] font-semibold opacity-70">Your share of spending</p>
          <Collapse open={summaryExpanded}>
            <dl className="mt-5 space-y-2.5 border-t border-white/10 pt-4 text-sm">
              {([
                ["Paid by you", fmt(periodPaid)],
                ["Income", `+${fmt(periodIncome)}`],
                ["Entries", String(periodTxns.length)],
                ["Review", String(reviewCount)],
              ] as Array<[string, string]>).map(([label, value]) => (
                <div key={label} className="flex items-center justify-between gap-3">
                  <dt className="font-semibold opacity-70">{label}</dt>
                  <dd className="money font-display font-extrabold">{value}</dd>
                </div>
              ))}
            </dl>
          </Collapse>
          {cardHandle(summaryExpanded, () => setSummaryExpanded((v) => !v),
            "summary", "Show all")}
        </section>

        <section aria-label="Debt Settlement" className={cardClass(settlementExpanded)}>
          <div className="flex items-center justify-between gap-3">
            <p className="font-display text-sm font-extrabold tracking-wide uppercase opacity-70">
              Debt Settlement
            </p>
            <span className={`rounded-full px-2.5 py-1.5 text-[13px] font-bold whitespace-nowrap sm:px-3 sm:text-sm ${
              myBalance >= 0 ? "bg-white/10" : "bg-[var(--flag-border)] text-[#451a03]"
            }`}>
              <span>You </span>
              <AnimatedMoney cents={myBalance}
                format={(c) => (c >= 0 ? `+${fmt(c)}` : `−${fmt(-c)}`)} />
            </span>
          </div>
          {settlements.length === 0 ? (
            <p className="flex flex-1 items-center gap-2 font-display text-xl font-bold">
              <Check className="shrink-0 text-[var(--success)]" />
              You're all settled up
            </p>
          ) : (
            <>
            <Collapse open={!settlementExpanded}>
            <div className="mt-4 sm:mt-5">
              <p className="font-display text-[34px] leading-[1.15] font-extrabold tracking-tight sm:text-5xl">
                <AnimatedMoney cents={myBalance}
                  format={(c) => (c >= 0 ? `+${fmt(c)}` : `−${fmt(-c)}`)} />
              </p>
              <p className="mt-2.5 text-xs font-semibold opacity-70 sm:text-sm">
                {settlements.length} transaction{settlements.length === 1 ? "" : "s"} to settle
              </p>
            </div>
            </Collapse>
            <Collapse open={settlementExpanded}>
            <ul className="mt-3.5 space-y-2">
              {settlements.map((s, si) => {
                const from = userById(state.users, s.fromId);
                const to = userById(state.users, s.toId);
                return (
                  <li key={`${s.fromId}-${s.toId}`} style={staggerStyle(si)}
                    className="animate-row-in flex items-center gap-1.5 rounded-2xl bg-white/15 px-2.5 py-1.5 ring-1 ring-[var(--accent)] sm:gap-2 sm:px-3">
                    <Avatar user={from} size={22} />
                    <span className="min-w-0 truncate text-sm font-semibold">{s.fromId === me ? "You" : from?.name}</span>
                    <ArrowRight size={13} className="shrink-0 opacity-60" />
                    <Avatar user={to} size={22} />
                    <span className="min-w-0 truncate text-sm font-semibold">{s.toId === me ? "You" : to?.name}</span>
                    <AnimatedMoney cents={s.amountCents} format={fmt} className="ml-auto shrink-0 font-display text-sm font-bold" />
                    <button type="button"
                      aria-label={`Settle ${from?.name} to ${to?.name} ${fmt(s.amountCents)}`}
                      onClick={() => onSettle(s.fromId, s.toId, s.amountCents)}
                      className="h-8 min-h-8 shrink-0 rounded-full bg-[var(--accent)] px-2 py-1 text-[12px] font-bold whitespace-nowrap text-white transition active:scale-95 sm:px-2.5 sm:text-[13px]">
                      Settle
                    </button>
                  </li>
                );
              })}
            </ul>
            {balanceRows.length > 0 && (
            <ul className="mt-4 space-y-2.5 border-t border-white/10 pt-4">
              {balanceRows.map(([userId, cents]) => {
                const person = userById(state.users, userId);
                return (
                  <li key={userId} className="flex items-center gap-2 text-sm">
                    <Avatar user={person} size={22} />
                    <span className="min-w-0 flex-1 truncate font-semibold">
                      {userId === me ? "You" : person?.name ?? "?"}
                    </span>
                    <span className={`money font-display font-extrabold ${
                      cents >= 0 ? "text-[var(--success)]" : "text-[var(--flag-border)]"}`}>
                      {cents >= 0 ? "+" : "−"}{fmt(Math.abs(cents))}
                    </span>
                  </li>
                );
              })}
            </ul>
            )}
            </Collapse>
            </>
          )}
          {cardHandle(settlementExpanded, () => setSettlementExpanded((v) => !v),
            "debt settlement",
            "Show all")}
        </section>

        <section aria-label="Split breakdown"
          className={cardClass(breakdownOpen)}>
          <div className="flex items-center justify-between gap-3">
            <p className="font-display text-sm font-extrabold tracking-wide uppercase opacity-70">
              Split breakdown
            </p>
            <span className="rounded-full bg-white/10 px-2.5 py-1.5 text-[13px] font-bold whitespace-nowrap sm:px-3 sm:text-sm">
              <span key={visible.length} className="animate-pop-in inline-block">{visible.length}</span>
              {" "}{visible.length === 1 ? "entry" : "entries"}
            </span>
          </div>
          <Collapse open={breakdownOpen}>
            <div className="mt-4">
              <div className="grid grid-cols-[1fr_auto_auto_auto] items-center gap-x-2 text-[11px] font-bold tracking-wide uppercase opacity-60 sm:gap-x-3">
                <span>Person</span><span className="text-right">Paid</span>
                <span className="text-right">Share</span><span className="text-right">Net</span>
              </div>
              {breakdown.map((row) => {
                const person = userById(state.users, row.userId);
                return (
                  <div key={row.userId}
                    className="grid grid-cols-[1fr_auto_auto_auto] items-center gap-x-2.5 border-t border-white/10 py-2.5 sm:gap-x-3.5">
                    <span className="flex min-w-0 items-center gap-2">
                      <Avatar user={person} size={24} />
                      <span className="truncate text-sm font-bold">
                        {row.userId === me ? "You" : person?.name ?? "?"}
                      </span>
                    </span>
                    <AnimatedMoney cents={row.paid} format={fmt} className="text-right text-[13px] font-semibold sm:text-sm" />
                    <AnimatedMoney cents={row.share} format={fmt} className="text-right text-[13px] font-semibold sm:text-sm" />
                    <span className={`money text-right text-[13px] font-extrabold sm:text-sm ${
                      row.net >= 0 ? "text-[var(--success)]" : "text-[var(--flag-border)]"
                    }`}>
                      {row.net >= 0 ? "+" : "−"}{fmt(Math.abs(row.net))}
                    </span>
                  </div>
                );
              })}
              {breakdown.length === 0 && (
                <p className="money border-t border-white/10 py-2 font-display text-lg font-extrabold">
                  {fmt(0)}
                </p>
              )}
            </div>
          </Collapse>
          <Collapse open={!breakdownOpen}>
            <div className="mt-4 sm:mt-5">
              <p className="flex min-w-0 items-center gap-2.5">
                <span className="flex shrink-0 -space-x-1.5">
                  {breakdown.slice(0, 6).map((row) => (
                    <span key={row.userId} className="rounded-full ring-2 ring-[var(--ink-card)]">
                      <Avatar user={userById(state.users, row.userId)} size={26} />
                    </span>
                  ))}
                </span>
                <AnimatedMoney cents={breakdown.reduce((sum, r) => sum + r.share, 0)}
                  format={fmt}
                  className="truncate font-display text-[22px] leading-[1.15] font-extrabold sm:text-2xl" />
              </p>
              <p className="mt-2.5 text-xs font-semibold opacity-70 sm:text-sm">
                Total share · {breakdown.length} {breakdown.length === 1 ? "person" : "people"}
              </p>
            </div>
          </Collapse>
          {cardHandle(breakdownOpen, () => setBreakdownOpen((v) => !v),
            "split breakdown",
            "Show all")}
        </section>
      </div>
      {/* Rail dots: which card is showing; tap to scroll to it.
          Desktop shows all three cards, so no dots there. */}
      <div className="mt-3 flex items-center justify-center gap-1.5 lg:hidden"
        role="tablist" aria-label="Widget cards">
        {["Summary", "Debt Settlement", "Split breakdown"].map((label, index) => (
          <button key={label} type="button" role="tab"
            aria-label={`Show ${label} card`} aria-selected={activeCard === index}
            onClick={() => scrollToCard(index)}
            className="grid h-6 min-h-6 w-6 min-w-0 place-items-center">
            <span aria-hidden className={`rounded-full transition-all duration-300 ${
              activeCard === index
                ? "h-2 w-6 bg-[var(--accent)]"
                : "h-2 w-2 bg-[var(--border)]"
            }`} />
          </button>
        ))}
      </div>
      {/* #8 Expanding search: at rest it shares the row with
          Filters; on focus it grows to the full row (taller,
          rounder corners settle, icon wakes, clear pops in) while
          Filters smoothly makes room and fades. Blur reverses the
          exact same motion. */}
      <div className="mt-4 flex items-center gap-2.5">
        <div data-keep-focus data-focused={searchFocused} data-expanded={searchExpanded}
          style={{
            height: searchExpanded ? 54 : 44,
            borderRadius: searchExpanded ? 20 : 999,
          }}
          className={`${searchWrapClass} relative min-w-0 flex-1`}>
          <Search size={18} className="shrink-0 text-[var(--field-placeholder)]" />
          <input aria-label="Search merchant, amount, person, category, anything"
            placeholder="Search"
            className={searchInputClass}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            value={view.search} onChange={(e) => set({ search: e.target.value })} />
          <span aria-hidden
            className="absolute right-4 bottom-1.5 left-4 h-[2.5px] origin-left rounded-full bg-[var(--accent)] transition-transform duration-500"
            style={{ transform: searchExpanded ? "scaleX(1)" : "scaleX(0)" }} />
          {view.search && (
            <button type="button" aria-label="Clear search"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => set({ search: "" })}
              className="animate-pop-in grid h-7 min-h-7 w-7 min-w-0 shrink-0 place-items-center rounded-full bg-[var(--surface-2)] text-[var(--field-label)] transition active:scale-90">
              <X size={14} />
            </button>
          )}
        </div>
        <span aria-hidden={searchExpanded} inert={searchExpanded}
          className={`search-sibling shrink-0 ${
            searchExpanded ? "-ml-2.5 max-w-0 scale-75 opacity-0" : "max-w-[190px] scale-100 opacity-100"
          }`}>
        <button type="button" onClick={() => setFiltersOpen((v) => !v)}
          aria-expanded={filtersOpen}
          aria-label={`Filters and sorting${filterCount > 0 ? `, ${filterCount} active` : ""}`}
          className={`relative flex shrink-0 items-center gap-1.5 rounded-full px-3 py-3 font-display text-sm font-bold whitespace-nowrap shadow-sm transition active:scale-95 sm:px-4 ${
            filterCount > 0 ? "bg-[var(--text)] text-[var(--bg)]" : "bg-[var(--surface)] text-[var(--text)]"
          }`}>
          <ListFilter size={17} /> <span className="hidden sm:inline">Filters</span>
          {filterCount > 0 && (
            <span key={filterCount} className="animate-pop-in grid h-5 min-w-5 place-items-center rounded-full bg-[var(--accent)] px-1 text-[11px] font-extrabold text-white">
              {filterCount}
            </span>
          )}
        </button>
        </span>
      </div>

      {/* Review flag filters live below Search, never above the
          widget cards — switching to Review must not push the
          widgets down from their fixed position. */}
      {view.pill === "attention" && presentFlags.length > 0 && (
        <div className="mt-3.5 flex flex-wrap gap-2" role="tablist" aria-label="Flag type">
          <Chip active={view.flag === null} onClick={() => set({ flag: null })}>All flags</Chip>
          {presentFlags.map((flag) => (
            <Chip key={flag} active={view.flag === flag} onClick={() => set({ flag })}>
              {FLAG_LABELS[flag]}
            </Chip>
          ))}
        </div>
      )}

      {/* Daily / Monthly / Yearly / Category grouping is NOT shown on the
          home screen — it lives in the Filters sheet ("Group by"), and a
          non-daily grouping counts on the Filters badge. */}

      {activeChips.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {activeChips.map((chip, ci) => (
            <button key={chip.label} type="button" onClick={chip.clear}
              aria-label={`Remove filter ${chip.label}`} style={staggerStyle(ci)}
              className="animate-chip-in flex items-center gap-1.5 rounded-full bg-[var(--text)] px-3 py-1.5 text-xs font-semibold text-[var(--bg)] transition active:scale-95">
              {chip.label} <X size={12} />
            </button>
          ))}
          <button type="button"
            onClick={() => set({ filters: emptyFilters(), sortKey: "date", sortDir: "desc" })}
            className="px-2 py-1 text-xs font-bold text-[var(--accent)]">
            Clear all
          </button>
        </div>
      )}

      {isDirty && (
        <div className="animate-toast-in mt-4 flex items-center gap-2.5 rounded-2xl bg-[var(--surface)] px-4 py-3 shadow-sm">
          <p className="flex-1 text-[13px] font-semibold text-[var(--dim)]">
            Default view
          </p>
          <button type="button" onClick={() => onViewChange(reference)}
            className="flex items-center gap-1 rounded-full bg-[var(--surface-2)] px-3 py-1.5 text-[13px] font-bold text-[var(--text)] transition active:scale-95">
            <RotateCcw size={13} /> Reset
          </button>
          <button type="button" onClick={makeDefault}
            className="flex items-center gap-1 rounded-full bg-[var(--accent)] px-3 py-1.5 text-[13px] font-bold text-white transition active:scale-95">
            <Pin size={13} /> Make default
          </button>
        </div>
      )}

      {/* The list — cards on phone/tablet, table on desktop.
          Desktop filters sit beside the table (Amazon structure);
          phone/tablet they are the full-screen/drawer sheet. */}
      <div className="lg:flex lg:items-start lg:gap-6">
        {filtersOpen && (
          <FilterSheet state={state} view={view} baseTxns={periodTxns}
            flagsById={myFlags}
            onClose={() => setFiltersOpen(false)}
            onApply={onViewChange} />
        )}
        <div className="min-w-0 flex-1">
      {/* On top of the image column, above the rows — and still
          there when the list is empty or skeletonising. */}
      {rowIconSwitch}
      {listPhase === "skeleton" ? (
        <div className="mt-3 lg:mt-7">
          <SkeletonRows count={Math.min(5, Math.max(3, visible.length || 4))} />
        </div>
      ) : visible.length === 0 ? (
        <div className="mt-3">
          <EmptyState title={view.pill === "attention" ? "All clear" : "No Transactions"} />
        </div>
      ) : isTabletUp ? (
          <LedgerTable
            state={state} currentUser={currentUser} txns={visible}
            flagsById={myFlags}
            sortKey={view.sortKey} sortDir={view.sortDir}
            onSort={(key) => set(view.sortKey === key
              ? { sortDir: view.sortDir === "desc" ? "asc" : "desc" }
              : { sortKey: key, sortDir: key === "date" || key === "amount" ? "desc" : "asc" })}
            amountMin={view.filters.amountMin} amountMax={view.filters.amountMax}
            onAmountRange={(amountMin, amountMax) =>
              setFilters({ ...view.filters, amountMin, amountMax })}
            onEdit={onEdit} onDelete={onDelete} onDeleteMany={onDeleteMany}
            onToggleReview={onToggleReview} onKeepDuplicate={onKeepDuplicate}
            onAttach={onAttach} onSettle={onSettle} onSaveSplit={onSaveSplit}
            onSetDefaultAttachment={onSetDefaultAttachment}
            selectedIds={selectedIds}
            onSelectedIdsChange={setSelectedIds}
          />
      ) : (
          <div>
            {view.grouping === "day" ? renderDays(groups[0]?.days ?? [], true) : (
        groups.map((group, index) => {
          const defaultCollapsed = view.grouping === "category" ? false : index > 0;
          const collapsed = isCollapsed(group.key, defaultCollapsed);
          const category = view.grouping === "category"
            ? state.categories.find((c) => c.name === group.label) : undefined;
          return (
            <section key={group.key} aria-label={group.label}>
              <button type="button" onClick={() => toggleGroup(group.key)}
                aria-expanded={!collapsed}
                aria-label={`${collapsed ? "Expand" : "Collapse"} ${group.label}`}
                className={`${index === 0 ? "mt-3" : "mt-8"} flex w-full items-center gap-3 px-1 text-left`}>
                {category && <CategoryIcon icon={category.icon} color={category.color} size={34} />}
                <span className="font-display flex-1 text-base font-bold text-[var(--text)]">
                  {group.label}
                  <span className="ml-2 text-sm font-semibold text-[var(--dim)]">
                    {group.txns.length}
                  </span>
                </span>
                <span className="money text-[13px] font-normal text-[var(--dim)] italic">
                  {netLabel(group.txns)}
                </span>
                <ChevronDown size={18}
                  className={`text-[var(--dim)] transition-transform duration-300 ${collapsed ? "-rotate-90" : ""}`} />
              </button>
              <Collapse open={!collapsed}>
                <div>
                  {group.months ? renderMonths(group.months) : renderDays(group.days)}
                </div>
              </Collapse>
            </section>
          );
        }))}
          </div>
      )}
        </div>
      </div>

      {selectedIds !== null && (
        <div className="fixed inset-x-0 top-3 z-40 px-5 pt-safe md:hidden">
          <div className="animate-toast-in mx-auto flex max-w-2xl items-center gap-2 rounded-full bg-[var(--text)] py-2 pr-2 pl-3 text-[var(--bg)] shadow-[0_10px_28px_rgba(22,19,15,0.28)]">
            <button type="button" aria-label="Exit selection" onClick={exitSelection}
              className="grid h-9 min-h-9 w-9 min-w-0 shrink-0 place-items-center rounded-full bg-white/10 transition active:scale-90">
              <X size={17} />
            </button>
            <span key={selectedIds.size} className="animate-pop-in shrink-0 text-sm font-bold">
              {selectedIds.size}
            </span>
            <span className="min-w-0 flex-1" />
            {confirmBulkDelete ? (
              <>
                <HoldToConfirm
                  ariaLabel={`Delete ${selectedIds.size} transactions`}
                  onConfirm={() => {
                    onDeleteMany(visible.filter((t) => selectedIds.has(t.id)));
                    exitSelection();
                  }}
                  className="shrink-0 rounded-full bg-[var(--danger)] px-3.5 py-2 text-[13px] font-bold whitespace-nowrap text-white">
                  Hold to delete {selectedIds.size}
                </HoldToConfirm>
                <button type="button" onClick={() => setConfirmBulkDelete(false)}
                  className="shrink-0 rounded-full bg-white/10 px-3 py-2 text-[13px] font-bold transition active:scale-95">
                  Cancel
                </button>
              </>
            ) : (
              <>
                <button type="button" aria-label="Select all"
                  onClick={() => setSelectedIds(new Set(visible.map((t) => t.id)))}
                  className="grid h-9 min-h-9 w-9 min-w-0 shrink-0 place-items-center rounded-full bg-white/10 transition active:scale-90">
                  <CheckCheck size={17} />
                </button>
                <button type="button" aria-label="Category"
                  disabled={selectedIds.size === 0}
                  onClick={() => setCategorySheetOpen(true)}
                  className="flex shrink-0 items-center gap-1.5 rounded-full bg-white/10 px-3.5 py-2 text-[13px] font-bold transition active:scale-95 disabled:opacity-40">
                  <Tag size={14} /> Category
                </button>
                <button type="button" aria-label="Delete selected"
                  disabled={selectedIds.size === 0}
                  onClick={() => setConfirmBulkDelete(true)}
                  className="flex shrink-0 items-center gap-1.5 rounded-full bg-white/10 px-3.5 py-2 text-[13px] font-bold text-[var(--danger)] transition active:scale-95 disabled:opacity-40">
                  <Trash2 size={14} /> Delete
                </button>
              </>
            )}
          </div>
        </div>
      )}
      {categorySheetOpen && selectedIds !== null && (
        <Sheet title="Category" fit onClose={() => setCategorySheetOpen(false)}>
          <div className="flex flex-wrap gap-2">
            <Chip onClick={() => {
              void onBulkCategory(
                visible.filter((t) => selectedIds.has(t.id)), null);
              exitSelection();
            }}>None</Chip>
            {state.categories.map((category) => (
              <Chip key={category.id} onClick={() => {
                void onBulkCategory(
                  visible.filter((t) => selectedIds.has(t.id)), category.id);
                exitSelection();
              }}>
                <CategoryIcon icon={category.icon} color={category.color} size={20} />
                {category.name}
              </Chip>
            ))}
          </div>
        </Sheet>
      )}

      {periodOpen && (
        <PeriodSheet period={view.period}
          onClose={() => setPeriodOpen(false)}
          onPick={(period) => { set({ period }); setPeriodOpen(false); }} />
      )}
    </div>
  );
}

