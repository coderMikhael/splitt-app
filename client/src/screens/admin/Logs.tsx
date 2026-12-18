import { useMemo, useState } from "react";
import { Code, Copy, FileText, Filter, Search } from "lucide-react";



import type { LogEntry, State } from "../../lib/types";
import { EmptyState, Pagination, Sheet, btnSoftClass, inputClass, searchInputClass, searchWrapClass } from "../../components/ui";
import { Collapse, staggerStyle } from "../../components/motion";

import { VERB_STYLES, formatLogTime, logDisplayId, logSearchText, logTarget, logTypeGroup, logTypeLabel, logVerb, parseLogChanges, type LogVerb } from "../../lib/logs";
import { LogChanges } from "../../components/LogChanges";
import { useIsTabletUp } from "../../lib/useMediaQuery";


/* ------------------------------------------------------------------ */
/* Logs — search, filters, multi-sort, pagination, detail sheet        */
/* ------------------------------------------------------------------ */

type SortKey = "time" | "action" | "actor" | "target";
const ALL_VERBS: LogVerb[] = ["CREATE", "UPDATE", "DELETE", "RESTORE", "RECONCILE", "SESSION"];
const ALL_TYPES = ["Transaction", "Config", "Session"] as const;

export function LogsSection({ state }: { state: State }) {
  const [query, setQuery] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  const [verbs, setVerbs] = useState<Set<LogVerb>>(new Set());
  const [types, setTypes] = useState<Set<string>>(new Set());
  const [actor, setActor] = useState("all");
  const [range, setRange] = useState("all");
  const [multiSort, setMultiSort] = useState(false);
  const [sortKeys, setSortKeys] = useState<Array<{ key: SortKey; dir: 1 | -1 }>>([
    { key: "time", dir: -1 },
  ]);
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(10);
  const [selected, setSelected] = useState<LogEntry | null>(null);

  const isTabletUp = useIsTabletUp();
  // Derived per log once per data load. Search used to rebuild
  // every log's search text (incl. JSON-parsing its diff) and the
  // sort re-parsed dates on every comparison, per keystroke.
  const derived = useMemo(() => new Map(state.logs.map((log) => [log.id, {
    verb: logVerb(log),
    target: logTarget(log),
    typeGroup: logTypeGroup(log),
    searchText: logSearchText(log),
    timeMs: new Date(log.createdAt).getTime(),
  }])), [state.logs]);

  const actors = useMemo(
    () => [...new Set(state.logs.map((l) => l.actor))].sort(),
    [state.logs],
  );
  const presentVerbs = useMemo(
    () => ALL_VERBS.filter((v) =>
      state.logs.some((l) => derived.get(l.id)?.verb === v)),
    [state.logs, derived],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const cutoff = range === "today"
      ? new Date().setHours(0, 0, 0, 0)
      : range === "7d" ? Date.now() - 7 * 86_400_000
      : range === "30d" ? Date.now() - 30 * 86_400_000
      : 0;
    const rows = state.logs.filter((log) => {
      const d = derived.get(log.id);
      return d !== undefined
        && (!q || d.searchText.includes(q))
        && (verbs.size === 0 || verbs.has(d.verb))
        && (types.size === 0 || types.has(d.typeGroup))
        && (actor === "all" || log.actor === actor)
        && d.timeMs >= cutoff;
    });
    const value = (log: LogEntry, key: SortKey): string | number => {
      const d = derived.get(log.id);
      return key === "time" ? d?.timeMs ?? 0
        : key === "action" ? d?.verb ?? ""
        : key === "actor" ? log.actor
        : d?.target ?? "";
    };
    return [...rows].sort((a, b) => {
      for (const { key, dir } of sortKeys) {
        const va = value(a, key), vb = value(b, key);
        const cmp = typeof va === "number" && typeof vb === "number"
          ? va - vb : String(va).localeCompare(String(vb));
        if (cmp !== 0) return cmp * dir;
      }
      return b.id - a.id;
    });
  }, [state.logs, derived, query, verbs, types, actor, range, sortKeys]);

  const paged = filtered.slice((page - 1) * perPage, page * perPage);
  const activeFilterCount = verbs.size + types.size
    + (actor !== "all" ? 1 : 0) + (range !== "all" ? 1 : 0);

  const toggleIn = <T,>(set: Set<T>, value: T): Set<T> => {
    const next = new Set(set);
    if (next.has(value)) next.delete(value); else next.add(value);
    return next;
  };
  const clickSort = (key: SortKey) => {
    setPage(1);
    setSortKeys((prev) => {
      const existing = prev.find((s) => s.key === key);
      if (!multiSort) {
        return [{ key, dir: existing && prev.length === 1 ? (existing.dir === 1 ? -1 : 1) : key === "time" ? -1 : 1 }];
      }
      if (existing) {
        return prev.map((s) => s.key === key
          ? { key, dir: (s.dir === 1 ? -1 : 1) as 1 | -1 } : s);
      }
      return [...prev, { key, dir: key === "time" ? -1 : 1 }];
    });
  };

  const checkChip = (label: string, checked: boolean, onToggle: () => void) => (
    <button key={label} type="button" role="checkbox" aria-checked={checked}
      aria-label={label} onClick={() => { onToggle(); setPage(1); }}
      className={`inline-flex min-h-9 items-center gap-2 rounded-[10px] px-3 text-[13px] font-semibold transition active:scale-95 ${
        checked
          ? "bg-[var(--field-dark)] text-[var(--on-field-dark)]"
          : "bg-[var(--field-subtle)] text-[var(--field-label)]"
      }`}>
      <span aria-hidden className={`grid h-4 w-4 place-items-center rounded-[4px] border text-[10px] ${
        checked ? "border-white/60 bg-white/20" : "border-[var(--field-border-strong)] bg-[var(--surface)]"
      }`}>
        {checked ? "✓" : ""}
      </span>
      {label}
    </button>
  );

  return (
    <div className="mt-4">
      <div className="flex items-center gap-2.5">
        <div className={`${searchWrapClass} min-w-0 flex-1`}>
          <Search size={16} className="shrink-0 text-[var(--field-placeholder)]" />
          <input aria-label="Search logs" placeholder="Search logs"
            className={searchInputClass} value={query}
            onChange={(e) => { setQuery(e.target.value); setPage(1); }} />
        </div>
        <button type="button" aria-expanded={showFilters}
          onClick={() => setShowFilters((v) => !v)}
          className={`${btnSoftClass} shrink-0`}>
          <Filter size={15} /> Filters
          {activeFilterCount > 0 && (
            <span key={activeFilterCount} className="animate-pop-in grid h-5 min-w-5 place-items-center rounded-full bg-[var(--field-dark)] px-1 text-[11px] font-extrabold text-[var(--on-field-dark)]">
              {activeFilterCount}
            </span>
          )}
        </button>
      </div>

      <Collapse open={showFilters}>
        <div className="mt-3 space-y-4 rounded-[var(--radius)] bg-[var(--surface)] p-4 shadow-sm">
          <div>
            <p className="mb-2 text-sm font-semibold text-[var(--field-label)]">Actions</p>
            <div className="flex flex-wrap gap-1.5">
              {presentVerbs.map((verb) =>
                checkChip(verb, verbs.has(verb), () => setVerbs(toggleIn(verbs, verb))))}
            </div>
          </div>
          <div>
            <p className="mb-2 text-sm font-semibold text-[var(--field-label)]">Type</p>
            <div className="flex flex-wrap gap-1.5">
              {ALL_TYPES.map((type) =>
                checkChip(type, types.has(type), () => setTypes(toggleIn(types, type))))}
            </div>
          </div>
          <div>
            <p className="mb-2 text-sm font-semibold text-[var(--field-label)]">Actor &amp; Range</p>
            <div className="flex flex-wrap gap-2">
              <select aria-label="Actor" className={`${inputClass} w-auto`}
                value={actor} onChange={(e) => { setActor(e.target.value); setPage(1); }}>
                <option value="all">All Actors</option>
                {actors.map((a) => <option key={a} value={a}>{a}</option>)}
              </select>
              <select aria-label="Time range" className={`${inputClass} w-auto`}
                value={range} onChange={(e) => { setRange(e.target.value); setPage(1); }}>
                <option value="all">All time</option>
                <option value="today">Today</option>
                <option value="7d">Last 7 days</option>
                <option value="30d">Last 30 days</option>
              </select>
            </div>
          </div>
          <div>
            <div className="mb-2 flex items-center justify-between gap-3">
              <p className="text-sm font-semibold text-[var(--field-label)]">Sort</p>
              <button type="button" role="switch" aria-checked={multiSort}
                aria-label="Multi-sort"
                onClick={() => {
                  setMultiSort((v) => !v);
                  if (multiSort) setSortKeys((prev) => prev.slice(0, 1));
                }}
                className="flex items-center gap-2 text-sm font-semibold text-[var(--field-label)]">
                Multi-sort
                <span className={`relative h-5 w-[34px] rounded-full border transition-colors ${
                  multiSort
                    ? "border-[var(--field-dark)] bg-[var(--field-dark)]"
                    : "border-[var(--field-border-strong)] bg-[var(--field-subtle)]"
                }`}>
                  <span key={multiSort ? "on" : "off"}
                    className="animate-squash-knob absolute top-[2px] left-[2px] h-3.5 w-3.5 rounded-full bg-white shadow"
                    style={{ "--knob-x": multiSort ? "14px" : "0px" } as React.CSSProperties} />
                </span>
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {([
                ["time", "Time"], ["action", "Action"],
                ["actor", "Actor"], ["target", "Target"],
              ] as Array<[SortKey, string]>).map(([key, label]) => {
                const idx = sortKeys.findIndex((s) => s.key === key);
                const active = idx >= 0;
                const dir = sortKeys[idx]?.dir;
                return (
                  <button key={key} type="button" aria-pressed={active}
                    aria-label={`Sort by ${label}`}
                    onClick={() => clickSort(key)}
                    className={`inline-flex min-h-9 items-center gap-1 rounded-full px-3.5 text-[13px] font-semibold transition active:scale-95 ${
                      active
                        ? "bg-[var(--field-dark)] text-[var(--on-field-dark)]"
                        : "border border-[var(--field-border)] bg-[var(--surface)] text-[var(--field-label)]"
                    }`}>
                    {label}
                    {active && <span key={dir} aria-hidden className="animate-icon-pop inline-block">{dir === 1 ? "↑" : "↓"}</span>}
                    {active && multiSort && sortKeys.length > 1 && (
                      <span aria-hidden className="text-[11px] opacity-75">{idx + 1}</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
          {activeFilterCount > 0 && (
            <button type="button"
              onClick={() => {
                setVerbs(new Set()); setTypes(new Set());
                setActor("all"); setRange("all"); setPage(1);
              }}
              className="text-sm font-bold text-[var(--accent)]">
              Clear filters
            </button>
          )}
        </div>
      </Collapse>

      {filtered.length === 0 ? (
        <div className="mt-4">
          <EmptyState title={state.logs.length === 0 ? "No logs yet" : "No logs match"}>

          </EmptyState>
        </div>
      ) : (
        <div className="mt-4 overflow-hidden rounded-[var(--radius)] bg-[var(--surface)] shadow-sm">
          {/* Desktop table, exactly the liked columns. */}
          {isTabletUp ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-[var(--border)] text-[13px] text-[var(--field-label)]">
                  <th className="px-5 py-4 font-semibold">Log ID</th>
                  <th className="px-5 py-4 font-semibold">Time</th>
                  <th className="px-5 py-4 font-semibold">Target</th>
                  <th className="px-5 py-4 font-semibold">Actor</th>
                  <th className="px-5 py-4 font-semibold">Action</th>
                  <th className="px-5 py-4 font-semibold">Summary</th>
                </tr>
              </thead>
              <tbody>
                {paged.map((log, li) => (
                  <tr key={log.id} onClick={() => setSelected(log)} style={staggerStyle(li)}
                    className="cursor-pointer border-b border-[var(--border)] transition last:border-0 hover:bg-[var(--field-hover)]">
                    <td className="px-5 py-4 font-mono text-[13px] font-semibold whitespace-nowrap text-[var(--text)]">
                      {logDisplayId(log)}
                    </td>
                    <td className="px-5 py-4 whitespace-nowrap text-[var(--dim)]">
                      {formatLogTime(log.createdAt)}
                    </td>
                    <td className="px-5 py-4">
                      <TargetChip log={log} />
                    </td>
                    <td className="px-5 py-4 whitespace-nowrap text-[var(--text)]">{log.actor}</td>
                    <td className="px-5 py-4"><VerbPill log={log} /></td>
                    <td className="px-5 py-4 text-[var(--dim)]">
                      {log.detail || "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          ) : (
          // Phone rows: the event first — what happened, on what,
          // by whom — readable at a glance; id/time recede.
          <div>
            {paged.map((log, i) => (
              <button key={log.id} type="button" onClick={() => setSelected(log)}
                aria-label={`${logVerb(log)} ${logTarget(log)} by ${log.actor}: ${log.detail}`}
                style={staggerStyle(i)}
                className={`animate-fade block w-full px-4 py-3 text-left transition active:scale-[0.99] ${
                  i > 0 ? "border-t border-[var(--border)]" : ""
                }`}>
                <span className="flex items-start gap-2">
                  <VerbPill log={log} />
                  <span className="min-w-0 flex-1 text-[15px] leading-snug font-bold text-[var(--text)]">
                    {log.detail || log.action}
                  </span>
                </span>
                <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                  <TargetChip log={log} />
                  <span className="text-[13px] font-semibold text-[var(--field-ink)]">
                    {log.actor}
                  </span>
                  <span className="text-xs text-[var(--dim)]">
                    {formatLogTime(log.createdAt)}
                  </span>
                  <span className="ml-auto font-mono text-[11px] text-[var(--dim)]">
                    {logDisplayId(log)}
                  </span>
                </span>
              </button>
            ))}
          </div>
          )}
          <div className="border-t border-[var(--border)]">
            <Pagination total={filtered.length} page={page} perPage={perPage}
              onPage={setPage} onPerPage={setPerPage} />
          </div>
        </div>
      )}

      {selected && (
        <LogDetailSheet log={selected} onClose={() => setSelected(null)}
          onFilterTarget={() => {
            setQuery(logTarget(selected));
            setPage(1);
            setSelected(null);
          }} />
      )}
    </div>
  );
}

function TargetChip({ log }: { log: LogEntry }) {
  const target = logTarget(log);
  if (target === "—") return <span className="text-[var(--dim)]">—</span>;
  return (
    <span className="rounded-full bg-[#e3ecfd] px-1.5 py-0.5 font-mono text-xs font-bold whitespace-nowrap text-[#1d4ed8]">
      {target}
    </span>
  );
}

function VerbPill({ log }: { log: LogEntry }) {
  const verb = logVerb(log);
  return (
    <span className="rounded-full px-2 py-0.5 text-[11px] font-bold tracking-wide whitespace-nowrap"
      style={{ backgroundColor: VERB_STYLES[verb].bg, color: VERB_STYLES[verb].fg }}>
      {verb}
    </span>
  );
}

function LogDetailSheet({ log, onClose, onFilterTarget }: {
  log: LogEntry; onClose: () => void; onFilterTarget: () => void;
}) {
  const [showRaw, setShowRaw] = useState(false);
  const [copied, setCopied] = useState(false);
  const changes = parseLogChanges(log);
  const rawJson = JSON.stringify({
    logId: logDisplayId(log),
    target: logTarget(log),
    type: logTypeLabel(log),
    action: log.action,
    verb: logVerb(log),
    actor: log.actor,
    summary: log.detail,
    changes,
    createdAt: log.createdAt,
  }, null, 2);

  const detailRow = (label: string, value: string, mono = false) => (
    <div className="flex items-baseline justify-between gap-4 py-1.5">
      <span className="text-sm text-[var(--dim)]">{label}</span>
      <span className={`text-right text-sm font-semibold text-[var(--field-ink)] ${mono ? "font-mono" : ""}`}>
        {value}
      </span>
    </div>
  );

  return (
    <Sheet
      title={(
        <span className="flex items-center gap-2.5">
          <span className="grid h-9 w-9 place-items-center rounded-full bg-[#dcf2e3] text-[#15803d]">
            <FileText size={17} />
          </span>
          <span>
            <span className="block leading-tight">{logTarget(log)}</span>
            <span className="block text-[11px] font-bold tracking-wider text-[var(--dim)]">
              {logTypeLabel(log)} · {logVerb(log)}
            </span>
          </span>
        </span>
      )}
      onClose={onClose}>
      <div className="space-y-[18px]">
        <div>
          <h3 className="font-display text-xl leading-snug font-extrabold text-[var(--field-ink)]">
            {log.detail || log.action}
          </h3>
          <p className="mt-1 text-sm text-[var(--dim)]">
            {formatLogTime(log.createdAt)}
          </p>
        </div>
        <div className="grid grid-cols-3 gap-2">
          <button type="button" onClick={onFilterTarget}
            className="flex flex-col items-center gap-1.5 rounded-[14px] border border-[var(--field-border)] bg-[var(--surface)] px-2 py-3 text-[13px] font-semibold text-[var(--field-ink)] transition active:scale-95">
            <Filter size={17} /> Filter Target
          </button>
          <button type="button" aria-pressed={showRaw}
            onClick={() => setShowRaw((v) => !v)}
            className={`flex flex-col items-center gap-1.5 rounded-[14px] border px-2 py-3 text-[13px] font-semibold transition active:scale-95 ${
              showRaw
                ? "border-[var(--field-dark)] bg-[var(--field-dark)] text-[var(--on-field-dark)]"
                : "border-[var(--field-border)] bg-[var(--surface)] text-[var(--field-ink)]"
            }`}>
            <Code size={17} /> Raw JSON
          </button>
          <button type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(rawJson).catch(() => undefined);
              setCopied(true);
            }}
            className="flex flex-col items-center gap-1.5 rounded-[14px] border border-[var(--field-border)] bg-[var(--surface)] px-2 py-3 text-[13px] font-semibold text-[var(--field-ink)] transition active:scale-95">
            <Copy size={17} /> {copied ? "Copied" : "Copy JSON"}
          </button>
        </div>
        {showRaw && (
          <pre className="animate-fade overflow-x-auto rounded-[14px] bg-[var(--field-subtle)] p-3.5 font-mono text-xs leading-relaxed text-[var(--field-ink)]">
            {rawJson}
          </pre>
        )}
        <div>
          <h4 className="font-display mb-1 font-bold text-[var(--field-ink)]">Details</h4>
          {detailRow("Log ID", logDisplayId(log), true)}
          {detailRow("Actor", log.actor)}
          {detailRow("Target Type", logTypeLabel(log))}
          {detailRow("Target", logTarget(log), true)}
          {detailRow("Action", logVerb(log))}
          {detailRow("Stored action", log.action, true)}
        </div>
        {changes.length > 0 && (
          <div>
            <h4 className="font-display mb-2 font-bold text-[var(--field-ink)]">Changes</h4>
            <LogChanges changes={changes} />
          </div>
        )}
      </div>
    </Sheet>
  );
}

