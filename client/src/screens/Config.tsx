// Config: payment cards exactly as in the HTML preview — a horizontal
// rail of full cards (84% wide, snap-scrolling; grid on desktop),
// everything visible with Edit / Replace / Archive on the card face,
// no tap-to-open needed. Admins pick whose cards to see from a
// multi-select people dropdown. Then categories and the Admin entry.
// Identity/sign-out is the compact chip App shows throughout.
// Card face/rail: ./config/Card.tsx · sheets: ./config/Sheets.tsx
import { useEffect, useMemo, useState } from "react";
import {
  Check, ChevronDown, Plus, Search, ShieldCheck, Users,
} from "lucide-react";
import { api } from "../api";
import type { Category, PaymentMethod, State, User } from "../lib/types";
import {
  LOCK_MINUTE_OPTIONS, biometricAvailability, biometricEnrolledUserId,
  biometricLabel, biometricLockMinutes, disableBiometric, enrolBiometric,
  setBiometricLockMinutes, type BiometricAvailability,
} from "../lib/biometric";
import {
  Avatar, AvatarStack, CategoryIcon, Chip, PAGE_FRAME, SectionTitle,
  SwitchRow, btnDarkClass, errorClass, searchInputClass, searchWrapClass,
  useAutoVanish,
} from "../components/ui";
import { Collapse, staggerStyle } from "../components/motion";
import { RailCard, cardIdLabel } from "./config/Card";
import { CardDetailSheet, CategorySheet, MethodSheet } from "./config/Sheets";

