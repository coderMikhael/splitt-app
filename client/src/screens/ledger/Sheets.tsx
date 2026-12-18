import { useEffect, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, X } from "lucide-react";
import { splitPeople, type State, type Transaction } from "../../lib/types";
import { FLAG_LABELS, type Flag } from "../../lib/flags";
import { currentMonth, emptyFilters, shiftMonth, type Grouping, type LedgerFilters, type LedgerView, type Period, type SortKey } from "../../lib/ledgerView";

import { Avatar, CategoryIcon, Chip, Field, FormFooter, Sheet, btnXsClass, errorClass, inputClass, useAutoVanish } from "../../components/ui";
import { staggerStyle, useScreenVars } from "../../components/motion";

export function PeriodSheet({ period, onClose, onPick }: {
  period: Period; onClose: () => void; onPick: (period: Period) => void;
}) {
  const initialMonth = period.kind === "month" ? period.month : currentMonth();
  const [year, setYear] = useState(Number(initialMonth.slice(0, 4)) || new Date().getFullYear());
  const [from, setFrom] = useState(period.kind === "range" ? period.from : "");
  const [to, setTo] = useState(period.kind === "range" ? period.to : "");
  const [error, setError] = useState("");
  useAutoVanish(error, () => setError(""));
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

  const preset = (label: string, make: () => Period) => (
    <Chip key={label} onClick={() => onPick(make())}>{label}</Chip>
  );

  return (
    <Sheet title="Period" onClose={onClose} fit>
      <div className="flex flex-wrap gap-2">
        {preset("This month", () => ({ kind: "month", month: currentMonth() }))}
        {preset("Last month", () => ({ kind: "month", month: shiftMonth(currentMonth(), -1) }))}
        {preset("Last 30 days", () => {
          const end = new Date();
          const start = new Date();
          start.setDate(end.getDate() - 29);
          return { kind: "range", from: iso(start), to: iso(end) };
        })}
        {preset("This year", () => ({
          kind: "range", from: `${new Date().getFullYear()}-01-01`, to: iso(new Date()),
        }))}
        {preset("All time", () => ({ kind: "all" }))}
      </div>

      <div className="mt-6 flex items-center justify-between">
        <button type="button" aria-label="Previous year" onClick={() => setYear((y) => y - 1)}
          className="grid h-9 w-9 place-items-center rounded-full bg-[var(--surface-2)] text-[var(--text)] transition active:scale-95">
          <ChevronLeft size={17} />
        </button>
        <p key={year} className="animate-pop-in font-display text-lg font-extrabold text-[var(--text)]">{year}</p>
        <button type="button" aria-label="Next year" onClick={() => setYear((y) => y + 1)}
          className="grid h-9 w-9 place-items-center rounded-full bg-[var(--surface-2)] text-[var(--text)] transition active:scale-95">
          <ChevronRight size={17} />
        </button>
      </div>
      <div className="mt-4 grid grid-cols-4 gap-2.5">
        {months.map((label, i) => {
          const month = `${year}-${String(i + 1).padStart(2, "0")}`;
          const active = period.kind === "month" && period.month === month;
          return (
            <button key={`${year}-${label}`} type="button" aria-pressed={active}
              aria-label={`${label} ${year}`} style={staggerStyle(i)}
              onClick={() => onPick({ kind: "month", month })}
              className={`animate-pop-in rounded-2xl py-3 font-display text-sm font-bold transition active:scale-95 ${
                active ? "bg-[var(--accent)] text-white" : "bg-[var(--surface)] text-[var(--text)] shadow-sm"
              }`}>
              {label}
            </button>
          );
        })}
      </div>

      <p className="font-display mt-7 mb-3 text-sm font-bold text-[var(--text)]">Custom date range</p>
      <div className="grid grid-cols-2 gap-3">
        <Field label="From">
          <input aria-label="Range start date" type="date" className={inputClass}
            value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label="To">
          <input aria-label="Range end date" type="date" className={inputClass}
            value={to} onChange={(e) => setTo(e.target.value)} />
        </Field>
      </div>
      {error && <p role="alert" className={`${errorClass} mt-2`}>{error}</p>}
      <FormFooter onCancel={onClose} submitLabel="Apply range"
        left={(
          <button type="button" onClick={() => onPick({ kind: "all" })}
            className={btnXsClass}>
            Clear
          </button>
        )}
        onSubmit={() => {
          if (!from || !to) { setError("Pick both dates."); return; }
          if (from > to) { setError("Start date is after end date."); return; }
          onPick({ kind: "range", from, to });
        }} />
    </Sheet>
  );
}

