// Desktop Ledger table — his structure exactly: select checkbox,
// Sr., Date, Merchant, Tag pill, Amount, Paid By, Method, then one
// column per person in the splits (initials avatar + first name;
// cell = inclusion checkbox + editable share amount), a + column to
// add a person, and an expand chevron at the row end. No Unique ID
// column. A Columns dropdown (above the table, right) picks which
// columns show — fixed columns and people alike — and the choice is
// remembered on this device.
// Clicking a row/chevron expands the transaction detail directly
// below that row (accordion, expand-on-bottom) — never a popup here.
// Amount Min–Max sits above the table right (Min and Max only — no
// preset/individual amounts); the totals row puts each individual
// amount right below its own column; pagination footer below.
// Merchant is narrow and word-wraps, columns are compact so as much
// of the table as possible is visible; horizontal scrolling freezes
// Date, Merchant, Amount and Paid By (sticky left, in that order;
// widths 104/120/96/80px — Date roomy, Paid By short — offsets are
// recomputed from whichever frozen columns are visible).
import { Fragment, useMemo, useState } from "react";
import {
  ArrowDown, ArrowUp, ArrowUpDown, ChevronDown, ChevronLeft,
  ChevronRight, Columns3, Paperclip, Plus, Trash2,
} from "lucide-react";
import { splitPeople, type State, type Transaction, type User } from "../lib/types";
import { duplicatePartners, FLAG_LABELS, type Flag } from "../lib/flags";
import { evenSplit, fmt, fmtCell, parseMoney, userById } from "../lib/money";
import { fmtDate } from "../lib/parse";
import type { SortKey } from "../lib/ledgerView";
import {
  Avatar, Chip, focusFieldControl, useAutoVanish,
} from "./ui";
import { AnimatedMoney, HoldToConfirm, staggerStyle } from "./motion";
import { TxnDetailBody, type AttachmentUpload } from "../screens/TxnDetail";

export interface SplitShare { userId: number; amountCents: number }

// Selectable fixed columns (people columns join them in the dropdown
// as `person:<id>`). Unique ID is deliberately not a column at all.
type ColKey = "sr" | "date" | "merchant" | "tag" | "amount" | "paidBy" | "method";
const COLUMNS: Array<{ key: ColKey; label: string; width: number; sort: SortKey }> = [
  { key: "sr", label: "Sr.", width: 52, sort: "sr" },
  { key: "date", label: "Date", width: 104, sort: "date" },
  { key: "merchant", label: "Merchant", width: 112, sort: "merchant" },
  { key: "tag", label: "Tag", width: 86, sort: "tag" },
  { key: "amount", label: "Amount", width: 92, sort: "amount" },
  { key: "paidBy", label: "Paid By", width: 72, sort: "paidBy" },
  { key: "method", label: "Method", width: 86, sort: "method" },
];
// Frozen on horizontal scroll, in this order, when visible.
const FROZEN: ColKey[] = ["date", "merchant", "amount", "paidBy"];
const HIDDEN_COLS_KEY = "splitt.columns.hidden.v1";

function loadHiddenCols(): Set<string> {
  try {
    const parsed: unknown = JSON.parse(
      window.localStorage.getItem(HIDDEN_COLS_KEY) ?? "[]",
    );
    return new Set(Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string")
      : []);
  } catch {
    return new Set();
  }
}