export function Config({
  state, currentUser, onChanged, onOpenAdmin,
}: {
  state: State;
  currentUser: User;
  onChanged: () => void;
  onOpenAdmin: () => void;
}) {
  const isAdmin = currentUser.role === "admin";
  // Whose cards to show (admins): a multi-select of people, defaulting
  // to just you — "My cards". Selecting everyone is "All cards".
  const [cardOwnerIds, setCardOwnerIds] = useState<number[]>([currentUser.id]);
  const [openCardId, setOpenCardId] = useState<number | null>(null);
  const [editingMethod, setEditingMethod] = useState<PaymentMethod | "new" | null>(null);
  const [replacingMethod, setReplacingMethod] = useState<PaymentMethod | null>(null);
  const [editingCategory, setEditingCategory] = useState<Category | "new" | null>(null);
  const [showInactive, setShowInactive] = useState(false);
  // Face ID / fingerprint unlock setup for this device. The
  // Sign-in section is always shown: hiding it wherever setup
  // can't run left no way to find or set up biometrics at all.
  // The row states which case this device/window is in.
  const [biometricState, setBiometricState] =
    useState<BiometricAvailability | "checking">("checking");
  const [biometricOn, setBiometricOn] = useState(
    () => biometricEnrolledUserId() === currentUser.id);
  const [biometricBusy, setBiometricBusy] = useState(false);
  useEffect(() => {
    void biometricAvailability().then(setBiometricState);
  }, []);
  const [lockMinutes, setLockMinutes] = useState(biometricLockMinutes);
  const [biometricError, setBiometricError] = useState("");
  useAutoVanish(biometricError, () => setBiometricError(""));
  const toggleBiometric = (on: boolean) => {
    if (!on) {
      disableBiometric();
      setBiometricOn(false);
      return;
    }
    setBiometricError("");
    setBiometricBusy(true);
    void enrolBiometric(currentUser.id, currentUser.name)
      .then(() => setBiometricOn(true))
      .catch((error: unknown) => {
        setBiometricOn(false);
        setBiometricError(error instanceof Error && error.message
          ? error.message
          : `${biometricLabel()} enrolment didn't finish.`);
      })
      .finally(() => setBiometricBusy(false));
  };
  // No internal explanations in the hint: where setup can't
  // run, the row simply says it isn't available here.
  const biometricHint = biometricOn
    ? `On for this device — Splitt asks for ${biometricLabel()} when it opens and after ${lockMinutes} minutes away.`
    : biometricState === "available"
      ? `Turn on and confirm with ${biometricLabel()}. Next time Splitt opens on this device, ${biometricLabel()} unlocks it — no password.`
      : biometricState === "checking"
        ? "Checking this device…"
        : biometricState === "blocked"
          ? `${biometricLabel()} can't be set up here.`
          : `${biometricLabel()} isn't available on this device.`;

  const visibleMethods = state.paymentMethods.filter((m) => {
    if (!isAdmin) return m.ownerId === currentUser.id || m.ownerId === null;
    if (cardOwnerIds.length === 0) return false;
    // Everyone selected = All cards, including shared and any card
    // whose owner is no longer in the people list.
    if (state.users.every((u) => cardOwnerIds.includes(u.id))) return true;
    if (m.ownerId === null) return cardOwnerIds.includes(currentUser.id);
    return cardOwnerIds.includes(m.ownerId);
  });
  const activeCards = visibleMethods.filter((m) => m.active);
  const inactiveCards = visibleMethods.filter((m) => !m.active);
  const openCard = state.paymentMethods.find((m) => m.id === openCardId) ?? null;
  // Entry count per category in one pass (was a full transaction
  // filter per tile on every render).
  const categoryCounts = useMemo(() => {
    const counts = new Map<number, number>();
    for (const t of state.transactions) {
      for (const id of t.categoryIds) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  }, [state.transactions]);

  return (
    <div className={`${PAGE_FRAME} pt-5 pb-36 lg:pb-20`}>
      {/* Cards sit high: first section, tight under the title. */}
      <SectionTitle className="mb-3" action={
        <button type="button" onClick={() => setEditingMethod("new")}
          aria-label="Add card"
          className="flex items-center gap-1 rounded-full bg-[var(--field-dark)] px-4 py-2 text-sm font-bold text-[var(--on-field-dark)] transition active:scale-95">
          <Plus size={15} strokeWidth={2.8} /> Card
        </button>
      }>
        <span className="flex items-center gap-2">
          Cards
          <span key={activeCards.length} className="animate-pop-in rounded-full bg-[var(--field-subtle)] px-2 py-0.5 text-xs font-bold text-[var(--field-label)]">
            {activeCards.length}
          </span>
        </span>
      </SectionTitle>

      {isAdmin && (
        <div>
        <CardOwnerDropdown
          users={state.users}
          methods={state.paymentMethods}
          currentUserId={currentUser.id}
          selectedIds={cardOwnerIds}
          onChange={setCardOwnerIds}
        />
        </div>
      )}

      {activeCards.length === 0 && inactiveCards.length === 0 ? (
        <p className="rounded-[var(--radius)] border-2 border-dashed border-[var(--border)] px-5 py-8 text-center text-sm font-semibold text-[var(--dim)]">
          {isAdmin && cardOwnerIds.length === 0
            ? "No one selected"
            : "No cards yet"}
        </p>
      ) : (
        <>
          {/* Preview cards rail: full cards side by side, snap
              scrolling on the phone, grid on desktop. Everything is
              visible; Edit / Replace / Archive sit on the card. */}
          <div aria-label="Cards"
            className="-mx-5 flex snap-x snap-proximity scroll-px-5 gap-4 overflow-x-auto overscroll-x-contain px-5 pt-1 pb-4 [scrollbar-width:none] [touch-action:pan-x_pan-y] sm:-mx-6 sm:scroll-px-6 sm:px-6 [&::-webkit-scrollbar]:hidden">
            {activeCards.map((method, ci) => (
              <div key={method.id} style={staggerStyle(ci)}
                className="animate-fade min-w-0 flex-[0_0_84%] snap-start sm:flex-[0_0_320px]">
                <RailCard state={state} method={method}
                  onOpen={() => setOpenCardId(method.id)}
                  onEdit={() => setEditingMethod(method)}
                  onReplace={() => setReplacingMethod(method)}
                  onArchive={() => {
                    void api.deactivatePaymentMethod({
                      actorId: currentUser.id, id: method.id,
                    }).then(onChanged).catch(() => undefined);
                  }} />
              </div>
            ))}
            <div className="min-w-0 flex-[0_0_84%] snap-start sm:flex-[0_0_320px]">
              <button type="button" onClick={() => setEditingMethod("new")}
                aria-label="Add card"
                className="flex aspect-[1.6/1] w-full flex-col items-center justify-center gap-2 rounded-[18px] border-[1.5px] border-dashed border-[var(--field-border-strong)] bg-[var(--surface)] text-[var(--dim)] transition active:scale-[0.99]">
                <span className="grid h-[38px] w-[38px] place-items-center rounded-full bg-[var(--field-subtle)]">
                  <Plus size={20} />
                </span>
                <span className="text-[13px] font-semibold">Add card</span>
              </button>
            </div>
          </div>

          {inactiveCards.length > 0 && (
            <div className="mt-1">
              <button type="button" onClick={() => setShowInactive((v) => !v)}
                aria-expanded={showInactive}
                aria-label={`Archived cards, ${inactiveCards.length}. ${showInactive ? "Hide" : "Show"}`}
                className="flex min-h-11 w-full items-center justify-between rounded-[13px] border border-[var(--field-border)] bg-[var(--surface)] px-[15px] text-[13px] font-semibold text-[var(--field-label)] shadow-sm transition active:scale-[0.99]">
                <span>Archived ({inactiveCards.length})</span>
                <span className="text-xs text-[var(--dim)]">
                  {showInactive ? "Hide" : "Show"}
                </span>
              </button>
              <Collapse open={showInactive}>
                <div className="mt-1.5 overflow-hidden rounded-[13px] border border-[var(--field-border)] bg-[var(--surface)]">
                  {inactiveCards.map((method, i) => {
                    const replacement = state.paymentMethods.find(
                      (m) => m.id === method.replacedById,
                    );
                    return (
                      <div key={method.id}
                        className={`flex items-center justify-between gap-2.5 px-[15px] py-2.5 text-[13px] ${i > 0 ? "border-t border-[var(--field-border)]" : ""}`}>
                        <button type="button" onClick={() => setOpenCardId(method.id)}
                          aria-label={`Open archived card ${method.label}`}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left">
                          <span className="shrink-0 font-mono text-[11px] font-semibold text-[var(--dim)]">
                            {cardIdLabel(method)}
                          </span>
                          <span className="min-w-0 truncate font-medium text-[var(--field-label)] line-through">
                            {method.label}
                          </span>
                          {method.last4 && (
                            <span className="money shrink-0 text-[var(--dim)]">
                              •••• {method.last4}
                            </span>
                          )}
                          {replacement && (
                            <span className="min-w-0 truncate text-[var(--dim)]">
                              → {replacement.label}
                            </span>
                          )}
                        </button>
                        <button type="button"
                          aria-label={`Restore card ${method.label}`}
                          onClick={() => {
                            void api.savePaymentMethod({
                              actorId: currentUser.id, id: method.id,
                              ownerId: method.ownerId, label: method.label,
                              last4: method.last4,
                              color: method.color, styleIcon: method.styleIcon,
                              aliases: method.aliases,
                              reconcilable: method.reconcilable, active: true,
                            }).then(onChanged).catch(() => undefined);
                          }}
                          className="shrink-0 rounded-full bg-[var(--field-subtle)] px-3 py-1.5 text-[12.5px] font-semibold text-[var(--field-ink)] transition active:scale-95">
                          Restore
                        </button>
                      </div>
                    );
                  })}
                </div>
              </Collapse>
            </div>
          )}
        </>
      )}

      <SectionTitle>Categories</SectionTitle>
      {/* Pastel category tiles (mockup): icon, name, real entry count.
          Tile tint derives from each category's own colour. */}
      <div className="grid grid-cols-3 gap-3.5 sm:grid-cols-4 lg:grid-cols-6">
        {/* Adding lives at the top of the grid, first tile — not
            after scrolling past every category. */}
        <button type="button" onClick={() => setEditingCategory("new")}
          aria-label="New category" style={staggerStyle(0)}
          className="animate-row-in flex min-h-28 min-w-0 flex-col items-start rounded-[24px] border-2 border-dashed border-[var(--border)] bg-[var(--surface)] p-3.5 text-left transition active:scale-[0.98] sm:p-4">
          <span className="grid h-[46px] w-[46px] place-items-center rounded-2xl bg-[var(--ink-card)] text-[var(--on-ink)]">
            <Plus size={22} strokeWidth={2.8} />
          </span>
          <span className="mt-auto pt-6">
            <span className="font-display block text-base leading-tight font-extrabold break-words text-[var(--text)] sm:text-lg">
              New category
            </span>
                      </span>
        </button>
        {state.categories.map((category, ci) => {
          const entries = categoryCounts.get(category.id) ?? 0;
          return (
            <button key={category.id} type="button" onClick={() => setEditingCategory(category)}
              aria-label={`Edit category ${category.name}, ${entries} ${entries === 1 ? "entry" : "entries"}${category.active ? "" : ", inactive"}`}
              style={{ backgroundColor: `${category.color}2e`, ...staggerStyle(ci + 1) }}
              className={`animate-row-in flex min-h-28 min-w-0 flex-col items-start overflow-hidden rounded-[24px] p-3.5 text-left transition active:scale-[0.98] sm:p-4 ${category.active ? "" : "opacity-50 saturate-50"}`}
              >
              <CategoryIcon icon={category.icon} color={category.color} size={46} />
              <span className="mt-auto w-full min-w-0 pt-4">
                <span className="font-display block text-base leading-tight font-extrabold [overflow-wrap:anywhere] text-[var(--text)] sm:text-lg">
                  {category.name}
                </span>
                <span className="block text-sm font-semibold text-[var(--dim)]">
                  {entries} {entries === 1 ? "entry" : "entries"}
                  {category.active ? "" : " · Inactive"}
                </span>
              </span>
            </button>
          );
        })}
      </div>

      <SectionTitle>Sign-in</SectionTitle>
      <SwitchRow label={`Unlock with ${biometricLabel()}`}
        hint={biometricHint}
        checked={biometricOn} onChange={toggleBiometric}
        disabled={biometricBusy
          || (!biometricOn && biometricState !== "available")} />
      {biometricError && (
        <p role="alert" className={`mt-3 ${errorClass}`}>{biometricError}</p>
      )}
      {biometricOn && (
        <div className="mt-3 flex items-center gap-3 rounded-[16px] border border-[var(--field-border)] bg-[var(--surface)] px-4 py-3.5">
          <span className="flex-1 text-sm font-semibold text-[var(--field-ink)]">
            Lock after
          </span>
          <div className="flex gap-1.5" role="radiogroup" aria-label="Lock after">
            {LOCK_MINUTE_OPTIONS.map((minutes) => (
              <button key={minutes} type="button" role="radio"
                aria-checked={lockMinutes === minutes}
                onClick={() => {
                  setLockMinutes(minutes);
                  setBiometricLockMinutes(minutes);
                }}
                className={`rounded-full px-3 py-1.5 text-sm font-bold transition active:scale-95 ${
                  lockMinutes === minutes
                    ? "bg-[var(--ink-card)] text-[var(--on-ink)]"
                    : "bg-[var(--surface-2)] text-[var(--dim)]"
                }`}>
                {minutes}m
              </button>
            ))}
          </div>
        </div>
      )}

      {isAdmin && (
        <>
          <SectionTitle>Admin</SectionTitle>
          <button type="button" onClick={onOpenAdmin}
            className="animate-row-in flex w-full items-center gap-4 rounded-[var(--radius)] bg-[var(--surface)] p-5 text-left shadow-sm transition active:scale-[0.99]">
            <span className="grid h-11 w-11 place-items-center rounded-2xl bg-[#8B5CF622] text-[#8B5CF6]">
              <ShieldCheck size={20} />
            </span>
            <span className="flex-1">
              <span className="font-display block font-bold text-[var(--text)]">Admin Console</span>
            </span>
          </button>
        </>
      )}

      {openCard && (
        <CardDetailSheet state={state} currentUser={currentUser} method={openCard}
          onClose={() => setOpenCardId(null)}
          onEdit={() => setEditingMethod(openCard)}
          onReplace={() => setReplacingMethod(openCard)}
          onChanged={onChanged} />
      )}
      {editingMethod && (
        <MethodSheet state={state} currentUser={currentUser}
          method={editingMethod === "new" ? null : editingMethod}
          onClose={() => setEditingMethod(null)}
          onSaved={() => { setEditingMethod(null); onChanged(); }} />
      )}
      {replacingMethod && (
        <MethodSheet state={state} currentUser={currentUser}
          method={replacingMethod} replacing
          onClose={() => setReplacingMethod(null)}
          onSaved={() => { setReplacingMethod(null); setOpenCardId(null); onChanged(); }} />
      )}
      {editingCategory && (
        <CategorySheet state={state} currentUser={currentUser}
          category={editingCategory === "new" ? null : editingCategory}
          onClose={() => setEditingCategory(null)}
          onSaved={() => { setEditingCategory(null); onChanged(); }} />
      )}
    </div>
  );
}

/**
 * Whose cards to show, as a dropdown with multi-select on people's
 * names — same field logic as Categories (search + toggle rows in a
 * floating panel), instead of a row of single-select chips that grows
 * with every person. "My cards" / "All cards" stay as one-tap presets;
 * any other combination shows the union of the selected people's cards.
 */
function CardOwnerDropdown({ users, methods, currentUserId, selectedIds, onChange }: {
  users: User[];
  methods: PaymentMethod[];
  currentUserId: number;
  selectedIds: number[];
  onChange: (ids: number[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const selected = new Set(selectedIds);
  const selectedUsers = users.filter((u) => selected.has(u.id));
  const mineOnly = selectedIds.length === 1 && selectedIds[0] === currentUserId;
  const allSelected = users.length > 0 && users.every((u) => selected.has(u.id));
  const displayName = (u: User) => (u.id === currentUserId ? "You" : u.name);

  const first = selectedUsers[0];
  const summary = selectedUsers.length === 0
    ? "No one selected"
    : allSelected
      ? "All cards"
      : mineOnly
        ? "My cards"
        : selectedUsers.length === 1 && first
          ? `${first.name}'s cards`
          : selectedUsers.length === 2
            ? selectedUsers.map(displayName).join(" + ")
            : `${selectedUsers.slice(0, 2).map(displayName).join(", ")} +${selectedUsers.length - 2} more`;

  // You first, then active people, then inactive (their cards are
  // still reachable here, as they were under "All cards").
  const ordered = [...users].sort((a, b) =>
    (a.id === currentUserId ? 0 : 1) - (b.id === currentUserId ? 0 : 1)
    || (a.active ? 0 : 1) - (b.active ? 0 : 1));
  const q = query.trim().toLowerCase();
  const filtered = q
    ? ordered.filter((u) =>
        u.name.toLowerCase().includes(q)
        || u.aliases.toLowerCase().split(",").some((a) => a.trim().includes(q)))
    : ordered;

  const toggle = (id: number) => {
    onChange(selected.has(id)
      ? selectedIds.filter((x) => x !== id)
      : [...selectedIds, id]);
  };
  const activeCount = (userId: number) =>
    methods.filter((m) => m.ownerId === userId && m.active).length;

  return (
    <div
      className="relative z-[35] mb-2.5"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setOpen(false);
          setQuery("");
        }
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          setOpen(false);
          setQuery("");
        }
      }}
    >
      <button type="button" aria-expanded={open}
        aria-label={`Whose cards: ${summary}. Choose people`}
        onClick={() => setOpen((v) => !v)}
        className={`flex h-[42px] w-full items-center gap-2.5 rounded-[11px] border px-[13px] text-left transition-[border-color,background-color] duration-150 active:scale-[0.99] ${
          open
            ? "border-[var(--field-dark)] bg-[var(--field-bg-focus)]"
            : "border-[var(--field-border)] bg-[var(--field-bg)]"
        }`}>
        {selectedUsers.length > 0 ? (
          <AvatarStack users={selectedUsers} size={26} max={4} />
        ) : (
          <span className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-full bg-[var(--surface-2)] text-[var(--dim)]">
            <Users size={14} />
          </span>
        )}
        <span key={summary} className="animate-chip-in min-w-0 flex-1 truncate text-base font-medium text-[var(--field-ink)]">
          {summary}
        </span>
        {selectedUsers.length > 1 && !allSelected && (
          <span className="shrink-0 rounded-full bg-[var(--field-subtle)] px-2 py-0.5 text-xs font-bold text-[var(--field-label)]">
            {selectedUsers.length} people
          </span>
        )}
        <ChevronDown size={16}
          className={`shrink-0 text-[var(--field-placeholder)] transition-transform duration-200 ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div className="animate-origin absolute inset-x-0 top-full mt-1.5 rounded-[14px] border border-[var(--field-border)] bg-[var(--surface)] p-1.5 shadow-xl">
          <div className="flex flex-wrap gap-1.5 px-1 pt-1 pb-2">
            <Chip active={mineOnly} onClick={() => onChange([currentUserId])}>My cards</Chip>
            <Chip active={allSelected} onClick={() => onChange(users.map((u) => u.id))}>
              All cards
            </Chip>
          </div>
          <div className={`${searchWrapClass} mx-1 mb-1.5`}>
            <Search size={16} className="shrink-0 text-[var(--field-placeholder)]" />
            <input aria-label="Search people"
              className={searchInputClass}
              value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          <div className="max-h-60 overflow-y-auto overscroll-contain" role="group" aria-label="People">
            {filtered.map((u) => {
              const isSelected = selected.has(u.id);
              const count = activeCount(u.id);
              const sub = [
                u.id === currentUserId ? "You" : null,
                u.active ? null : "Inactive",
                count === 0 ? "No active cards" : `${count} ${count === 1 ? "card" : "cards"}`,
              ].filter(Boolean).join(" · ");
              return (
                <button key={u.id} type="button" aria-pressed={isSelected}
                  aria-label={`${u.name}${u.id === currentUserId ? ", you" : ""}, ${sub}`}
                  onClick={() => toggle(u.id)}
                  className={`flex w-full items-center gap-2.5 rounded-[10px] px-2 py-2 text-left transition duration-150 hover:bg-[var(--field-hover)] active:scale-[0.99] ${
                    isSelected ? "bg-[var(--field-subtle)]" : ""
                  }`}>
                  <Avatar user={u} size={32} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-[var(--field-ink)]">
                      {u.name}
                    </span>
                    <span className="block truncate text-xs text-[var(--field-placeholder)]">
                      {sub}
                    </span>
                  </span>
                  <span aria-hidden
                    className={`grid h-6 w-6 shrink-0 place-items-center rounded-[7px] border transition-colors duration-150 ${
                      isSelected
                        ? "border-[var(--field-dark)] bg-[var(--field-dark)] text-[var(--on-field-dark)]"
                        : "border-[var(--field-border-strong)] text-transparent"
                    }`}>
                    <span key={isSelected ? "on" : "off"} className={isSelected ? "animate-icon-pop grid place-items-center" : "grid place-items-center"}>
                      <Check size={14} strokeWidth={3} />
                    </span>
                  </span>
                </button>
              );
            })}
            {filtered.length === 0 && (
              <p className="px-2 py-3 text-sm text-[var(--dim)]">
                No people match “{query.trim()}”.
              </p>
            )}
          </div>
          <div className="mt-1 flex items-center justify-between border-t border-[var(--field-border)] px-1 pt-2 pb-1">
            {/* Never disabled: disabling the focused button drops focus
                to <body>, which the blur handler reads as "tapped
                outside" and closes the panel mid-pick. */}
            <button type="button" aria-disabled={selectedIds.length === 0}
              onClick={() => onChange([])}
              className={`px-2 text-sm font-bold text-[var(--dim)] transition active:scale-95 ${
                selectedIds.length === 0 ? "opacity-40" : ""
              }`}>
              Clear
            </button>
            <button type="button"
              onClick={() => { setOpen(false); setQuery(""); }}
              className={btnDarkClass}>
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * The face of a payment card, as in the HTML preview: 1.6:1, 18px
 * radius, name + PM id top-left, gold chip top-right, watermark
 * style icon, digits mid-card, owner bottom-left and the
 * Edit / Replace / Archive bar bottom-right. Shared by the rail,
 * the detail sheet and the live preview.
 */