/**
 * Amazon-structure filters, exactly: left rail of facet categories
 * (Suggested, People, Categories, Paid by, Method, Amount, Date,
 * Flags, Sort by), right pane with that facet's option chips, amount
 * Min–Max only, and a sticky bottom bar that is always visible while
 * either pane scrolls — Clear left, Cancel + "Show all" right, the
 * same position in every filter surface at every size. Phone: the
 * full-screen sheet slides up. Tablet: right drawer. Desktop: the
 * same structure inline beside the table (column-click sorting on
 * the table itself stays, plus the Sort by facet here).
 */
type FacetKey =
  | "suggested" | "people" | "categories" | "paidBy" | "method"
  | "amount" | "date" | "flags" | "sort";

export function FilterSheet({ state, view, baseTxns, flagsById, onClose, onApply }: {
  state: State; view: LedgerView; baseTxns: Transaction[];
  flagsById: Map<number, Flag[]>;
  onClose: () => void; onApply: (view: LedgerView) => void;
}) {
  // Filters auto-apply: every tap writes straight to the ledger view,
  // no Apply step. Cancel reverts to the view as it was when opened;
  // "Show all" / ✕ / tapping Filters again just closes, keeping them.
  const openedWith = useRef(view);
  const draft = view;
  const setDraft = (update: (d: LedgerView) => LedgerView) => onApply(update(view));
  const [facet, setFacet] = useState<FacetKey>("suggested");
  const facetVars = useScreenVars(
    ["suggested", "people", "categories", "paidBy", "method", "amount", "date", "flags", "sort"] as const,
    facet,
  );
  const [isDesktop, setIsDesktop] = useState(
    () => typeof window !== "undefined" && window.innerWidth >= 1024,
  );
  useEffect(() => {
    const onResize = () => setIsDesktop(window.innerWidth >= 1024);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const f = draft.filters;
  const setF = (patch: Partial<LedgerFilters>) =>
    setDraft((d) => ({ ...d, filters: { ...d.filters, ...patch } }));
  const toggle = <T,>(list: T[], value: T): T[] =>
    list.includes(value) ? list.filter((x) => x !== value) : [...list, value];
  const people = splitPeople(state.users).filter((u) => u.active);
  const clearAll = () => setDraft((d) => ({
    ...d, filters: emptyFilters(), sortKey: "date", sortDir: "desc",
    grouping: "day", pill: "all", flag: null,
    period: { kind: "month", month: currentMonth() },
  }));
  const countWhere = (pred: (t: Transaction) => boolean) =>
    baseTxns.filter(pred).length;

  const facetCounts: Record<FacetKey, number> = {
    suggested: f.types.length + f.sources.length
      + (f.hasItems ? 1 : 0) + (f.hasAttachment ? 1 : 0)
      + (f.reconcilableOnly ? 1 : 0),
    people: f.splitWithIds.length + f.excludeUserIds.length,
    categories: f.categoryIds.length,
    paidBy: f.paidByIds.length,
    method: f.paymentMethodIds.length,
    amount: (f.amountMin ? 1 : 0) + (f.amountMax ? 1 : 0),
    date: (draft.period.kind === "month"
      && draft.period.month === currentMonth() ? 0 : 1)
      + (draft.grouping !== "day" ? 1 : 0),
    flags: draft.pill === "attention" ? 1 : 0,
    sort: draft.sortKey !== "date" || draft.sortDir !== "desc" ? 1 : 0,
  };
  const rail: Array<{ key: FacetKey; label: string }> = [
    { key: "suggested", label: "Suggested" },
    { key: "people", label: "People" },
    { key: "categories", label: "Categories" },
    { key: "paidBy", label: "Paid by" },
    { key: "method", label: "Method" },
    { key: "amount", label: "Amount" },
    { key: "date", label: "Date" },
    { key: "flags", label: "Flags" },
    { key: "sort", label: "Sort by" },
  ];

  // Right-pane option chip (Amazon): pill, check + dark fill when on.
  const option = (
    label: string, checked: boolean, onToggle: () => void,
    extra?: { count?: number; icon?: React.ReactNode },
  ) => (
    <button key={label} type="button" role="checkbox" aria-checked={checked}
      aria-label={extra?.count !== undefined ? `${label}, ${extra.count} entries` : label}
      onClick={onToggle}
      className={`inline-flex min-h-10 items-center gap-1.5 rounded-full border px-3.5 py-2 text-sm transition active:scale-95 ${
        checked
          ? "border-[var(--field-dark)] bg-[var(--field-dark)] font-bold text-[var(--on-field-dark)]"
          : "border-[var(--field-border-strong)] bg-[var(--surface)] font-medium text-[var(--field-ink)]"
      }`}>
      {checked && <Check size={14} strokeWidth={3} aria-hidden />}
      {extra?.icon}
      <span className="capitalize">{label}</span>
      {extra?.count !== undefined && (
        <span className={`money text-xs font-semibold ${checked ? "opacity-70" : "text-[var(--dim)]"}`}>
          {extra.count}
        </span>
      )}
    </button>
  );
  const subLabel = (label: string) => (
    <p className="mt-6 mb-2.5 text-[12px] font-bold tracking-wide text-[var(--field-label)] uppercase first:mt-0">
      {label}
    </p>
  );
  const chipRow = (children: React.ReactNode) => (
    <div className="flex flex-wrap gap-2.5">{children}</div>
  );

  const pane = () => {
    switch (facet) {
      case "people":
        return (<>
          {subLabel("Split with")}
          {chipRow(people.map((u) => option(
            u.name, f.splitWithIds.includes(u.id),
            () => setF({ splitWithIds: toggle(f.splitWithIds, u.id) }),
            {
              count: countWhere((t) => t.splits.some((sp) => sp.userId === u.id)),
              icon: <Avatar user={u} size={20} />,
            },
          )))}
          {subLabel("Exclude people")}
          {chipRow(people.map((u) => option(
            u.name, f.excludeUserIds.includes(u.id),
            () => setF({ excludeUserIds: toggle(f.excludeUserIds, u.id) }),
            {
              count: countWhere((t) => t.paidById === u.id
                || t.splits.some((sp) => sp.userId === u.id)),
              icon: <Avatar user={u} size={20} />,
            },
          )))}
        </>);
      case "categories":
        return chipRow(state.categories.map((c) => option(
          c.name, f.categoryIds.includes(c.id),
          () => setF({ categoryIds: toggle(f.categoryIds, c.id) }),
          {
            count: countWhere((t) => t.categoryIds.includes(c.id)),
            icon: <CategoryIcon icon={c.icon} color={c.color} size={20} />,
          },
        )));
      case "paidBy":
        return chipRow(people.map((u) => option(
          u.name, f.paidByIds.includes(u.id),
          () => setF({ paidByIds: toggle(f.paidByIds, u.id) }),
          {
            count: countWhere((t) => t.paidById === u.id),
            icon: <Avatar user={u} size={20} />,
          },
        )));
      case "method":
        return chipRow(state.paymentMethods.map((m) => option(
          `${m.label}${m.last4 ? ` ••${m.last4}` : ""}${m.active ? "" : " (inactive)"}`,
          f.paymentMethodIds.includes(m.id),
          () => setF({ paymentMethodIds: toggle(f.paymentMethodIds, m.id) }),
          { count: countWhere((t) => t.paymentMethodId === m.id) },
        )));
      case "amount":
        return (<>
          {/* Min and Max only — no slider, no preset amounts. */}
          <div className="grid grid-cols-2 gap-3">
            <Field label="Min $">
              <input aria-label="Minimum amount" inputMode="decimal" className={inputClass} value={f.amountMin}
                onChange={(e) => setF({ amountMin: e.target.value })} />
            </Field>
            <Field label="Max $">
              <input aria-label="Maximum amount" inputMode="decimal" className={inputClass} value={f.amountMax}
                onChange={(e) => setF({ amountMax: e.target.value })} />
            </Field>
          </div>
          {(f.amountMin || f.amountMax) && (
            <div className="mt-3">
              {option(
                f.amountMin && f.amountMax
                  ? `$${f.amountMin} – $${f.amountMax}`
                  : f.amountMin ? `Min $${f.amountMin}` : `Max $${f.amountMax}`,
                true,
                () => setF({ amountMin: "", amountMax: "" }),
              )}
            </div>
          )}
        </>);
      case "date": {
        const periodIs = (p: Period) => JSON.stringify(draft.period) === JSON.stringify(p);
        const presets: Array<{ label: string; period: Period }> = [
          { label: "This month", period: { kind: "month", month: currentMonth() } },
          { label: "Last month", period: { kind: "month", month: shiftMonth(currentMonth(), -1) } },
          { label: "All time", period: { kind: "all" } },
        ];
        return (<>
          {chipRow(presets.map(({ label, period }) => option(
            label, periodIs(period),
            () => setDraft((d) => ({ ...d, period })),
          )))}
          {subLabel("Custom range")}
          <div className="grid grid-cols-2 gap-3">
            <Field label="From">
              <input aria-label="Filter range start date" type="date" className={inputClass}
                value={draft.period.kind === "range" ? draft.period.from : ""}
                onChange={(e) => setDraft((d) => ({
                  ...d,
                  period: {
                    kind: "range", from: e.target.value,
                    to: d.period.kind === "range" ? d.period.to : e.target.value,
                  },
                }))} />
            </Field>
            <Field label="To">
              <input aria-label="Filter range end date" type="date" className={inputClass}
                value={draft.period.kind === "range" ? draft.period.to : ""}
                onChange={(e) => setDraft((d) => ({
                  ...d,
                  period: {
                    kind: "range",
                    from: d.period.kind === "range" ? d.period.from : e.target.value,
                    to: e.target.value,
                  },
                }))} />
            </Field>
          </div>
          {subLabel("Group by")}
          {chipRow(([
            ["day", "Daily"], ["month", "Monthly"],
            ["year", "Yearly"], ["category", "Category"],
          ] as Array<[Grouping, string]>).map(([value, label]) => option(
            label, draft.grouping === value,
            () => setDraft((d) => ({ ...d, grouping: value })),
          )))}
        </>);
      }
      case "flags":
        return (<>
          {chipRow([
            option("All", draft.pill === "all",
              () => setDraft((d) => ({ ...d, pill: "all", flag: null }))),
            option("Review", draft.pill === "attention" && draft.flag === null,
              () => setDraft((d) => ({ ...d, pill: "attention", flag: null })),
              { count: flagsById.size }),
          ])}
          {subLabel("Flag type")}
          {chipRow((Object.keys(FLAG_LABELS) as Flag[]).map((flag) => option(
            FLAG_LABELS[flag],
            draft.pill === "attention" && draft.flag === flag,
            () => setDraft((d) => ({ ...d, pill: "attention", flag })),
            {
              count: [...flagsById.values()]
                .filter((v) => v.includes(flag)).length,
            },
          )))}
        </>);
      case "sort": {
        const sorts: Array<{ label: string; key: SortKey; dir: "desc" | "asc" }> = [
          { label: "Date ↓", key: "date", dir: "desc" },
          { label: "Date ↑", key: "date", dir: "asc" },
          { label: "Amount ↓", key: "amount", dir: "desc" },
          { label: "Amount ↑", key: "amount", dir: "asc" },
          { label: "Merchant A–Z", key: "merchant", dir: "asc" },
          { label: "Merchant Z–A", key: "merchant", dir: "desc" },
          { label: "Date added ↓", key: "added", dir: "desc" },
          { label: "Date added ↑", key: "added", dir: "asc" },
        ];
        return chipRow(sorts.map(({ label, key, dir }) => option(
          label, draft.sortKey === key && draft.sortDir === dir,
          () => setDraft((d) => ({ ...d, sortKey: key, sortDir: dir })),
        )));
      }
      default:
        return (<>
          {subLabel("Type")}
          {chipRow(["expense", "income", "transfer"].map((type) => option(
            type, f.types.includes(type),
            () => setF({ types: toggle(f.types, type) }),
            { count: countWhere((t) => t.type === type) },
          )))}
          {subLabel("Source")}
          {chipRow((([["manual", "Manual"], ["ai", "AI"], ["statement", "Statement"]] as const)
            .map(([value, label]) => option(
              label, f.sources.includes(value),
              () => setF({ sources: toggle(f.sources, value) }),
              { count: countWhere((t) => t.source === value) },
            ))))}
          {subLabel("More")}
          {chipRow([
            option("Itemised only", f.hasItems,
              () => setF({ hasItems: !f.hasItems }),
              { count: countWhere((t) => t.items.length > 0) }),
            option("With attachment", f.hasAttachment,
              () => setF({ hasAttachment: !f.hasAttachment }),
              { count: countWhere((t) => t.attachments.length > 0) }),
            option("Reconcilable only", f.reconcilableOnly,
              () => setF({ reconcilableOnly: !f.reconcilableOnly }),
              {
                count: countWhere((t) => state.paymentMethods
                  .find((m) => m.id === t.paymentMethodId)?.reconcilable === true),
              }),
          ])}
        </>);
    }
  };

  const body = (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1">
        {/* Left rail: facet categories. */}
        <nav aria-label="Filter categories"
          className="w-[34%] max-w-[168px] shrink-0 overflow-y-auto overscroll-contain border-r border-[var(--field-border)] bg-[var(--field-subtle)] py-2">
          {rail.map(({ key, label }) => {
            const active = facet === key;
            const count = facetCounts[key];
            return (
              <button key={key} type="button" aria-current={active}
                aria-label={count > 0 ? `${label}, ${count} selected` : label}
                onClick={() => setFacet(key)}
                className={`relative flex w-full items-center gap-1.5 px-3.5 py-3 text-left text-[14px] transition active:scale-[0.99] ${
                  active
                    ? "bg-[var(--surface)] font-extrabold text-[var(--text)]"
                    : "font-semibold text-[var(--field-label)]"
                }`}>
                {active && (
                  <span aria-hidden className="animate-pop-in absolute inset-y-0 left-0 w-1 origin-center bg-[var(--accent)]" />
                )}
                <span className="min-w-0 flex-1">{label}</span>
                {count > 0 && (
                  <span key={count} className="animate-pop-in grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-[var(--accent)] px-1 text-[11px] font-extrabold text-white">
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
        {/* Right pane: the selected facet's option chips. */}
        <div className="min-w-0 flex-1 overflow-y-auto overscroll-contain px-5 py-5"
          role="group" aria-label={rail.find((r) => r.key === facet)?.label}>
          <div key={facet} className="animate-screen-in" style={facetVars}>{pane()}</div>
        </div>
      </div>
      {/* Sticky bottom bar: always visible while panes scroll.
          Clear left, Cancel + Show all right — same position in
          every filter surface, all sizes. */}
      <div className="flex shrink-0 items-center gap-2.5 border-t border-[var(--field-border)] bg-[var(--surface)] px-5 py-4 pb-safe-offset-4">
        <button type="button" onClick={clearAll} className={btnXsClass}>
          Clear
        </button>
        <span className="ml-auto flex items-center gap-2">
          <button type="button" onClick={() => { onApply(openedWith.current); onClose(); }}
            className="inline-flex min-h-[38px] items-center justify-center rounded-full border border-[var(--field-border)] bg-[var(--surface)] px-[14px] text-[13.5px] font-semibold text-[var(--field-ink)] transition active:scale-[0.96]">
            Cancel
          </button>
          <button type="button" onClick={onClose}
            className="inline-flex min-h-[42px] items-center justify-center rounded-full bg-[var(--accent)] px-8 font-display text-[15px] font-extrabold text-white transition active:scale-[0.97]">
            Show all
          </button>
        </span>
      </div>
    </div>
  );

  if (isDesktop) {
    // Desktop: same structure beside the table, sticky while it
    // scrolls. Height leaves the sticky bottom bar (Clear / Cancel /
    // Show all) inside the first viewport, under the cards + search.
    return (
      <aside aria-label="Filters & sorting"
        className="animate-screen-in sticky top-4 flex h-[max(24rem,calc(100dvh-26rem))] w-[440px] shrink-0 flex-col overflow-hidden rounded-[24px] border border-[var(--field-border)] bg-[var(--surface)] shadow-sm">
        <div className="flex shrink-0 items-center justify-between px-5 pt-3.5 pb-2">
          <h2 className="text-[16.5px] font-semibold tracking-[-0.01em] text-[var(--field-ink)]">
            Filters &amp; sorting
          </h2>
          <button type="button" onClick={onClose} aria-label="Close filters"
            className="grid h-[34px] w-[34px] place-items-center rounded-full bg-[var(--field-subtle)] text-[var(--field-ink)] transition active:scale-[0.96]">
            <X size={16} />
          </button>
        </div>
        {body}
      </aside>
    );
  }
  return (
    <Sheet title="Filters & sorting" onClose={onClose} wide variant="dropdown" flush>
      {body}
    </Sheet>
  );
}