export function LedgerTable({
  state, currentUser, txns, flagsById, sortKey, sortDir, onSort,
  amountMin, amountMax, onAmountRange,
  onEdit, onDelete, onDeleteMany, onToggleReview, onKeepDuplicate, onAttach, onSettle,
  onSaveSplit, onSetDefaultAttachment, selectedIds, onSelectedIdsChange,
}: {
  state: State;
  currentUser: User;
  txns: Transaction[];
  flagsById: Map<number, Flag[]>;
  sortKey: SortKey;
  sortDir: "desc" | "asc";
  onSort: (key: SortKey) => void;
  amountMin: string;
  amountMax: string;
  onAmountRange: (min: string, max: string) => void;
  onEdit: (txn: Transaction) => void;
  onDelete: (txn: Transaction) => void;
  /** Bulk delete: all selected lines in ONE delete, so they all disappear together. */
  onDeleteMany: (txns: Transaction[]) => void;
  onToggleReview: (txn: Transaction) => void;
  onKeepDuplicate: (txn: Transaction) => void;
  onAttach: (
    txn: Transaction, add: AttachmentUpload[], removeId: number | null,
  ) => Promise<void>;
  onSettle: (fromId: number, toId: number, amountCents: number) => void;
  onSaveSplit: (txn: Transaction, splits: SplitShare[]) => Promise<void>;
  onSetDefaultAttachment: (txn: Transaction, attachmentId: number) => Promise<void>;
  /** Selection lives in Ledger so it survives resize across the
   *  phone/table breakpoint — same selection, both renderings. */
  selectedIds: Set<number> | null;
  onSelectedIdsChange: (next: Set<number> | null) => void;
}) {
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const selected = selectedIds ?? new Set<number>();
  const setSelected = (next: Set<number> | ((prev: Set<number>) => Set<number>)) => {
    const value = typeof next === "function" ? next(selected) : next;
    onSelectedIdsChange(value.size > 0 ? value : null);
  };
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(50);
  const [addedPeople, setAddedPeople] = useState<number[]>([]);
  const [addOpen, setAddOpen] = useState(false);
  const [cellDraft, setCellDraft] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState("");
  useAutoVanish(error, () => setError(""));
  const [hiddenCols, setHiddenCols] = useState<Set<string>>(loadHiddenCols);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const toggleColumn = (key: string) => setHiddenCols((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    try {
      window.localStorage.setItem(HIDDEN_COLS_KEY, JSON.stringify([...next]));
    } catch { /* choice still applies for this session */ }
    return next;
  });

  // People columns: only people who are in splits of the visible
  // transactions (plus anyone added with the + column), in user order.
  const people = useMemo(() => {
    const inSplits = new Set(txns.flatMap((t) => t.splits.map((s) => s.userId)));
    return splitPeople(state.users).filter(
      (u) => inSplits.has(u.id) || addedPeople.includes(u.id),
    );
  }, [state.users, txns, addedPeople]);
  const addable = splitPeople(state.users).filter(
    (u) => u.active && !people.some((p) => p.id === u.id),
  );

  const pageCount = Math.max(1, Math.ceil(txns.length / perPage));
  const currentPage = Math.min(page, pageCount);
  const pageTxns = txns.slice((currentPage - 1) * perPage, currentPage * perPage);
  const from = txns.length === 0 ? 0 : (currentPage - 1) * perPage + 1;
  const to = Math.min(txns.length, currentPage * perPage);
  const visibleCols = COLUMNS.filter((c) => !hiddenCols.has(c.key));
  const visiblePeople = people.filter((p) => !hiddenCols.has(`person:${p.id}`));
  const colVisible = (key: ColKey) => !hiddenCols.has(key);
  // Sticky-left offset per visible frozen column; the last visible
  // frozen column carries the edge border + shadow.
  const frozenLeft = new Map<ColKey, number>();
  let frozenAcc = 0;
  for (const key of FROZEN) {
    const col = COLUMNS.find((c) => c.key === key);
    if (col && colVisible(key)) {
      frozenLeft.set(key, frozenAcc);
      frozenAcc += col.width;
    }
  }
  const lastFrozen = [...FROZEN].reverse().find((key) => colVisible(key));
  const frozenEdge = (key: ColKey) => (key === lastFrozen
    ? "border-r border-[var(--border)] shadow-[10px_0_14px_-10px_rgba(0,0,0,0.35)]"
    : "");
  const totalLabelKey = (["merchant", "date", "sr", "tag", "paidBy", "method"] as ColKey[])
    .find((key) => colVisible(key));
  const colCount = 1 + visibleCols.length + visiblePeople.length + 2;
  const tableMinWidth = 36
    + visibleCols.reduce((sum, c) => sum + c.width, 0)
    + visiblePeople.length * 92 + 72;
  const pageAllSelected = pageTxns.length > 0
    && pageTxns.every((t) => selected.has(t.id));
  // Totals for the whole filtered view, each amount under its own
  // column: Amount total under Amount, each person's share total
  // under that person's column.
  const amountTotal = txns.reduce((sum, t) => sum + t.amountCents, 0);
  const personTotal = (userId: number): number => txns.reduce(
    (sum, t) => sum + (t.splits.find((s) => s.userId === userId)?.amountCents ?? 0),
    0,
  );

  const toggleSelected = (id: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const saveSplit = async (txn: Transaction, splits: SplitShare[]) => {
    setBusyId(txn.id);
    setError("");
    try {
      await onSaveSplit(txn, splits);
    } catch (e) {
      setError(e instanceof Error && e.message
        ? e.message : "Couldn't save the split — try again.");
    } finally {
      setBusyId(null);
    }
  };

  // Checkbox toggles inclusion; the total re-splits equally over the
  // included people, exact to the cent.
  const togglePerson = (txn: Transaction, userId: number) => {
    const included = txn.splits.map((s) => s.userId);
    const next = included.includes(userId)
      ? included.filter((id) => id !== userId)
      : [...included, userId];
    void saveSplit(txn, next.length === 0 ? []
      : [...evenSplit(next, txn.amountCents).entries()]
        .map(([id, amountCents]) => ({ userId: id, amountCents })));
  };

  // Typed amount fixes that person; the remainder redistributes
  // equally over the other included people, exact to the cent.
  const commitCell = (txn: Transaction, userId: number) => {
    const key = `${txn.id}:${userId}`;
    const raw = cellDraft[key];
    if (raw === undefined) return;
    setCellDraft((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    const typed = parseMoney(raw);
    const current = txn.splits.find((s) => s.userId === userId)?.amountCents;
    if (typed === current) return;
    if (typed < 0 || typed > txn.amountCents) {
      setError(`Share must be between $0.00 and ${fmt(txn.amountCents)}.`);
      return;
    }
    const others = txn.splits.map((s) => s.userId).filter((id) => id !== userId);
    if (others.length === 0) {
      void saveSplit(txn, [{ userId, amountCents: txn.amountCents }]);
      return;
    }
    const rest = evenSplit(others, txn.amountCents - typed);
    void saveSplit(txn, [
      { userId, amountCents: typed },
      ...[...rest.entries()].map(([id, amountCents]) => ({ userId: id, amountCents })),
    ]);
  };

  const sortHeader = (
    label: string, key: SortKey, className = "",
    style?: React.CSSProperties,
  ) => {
    const active = sortKey === key;
    return (
      <th key={key} aria-sort={active ? (sortDir === "asc" ? "ascending" : "descending") : undefined}
        style={style}
        className={`px-2.5 py-3.5 leading-tight font-semibold ${className}`}>
        <button type="button" onClick={() => onSort(key)}
          aria-label={`Sort by ${label}${active ? `, currently ${sortDir === "asc" ? "ascending" : "descending"}` : ""}`}
          className={`inline-flex items-center gap-0.5 text-left transition hover:text-[var(--text)] active:scale-95 ${
            active ? "text-[var(--text)]" : ""}`}>
          {label}
          <span key={active ? sortDir : "none"} className="animate-icon-pop grid place-items-center">
          {active
            ? (sortDir === "asc" ? <ArrowUp size={13} /> : <ArrowDown size={13} />)
            : <ArrowUpDown size={13} className="opacity-60" />}
          </span>
        </button>
      </th>
    );
  };

  const amountInput = (
    label: string, value: string, onChange: (v: string) => void,
  ) => (
    <div className="flex items-center gap-1.5 text-sm font-semibold text-[var(--dim)]">
      <span onClick={focusFieldControl}>{label}</span>
      <input aria-label={`Amount ${label.toLowerCase()}`} inputMode="decimal"
        value={value} onChange={(e) => onChange(e.target.value)}
        className="h-9 w-24 rounded-full border border-[var(--field-border)] bg-[var(--field-bg)] px-3 text-sm font-semibold text-[var(--field-ink)] transition focus:border-[var(--field-dark)] focus:bg-[var(--field-bg-focus)]" />
    </div>
  );

  return (
    // Desktop only — Ledger renders this or the phone list, never both.
    <div className="mt-6">
      {/* Amount Min–Max above the table, right; selection actions left. */}
      <div className="mb-3.5 flex min-h-10 items-center justify-between gap-3">
        {selected.size > 0 ? (
          <span className="animate-toast-in flex items-center gap-2">
            <span key={selected.size} className="animate-pop-in text-sm font-bold text-[var(--text)]">
              {selected.size} selected
            </span>
            {confirmBulkDelete ? (
              <>
                <HoldToConfirm
                  ariaLabel={`Delete ${selected.size} transactions`}
                  onConfirm={() => {
                    onDeleteMany(txns.filter((t) => selected.has(t.id)));
                    setSelected(new Set());
                    setConfirmBulkDelete(false);
                  }}
                  className="rounded-full bg-[var(--danger)] px-3 py-1.5 text-[13px] font-bold text-white">
                  Hold to delete {selected.size}
                </HoldToConfirm>
                <button type="button" onClick={() => setConfirmBulkDelete(false)}
                  className="rounded-full bg-[var(--surface)] px-3 py-1.5 text-[13px] font-bold text-[var(--text)] shadow-sm transition active:scale-95">
                  Cancel
                </button>
              </>
            ) : (
              <button type="button" onClick={() => setConfirmBulkDelete(true)}
                className="flex items-center gap-1 rounded-full bg-[var(--surface)] px-3 py-1.5 text-[13px] font-bold text-[var(--danger)] shadow-sm transition active:scale-95">
                <Trash2 size={13} /> Delete selected
              </button>
            )}
            <button type="button"
              onClick={() => { setSelected(new Set()); setConfirmBulkDelete(false); }}
              className="px-1 text-[13px] font-bold text-[var(--dim)]">
              Clear
            </button>
          </span>
        ) : <span />}
        <span className="flex items-center gap-2">
          {/* Columns dropdown: pick which columns the table shows. */}
          <span className="relative">
            <button type="button" aria-haspopup="true" aria-expanded={columnsOpen}
              aria-label="Select columns to display"
              onClick={() => setColumnsOpen((v) => !v)}
              className="flex items-center gap-1.5 rounded-full bg-[var(--surface)] px-3.5 py-2 font-display text-sm font-bold text-[var(--text)] shadow-sm transition active:scale-95">
              <Columns3 size={16} /> Columns
              <ChevronDown size={14} aria-hidden
                className={`transition-transform duration-300 ${columnsOpen ? "rotate-180" : ""}`} />
            </button>
            {columnsOpen && (
              <>
                <span aria-hidden className="fixed inset-0 z-20"
                  onClick={() => setColumnsOpen(false)} />
                <span role="group" aria-label="Columns to display"
                  className="animate-origin absolute top-full right-0 z-30 mt-2 block max-h-[70dvh] w-56 overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-1.5 shadow-lg">
                  {COLUMNS.map((col) => (
                    <label key={col.key}
                      className="flex cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 text-sm font-semibold text-[var(--text)] transition hover:bg-[var(--field-hover)]">
                      <input type="checkbox" aria-label={`Show ${col.label} column`}
                        checked={colVisible(col.key)}
                        onChange={() => toggleColumn(col.key)}
                        className="h-4 w-4 accent-[var(--accent)] transition-transform duration-200 checked:scale-110" />
                      {col.label}
                    </label>
                  ))}
                  {people.length > 0 && (
                    <>
                      <span aria-hidden className="mx-2.5 my-1.5 block border-t border-[var(--border)]" />
                      {people.map((person) => (
                        <label key={person.id}
                          className="flex cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 text-sm font-semibold text-[var(--text)] transition hover:bg-[var(--field-hover)]">
                          <input type="checkbox"
                            aria-label={`Show ${person.name} column`}
                            checked={!hiddenCols.has(`person:${person.id}`)}
                            onChange={() => toggleColumn(`person:${person.id}`)}
                            className="h-4 w-4 accent-[var(--accent)] transition-transform duration-200 checked:scale-110" />
                          <Avatar user={person} size={24} />
                          <span className="min-w-0 truncate">{person.name}</span>
                        </label>
                      ))}
                    </>
                  )}
                  {hiddenCols.size > 0 && (
                    <button type="button"
                      onClick={() => {
                        setHiddenCols(new Set());
                        try { window.localStorage.removeItem(HIDDEN_COLS_KEY); } catch { /* session only */ }
                      }}
                      className="mt-1 w-full rounded-xl px-2.5 py-2 text-left text-sm font-bold text-[var(--accent)] transition hover:bg-[var(--field-hover)] active:scale-[0.98]">
                      Show all columns
                    </button>
                  )}
                </span>
              </>
            )}
          </span>
          <span aria-hidden className="text-sm font-semibold text-[var(--dim)]">$</span>
          {amountInput("Min", amountMin, (v) => onAmountRange(v, amountMax))}
          <span aria-hidden className="text-[var(--dim)]">–</span>
          {amountInput("Max", amountMax, (v) => onAmountRange(amountMin, v))}
        </span>
      </div>

      {error && (
        <p role="alert" className="mb-2 rounded-2xl bg-[var(--flag-bg)] px-4 py-2.5 text-sm font-semibold text-[var(--flag-text)]">
          {error}
        </p>
      )}

      <div className="overflow-x-auto rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] shadow-sm [scrollbar-width:thin]">
        <table className="w-full table-fixed text-left text-sm" aria-label="Transactions"
          style={{ minWidth: tableMinWidth }}>
          <colgroup>
            <col style={{ width: 36 }} />
            {visibleCols.map((col) => (
              <col key={col.key} style={{ width: col.width }} />
            ))}
            {visiblePeople.map((person) => <col key={person.id} style={{ width: 92 }} />)}
            <col style={{ width: 36 }} /><col style={{ width: 36 }} />
          </colgroup>
          <thead>
            <tr className="border-b border-[var(--border)] text-[13px] text-[var(--field-label)]">
              <th className="px-2.5 py-3.5">
                <input type="checkbox" aria-label="Select all rows on this page"
                  checked={pageAllSelected}
                  onChange={() => { setSelected((prev) => {
                    const next = new Set(prev);
                    if (pageAllSelected) pageTxns.forEach((t) => next.delete(t.id));
                    else pageTxns.forEach((t) => next.add(t.id));
                    return next;
                  }); }}
                  className="h-4 w-4 accent-[var(--accent)] transition-transform duration-200 checked:scale-110" />
              </th>
              {visibleCols.map((col) => sortHeader(
                col.label, col.sort,
                frozenLeft.has(col.key)
                  ? `sticky z-20 bg-[var(--surface)] ${frozenEdge(col.key)} ${
                    col.key === "amount" ? "text-right [&>button]:flex-row-reverse" : ""}`
                  : "",
                frozenLeft.has(col.key)
                  ? { left: frozenLeft.get(col.key) } : undefined,
              ))}
              {visiblePeople.map((person) => (
                <th key={person.id}
                  className="px-2.5 py-3.5 font-semibold">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Avatar user={person} size={24} />
                    <span className="truncate">{person.name.split(" ")[0]}</span>
                  </span>
                </th>
              ))}
              <th className="relative px-1 py-2.5">
                <button type="button" disabled={addable.length === 0}
                  aria-label="Add a person column" aria-expanded={addOpen}
                  onClick={() => setAddOpen((v) => !v)}
                  className="grid h-8 w-8 place-items-center rounded-full text-[var(--field-label)] transition hover:bg-[var(--field-hover)] active:scale-95 disabled:opacity-30">
                  <Plus size={17} />
                </button>
                {addOpen && addable.length > 0 && (
                  <span className="animate-pop absolute top-full right-0 z-20 block w-52 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-1.5 shadow-lg">
                    {addable.map((person) => (
                      <button key={person.id} type="button"
                        aria-label={`Add ${person.name} column`}
                        onClick={() => {
                          setAddedPeople((prev) => [...prev, person.id]);
                          setAddOpen(false);
                        }}
                        className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-sm font-semibold text-[var(--text)] transition hover:bg-[var(--field-hover)] active:scale-[0.98]">
                        <Avatar user={person} size={24} /> {person.name}
                      </button>
                    ))}
                  </span>
                )}
              </th>
              <th className="px-1 py-2.5" aria-label="Expand" />
            </tr>
          </thead>
          <tbody>
            {pageTxns.map((t, index) => {
              const cat = state.categories.find(
                (c) => c.id === t.categoryIds[0],
              );
              const payer = userById(state.users, t.paidById);
              const method = state.paymentMethods.find((m) => m.id === t.paymentMethodId);
              const flags = flagsById.get(t.id) ?? [];
              const expanded = expandedId === t.id;
              const busy = busyId === t.id;
              // Frozen cells need an opaque bg matching the row state.
              const frozenBg = flags.length > 0
                ? "bg-[var(--flag-bg)]"
                : expanded
                  ? "bg-[var(--field-hover)]"
                  : "bg-[var(--surface)] group-hover:bg-[var(--field-hover)]";
              return (
                <Fragment key={t.id}>
                  <tr onClick={() => setExpandedId(expanded ? null : t.id)}
                    aria-expanded={expanded} style={staggerStyle(index)}
                    className={`group cursor-pointer border-b border-[var(--border)] transition ${
                      flags.length > 0
                        ? "bg-[var(--flag-bg)]"
                        : `hover:bg-[var(--field-hover)] ${expanded ? "bg-[var(--field-hover)]" : ""}`
                    }`}>
                    <td className="px-2.5 py-3" onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox"
                        aria-label={`Select ${t.merchant || "transaction"}`}
                        checked={selected.has(t.id)}
                        onChange={() => toggleSelected(t.id)}
                        className="h-4 w-4 accent-[var(--accent)] transition-transform duration-200 checked:scale-110" />
                    </td>
                    {colVisible("sr") && (
                    <td className="px-2.5 py-3 whitespace-nowrap">
                      <span className="inline-flex items-center gap-1.5"
                        onClick={(e) => e.stopPropagation()}>
                        {confirmDeleteId === t.id ? (
                          <HoldToConfirm onConfirm={() => onDelete(t)}
                            ariaLabel={`Delete ${t.merchant || "transaction"}`}
                            className="rounded-full bg-[var(--danger)] px-2 py-1 text-[11px] font-bold whitespace-nowrap text-white">
                            Hold to delete
                          </HoldToConfirm>
                        ) : (
                          <button type="button" onClick={() => setConfirmDeleteId(t.id)}
                            aria-label={`Delete ${t.merchant || "transaction"}`}
                            className="grid h-7 min-h-7 w-7 min-w-0 place-items-center rounded-full text-[var(--dim)] transition hover:text-[var(--danger)] active:scale-95">
                            <Trash2 size={15} />
                          </button>
                        )}
                        <span className="money font-semibold text-[var(--dim)]">
                          {(currentPage - 1) * perPage + index + 1}
                        </span>
                      </span>
                    </td>
                    )}
                    {colVisible("date") && (
                    <td style={{ left: frozenLeft.get("date") }}
                      className={`sticky z-10 px-2.5 py-3 leading-snug font-medium whitespace-nowrap text-[var(--text)] ${frozenEdge("date")} ${frozenBg}`}>
                      {fmtDate(t.date)}
                    </td>
                    )}
                    {colVisible("merchant") && (
                    <td style={{ left: frozenLeft.get("merchant") }}
                      className={`sticky z-10 px-2.5 py-3 ${frozenEdge("merchant")} ${frozenBg}`}>
                      <span className="flex min-w-0 items-start gap-2">
                        <span className="min-w-0 leading-snug font-semibold break-words [overflow-wrap:anywhere] text-[var(--text)]">
                          {t.merchant || "(no merchant)"}
                        </span>
                        {t.attachments.length > 0 && (
                          <Paperclip size={13} aria-label={`${t.attachments.length} attachments`}
                            className="mt-0.5 shrink-0 text-[var(--dim)]" />
                        )}
                      </span>
                      {flags.length > 0 && (
                        <span className="mt-1 flex flex-wrap gap-1">
                          {flags.map((f) => (
                            <Chip key={f} tone="flag">{FLAG_LABELS[f]}</Chip>
                          ))}
                        </span>
                      )}
                    </td>
                    )}
                    {colVisible("tag") && (
                    <td className="px-2.5 py-3">
                      {cat ? (
                        <span className="inline-block max-w-full rounded-full bg-[var(--surface-2)] px-1.5 py-1 text-[11px] leading-snug font-semibold break-words text-[var(--text)]">
                          #{cat.name}
                        </span>
                      ) : <span className="text-[var(--dim)]">—</span>}
                    </td>
                    )}
                    {colVisible("amount") && (
                    <td style={{ left: frozenLeft.get("amount") }}
                      className={`money sticky z-10 px-2.5 py-3 text-right font-display font-bold whitespace-nowrap ${frozenEdge("amount")} ${frozenBg} ${
                      t.type === "income" ? "text-[var(--success)]" : "text-[var(--text)]"}`}>
                      {t.type === "income" ? "+" : ""}
                      <AnimatedMoney cents={t.amountCents} format={fmt} />
                    </td>
                    )}
                    {colVisible("paidBy") && (
                    <td style={{ left: frozenLeft.get("paidBy") }}
                      className={`sticky z-10 px-2.5 py-3 leading-snug font-medium break-words text-[var(--text)] ${frozenEdge("paidBy")} ${frozenBg}`}>
                      {payer?.name ?? "—"}
                    </td>
                    )}
                    {colVisible("method") && (
                    <td className="px-2.5 py-3 leading-snug font-medium break-words [overflow-wrap:anywhere] text-[var(--text)]">
                      {method
                        ? `${method.label}${method.last4 ? ` (•••• ${method.last4})` : ""}`
                        : "—"}
                    </td>
                    )}
                    {visiblePeople.map((person) => {
                      const share = t.splits.find((s) => s.userId === person.id);
                      const key = `${t.id}:${person.id}`;
                      const locked = busy || t.type === "income";
                      return (
                        <td key={person.id} className="px-2.5 py-3 whitespace-nowrap"
                          onClick={(e) => e.stopPropagation()}>
                          <span className="inline-flex items-center gap-1.5">
                            <input type="checkbox" disabled={locked}
                              aria-label={`Include ${person.name} in ${t.merchant || "transaction"} split`}
                              checked={share !== undefined}
                              onChange={() => togglePerson(t, person.id)}
                              className="h-4 w-4 shrink-0 accent-[var(--accent)] disabled:opacity-40" />
                            <input aria-label={`${person.name} share for ${t.merchant || "transaction"}`}
                              inputMode="decimal" disabled={locked || share === undefined}
                              value={cellDraft[key]
                                ?? (share ? fmtCell(share.amountCents) : "")}
                              onChange={(e) => setCellDraft((prev) => ({
                                ...prev, [key]: e.target.value,
                              }))}
                              onBlur={() => commitCell(t, person.id)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") e.currentTarget.blur();
                                if (e.key === "Escape") {
                                  setCellDraft((prev) => {
                                    const next = { ...prev };
                                    delete next[key];
                                    return next;
                                  });
                                  e.currentTarget.blur();
                                }
                              }}
                              className="money h-8 min-h-8 w-[62px] rounded-lg border border-[var(--field-border)] bg-[var(--field-bg)] px-1.5 text-right text-sm font-semibold text-[var(--field-ink)] transition focus:border-[var(--field-dark)] focus:bg-[var(--field-bg-focus)] disabled:opacity-40" />
                          </span>
                        </td>
                      );
                    })}
                    <td className="px-2.5 py-3.5" />
                    <td className="px-2.5 py-3.5" onClick={(e) => e.stopPropagation()}>
                      <button type="button"
                        aria-expanded={expanded}
                        aria-label={`${expanded ? "Collapse" : "Expand"} details for ${t.merchant || "transaction"}`}
                        onClick={() => setExpandedId(expanded ? null : t.id)}
                        className="grid h-8 w-8 place-items-center rounded-full text-[var(--dim)] transition hover:bg-[var(--surface-2)] active:scale-95">
                        <ChevronDown size={17}
                          className={`transition-transform duration-300 ${expanded ? "rotate-180" : ""}`} />
                      </button>
                    </td>
                  </tr>
                  {expanded && (
                    <tr className="border-b border-[var(--border)] bg-[var(--surface-2)]/60">
                      <td colSpan={colCount} className="p-4">
                        {/* Expand-on-bottom: the full detail (attachment,
                            items table, split totals, Edit/Flag/Delete)
                            opens right here under the row. Sticky-left
                            keeps it in view while the table scrolls
                            sideways. */}
                        <div className="animate-screen-in sticky left-4 w-[min(64rem,calc(100vw-2rem))] lg:w-[min(64rem,calc(100vw-17rem))]">
                          <TxnDetailBody inline
                            state={state} txn={t} currentUser={currentUser}
                            flags={flags}
                            duplicates={duplicatePartners(state.transactions, t)}
                            onClose={() => setExpandedId(null)}
                            onEdit={onEdit} onDelete={onDelete}
                            onToggleReview={onToggleReview}
                            onKeepDuplicate={onKeepDuplicate}
                            onAttach={onAttach} onSettle={onSettle}
                            onSetDefaultAttachment={onSetDefaultAttachment} />
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-[var(--border)] bg-[var(--surface-2)] font-display text-sm font-extrabold text-[var(--text)]">
              <td className="px-2.5 py-3.5" />
              {visibleCols.map((col) => (
                <td key={col.key}
                  style={frozenLeft.has(col.key)
                    ? { left: frozenLeft.get(col.key) } : undefined}
                  className={`px-2.5 py-3.5 whitespace-nowrap ${
                    frozenLeft.has(col.key)
                      ? `sticky z-10 bg-[var(--surface-2)] ${frozenEdge(col.key)}` : ""
                  } ${col.key === "amount" || col.key === totalLabelKey
                    ? "money text-right" : ""}`}>
                  {col.key === "amount"
                    ? <AnimatedMoney cents={amountTotal} format={fmt} />
                    : col.key === totalLabelKey ? "Total" : ""}
                </td>
              ))}
              {visiblePeople.map((person) => (
                <td key={person.id}
                  aria-label={`${person.name} total ${fmt(personTotal(person.id))}`}
                  className="money px-2.5 py-3.5 text-right whitespace-nowrap">
                  {fmt(personTotal(person.id))}
                </td>
              ))}
              <td className="px-2 py-3" />
              <td className="px-2 py-3" />
            </tr>
          </tfoot>
        </table>
      </div>

      {/* Pagination footer: "1–1 of 1 entries | Show [50] per page" */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 px-1 py-4">
        <span className="text-sm text-[var(--dim)]">
          {from}–{to} of {txns.length} entries
        </span>
        <span aria-hidden className="text-[var(--border)]">|</span>
        <div className="flex items-center gap-2 text-sm text-[var(--dim)]">
          <span onClick={focusFieldControl}>Show</span>
          <select aria-label="Entries per page" value={perPage}
            onChange={(e) => { setPerPage(Number(e.target.value)); setPage(1); }}
            className="h-9 min-h-9 rounded-full border border-[var(--field-border)] bg-[var(--field-bg)] pr-8 pl-3.5 text-sm font-semibold text-[var(--field-ink)]">
            {[10, 25, 50, 100].map((n) => (
              <option key={n} value={n}>{n}</option>
            ))}
          </select>
          <span onClick={focusFieldControl}>per page</span>
        </div>
        {pageCount > 1 && (
          <span className="ml-auto flex items-center gap-1">
            <button type="button" aria-label="Previous page" disabled={currentPage <= 1}
              onClick={() => setPage(currentPage - 1)}
              className="grid h-9 w-9 place-items-center rounded-full text-[var(--dim)] transition active:scale-95 disabled:opacity-30">
              <ChevronLeft size={16} />
            </button>
            {Array.from({ length: pageCount }, (_, i) => i + 1)
              .filter((p) => p === 1 || p === pageCount || Math.abs(p - currentPage) <= 1)
              .map((p, i, arr) => (
                <Fragment key={p}>
                  {i > 0 && arr[i - 1] !== undefined && p - (arr[i - 1] as number) > 1 && (
                    <span className="px-1 text-sm text-[var(--dim)]">…</span>
                  )}
                  <button type="button" aria-label={`Page ${p}`}
                    aria-current={p === currentPage ? "page" : undefined}
                    onClick={() => setPage(p)}
                    className={`grid h-9 min-w-9 place-items-center rounded-full px-2 text-sm font-bold transition active:scale-95 ${
                      p === currentPage
                        ? "bg-[var(--field-dark)] text-[var(--on-field-dark)]"
                        : "text-[var(--field-label)] hover:bg-[var(--field-hover)]"}`}>
                    {p}
                  </button>
                </Fragment>
              ))}
            <button type="button" aria-label="Next page" disabled={currentPage >= pageCount}
              onClick={() => setPage(currentPage + 1)}
              className="grid h-9 w-9 place-items-center rounded-full text-[var(--dim)] transition active:scale-95 disabled:opacity-30">
              <ChevronRight size={16} />
            </button>
          </span>
        )}
      </div>
    </div>
  );
}
