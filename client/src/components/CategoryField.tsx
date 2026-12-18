// Categories as a real field, not a wall of chips: type to search,
// tap to multi-select (order matters — first selected is the main
// category), and create a new category right from the form when the
// typed name doesn't exist yet. The dropdown floats over the form, so
// the field's height never changes while picking.
import { useMemo, useRef, useState, type CSSProperties } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Plus, X } from "lucide-react";
import { api } from "../api";
import type { Category } from "../lib/types";
import { CATEGORY_ICONS, CategoryIcon, errorClass, suggestIcon, useAutoVanish } from "./ui";
import { actionFields } from "@hatch/space-sdk/fields";
import type { Actions } from "../../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();

const CREATE_COLORS = [
  "#FF6B1A", "#16A34A", "#2563EB", "#9333EA", "#DB2777",
  "#0891B2", "#CA8A04", "#DC2626", "#4F46E5", "#0D9488",
];

export function CategoryField({
  categories, selectedIds, onChange, actorId,
}: {
  categories: Category[];
  selectedIds: number[];
  onChange: (ids: number[]) => void;
  actorId: number;
}) {
  const queryClient = useQueryClient();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  useAutoVanish(error, () => setError(""));
  // Categories created from this form, shown immediately even before
  // the refreshed state lands.
  const [created, setCreated] = useState<Category[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  const all = useMemo(() => {
    const known = new Set(categories.map((c) => c.id));
    return [...categories, ...created.filter((c) => !known.has(c.id))];
  }, [categories, created]);
  const byId = new Map(all.map((c) => [c.id, c]));

  const q = query.trim().toLowerCase();
  const filtered = q
    ? all.filter((c) =>
        c.name.toLowerCase().includes(q)
        || c.aliases.toLowerCase().split(",").some((a) => a.trim().includes(q)))
    : all;
  const exact = all.find((c) => c.name.trim().toLowerCase() === q);

  const toggle = (id: number) => {
    onChange(selectedIds.includes(id)
      ? selectedIds.filter((x) => x !== id)
      : [...selectedIds, id]);
  };

  const create = async () => {
    const name = query.trim();
    if (!name || creating) return;
    if (exact) {
      if (!selectedIds.includes(exact.id)) onChange([...selectedIds, exact.id]);
      setQuery("");
      return;
    }
    setCreating(true);
    setError("");
    try {
      // Icon must be unique per category (server enforces it): take the
      // name-suggested icon when free, else the first unused one.
      const usedIcons = new Set(all.map((c) => c.icon));
      const suggested = suggestIcon(name);
      const icon = suggested && !usedIcons.has(suggested)
        ? suggested
        : Object.keys(CATEGORY_ICONS).find((k) => !usedIcons.has(k)) ?? "tag";
      const color = CREATE_COLORS[
        [...name].reduce((s, ch) => s + ch.charCodeAt(0), 0) % CREATE_COLORS.length
      ] ?? CREATE_COLORS[0] as string;
      const { id } = await api.saveCategory({
        actorId, id: null, name, icon, color, aliases: "",
      });
      setCreated((list) => [...list, { id, name, icon, color, aliases: "", active: true }]);
      onChange([...selectedIds, id]);
      setQuery("");
      void queryClient.invalidateQueries({ queryKey: ["state"] });
      inputRef.current?.focus({ preventScroll: true });
    } catch (e) {
      setError(e instanceof Error && e.message
        ? e.message
        : "Couldn't create that category — try again.");
    } finally {
      setCreating(false);
    }
  };

  return (
    <div
      // Suggestion/remove taps are part of typing here: keep the
      // field focused (App's no-jump guard honours data-keep-focus).
      data-keep-focus
      className="relative"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <p className="mb-[5px] text-[13px] font-semibold text-[var(--field-label)]">
        Categories
      </p>
      <div
        className="flex min-h-[42px] flex-wrap items-center gap-1.5 rounded-[11px] border border-[var(--field-border)] bg-[var(--field-bg)] px-2 py-1.5 transition-[border-color,background-color,box-shadow] duration-300 focus-within:border-[var(--field-dark)] focus-within:shadow-[0_10px_28px_rgba(22,19,15,0.13)] focus-within:bg-[var(--field-bg-focus)]"
        onClick={() => inputRef.current?.focus({ preventScroll: true })}
      >
        {selectedIds.map((id, order) => {
          const c = byId.get(id);
          if (!c) return null;
          return (
            <span key={id}
              className="animate-chip-in flex items-center gap-1 rounded-full bg-[var(--field-dark)] py-0.5 pr-1 pl-0.5 text-[13px] font-medium text-[var(--on-field-chip)]">
              <CategoryIcon icon={c.icon} color={c.color} size={22} />
              {c.name}
              <span key={order} className="animate-pop-in grid h-4 w-4 place-items-center rounded-full bg-[var(--accent)] text-[10px] font-extrabold text-white">
                {order + 1}
              </span>
              <button type="button" aria-label={`Remove category ${c.name}`}
                onClick={(e) => { e.stopPropagation(); toggle(id); }}
                className="grid h-5 min-h-5 w-5 min-w-0 place-items-center rounded-full transition active:scale-90">
                <X size={12} />
              </button>
            </span>
          );
        })}
        <input
          {...FIELDS.saveCategory.name}
          ref={inputRef}
          aria-label="Categories — search, select, or create"
          className="min-h-8 min-w-[130px] flex-1 bg-transparent px-1 text-base text-[var(--field-ink)] outline-none"
          value={query}
          onChange={(e) => { setQuery(e.target.value); setOpen(true); setError(""); }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (q) void create();
            } else if (e.key === "Escape" && open) {
              e.stopPropagation();
              setOpen(false);
            } else if (e.key === "Backspace" && query === "" && selectedIds.length > 0) {
              onChange(selectedIds.slice(0, -1));
            }
          }}
        />
      </div>

      {open && (
        <div className="animate-origin absolute inset-x-0 top-full z-20 mt-1 max-h-64 overflow-y-auto overscroll-contain rounded-[14px] border border-[var(--field-border)] bg-[var(--surface)] p-1.5 shadow-xl" style={{ "--origin-x": "24px", "--origin-y": "0%" } as CSSProperties}>
          {filtered.map((c) => {
            const order = selectedIds.indexOf(c.id);
            const selected = order >= 0;
            return (
              <button key={c.id} type="button" aria-pressed={selected}
                aria-label={`Category ${c.name}${selected ? `, selected ${order + 1}` : ""}`}
                onClick={() => toggle(c.id)}
                className="flex w-full items-center gap-2 rounded-[10px] px-2 py-1.5 text-left transition duration-150 hover:bg-[var(--field-hover)] active:scale-[0.99]">
                <CategoryIcon icon={c.icon} color={c.color} size={28} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold text-[var(--field-ink)]">
                    {c.name}
                  </span>
                </span>
                {selected && (
                  <span className="animate-pop-in flex items-center gap-1 text-[var(--field-ink)]">
                    <span className="grid h-4 w-4 place-items-center rounded-full bg-[var(--accent)] text-[10px] font-extrabold text-white">
                      {order + 1}
                    </span>
                    <Check size={16} />
                  </span>
                )}
              </button>
            );
          })}
          {filtered.length === 0 && !q && (
            <p className="px-2 py-2 text-sm text-[var(--dim)]">No categories yet.</p>
          )}
          {q !== "" && !exact && (
            <button type="button" disabled={creating}
              aria-label={`Create category ${query.trim()}`}
              onClick={() => void create()}
              className="flex w-full items-center gap-2 rounded-[10px] px-2 py-2 text-left transition duration-150 hover:bg-[var(--field-hover)] active:scale-[0.99] disabled:opacity-40">
              <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-[var(--field-dark)] text-[var(--on-field-dark)]">
                <Plus size={15} />
              </span>
              <span className="text-sm font-semibold text-[var(--field-ink)]">
                {creating ? "Creating…" : <>Create “{query.trim()}”</>}
              </span>
            </button>
          )}
        </div>
      )}
      {error && <p role="alert" className={`${errorClass} mt-1.5`}>{error}</p>}
    </div>
  );
}
