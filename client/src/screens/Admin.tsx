// Admin screen: People, API keys, Logs — admin role only (enforced
// again server-side in auth.ts; this guard keeps members out of the UI).
// Layouts follow the liked UI review: All/Accounts/Split-only people
// filters, Edit User with username + access + one-time code, masked
// key rows, and a searchable/filterable/sortable/
// paginated logs table with a detail sheet (Filter Target / Raw
// JSON / Copy JSON / Changes diff).
import { useEffect, useRef, useState } from "react";
import { Check, GripVertical, Plus, ShieldCheck, X } from "lucide-react";



import type { State, User } from "../lib/types";
import { Avatar, Chip, EmptyState, PAGE_FRAME, Segmented, errorClass, useAutoVanish } from "../components/ui";
import { api } from "../api";
import { staggerStyle, useScreenVars } from "../components/motion";

import { useIsDesktop } from "../lib/useMediaQuery";
import { SessionsSection } from "./admin/Sessions";
import { KeysSection } from "./admin/Keys";
import { LogsSection } from "./admin/Logs";
import { UserSheet } from "./admin/UserSheet";


type Tab = "users" | "sessions" | "keys" | "logs";

function accessLabel(user: User): string {
  if (!user.hasAccount) return "Split-only";
  return user.role === "admin" ? "Account (Admin)"
    : user.role === "developer" ? "Account (Developer)" : "Account (User)";
}

export function Admin({ state, currentUser, onChanged }: {
  state: State; currentUser: User; onChanged: () => void;
}) {
  const [tab, setTab] = useState<Tab>("users");
  const tabVars = useScreenVars(["users", "sessions", "keys", "logs"] as const, tab);
  const [editingUser, setEditingUser] = useState<User | "new" | null>(null);
  const [peopleFilter, setPeopleFilter] = useState<"all" | "accounts" | "split">("all");
  const isDesktop = useIsDesktop();


  const [orderIds, setOrderIds] = useState<number[]>(() => state.users.map((u) => u.id));
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [selectMode, setSelectMode] = useState(false);
  const [dragId, setDragId] = useState<number | null>(null);
  const [error, setError] = useState("");
  useAutoVanish(error, () => setError(""));
  const orderRef = useRef(orderIds);
  orderRef.current = orderIds;
  const listRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ id: number; active: boolean; moved: boolean; startY: number; timer: number } | null>(null);
  const suppressClick = useRef(false);

  // Server order is source of truth; resync when roster changes.
  const rosterKey = state.users.map((u) => u.id).join(",");
  useEffect(() => {
    setOrderIds(state.users.map((u) => u.id));
    setSelected((prev) => new Set([...prev].filter((id) => state.users.some((u) => u.id === id))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rosterKey]);

  const byId = new Map(state.users.map((u) => [u.id, u]));
  const orderedUsers = orderIds.map((id) => byId.get(id)).filter((u): u is User => !!u);
  const shownNow = peopleFilter === "accounts" ? orderedUsers.filter((u) => u.hasAccount)
    : peopleFilter === "split" ? orderedUsers.filter((u) => !u.hasAccount) : orderedUsers;

  function toggleSelected(id: number) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  async function batch(access: "split" | "user" | "admin" | "developer" | null, active: boolean | null) {
    try {
      setError("");
      await api.bulkUpdateUsers({ actorId: currentUser.id, ids: [...selected], access, active });
      setSelected(new Set());
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't update — try again.");
    }
  }

  function moveDrag(clientY: number) {
    const drag = dragRef.current;
    if (!drag?.active || !listRef.current) return;
    const rows = [...listRef.current.querySelectorAll<HTMLElement>("[data-person-id]")];
    let targetId: number | null = null;
    for (const row of rows) {
      const r = row.getBoundingClientRect();
      if (clientY < r.top + r.height / 2) { targetId = Number(row.dataset.personId); break; }
    }
    const shownIds = shownNow.map((u) => u.id);
    const from = shownIds.indexOf(drag.id);
    let to = targetId === null ? shownIds.length - 1 : shownIds.indexOf(targetId);
    if (to > from) to -= 1;
    if (from < 0 || to < 0 || from === to) return;
    drag.moved = true;
    const nextShown = [...shownIds];
    nextShown.splice(from, 1);
    nextShown.splice(to, 0, drag.id);
    // Merge reordered shown segment back into full order.
    let i = 0;
    const shownSet = new Set(shownIds);
    setOrderIds(orderRef.current.map((id) => (shownSet.has(id) ? nextShown[i++] : id)));
  }

  function endDrag() {
    const drag = dragRef.current;
    if (!drag) return;
    window.clearTimeout(drag.timer);
    dragRef.current = null;
    setDragId(null);
    if (drag.active && drag.moved) {
      suppressClick.current = true;
      const ids = orderRef.current;
      api.reorderUsers({ actorId: currentUser.id, ids })
        .then(() => onChanged())
        .catch((e) => {
          setError(e instanceof Error ? e.message : "Couldn't save order — try again.");
          setOrderIds(state.users.map((u) => u.id));
        });
    } else if (drag.active) {
      suppressClick.current = true;
    }
  }

  function beginDrag(id: number, clientY: number, immediate: boolean) {
    const drag = { id, active: immediate, moved: false, startY: clientY, timer: 0 };
    dragRef.current = drag;
    if (immediate) setDragId(id);
    else {
      drag.timer = window.setTimeout(() => {
        drag.active = true;
        setDragId(id);
        navigator.vibrate?.(15);
      }, 350);
    }
    const onMove = (e: PointerEvent) => {
      if (!drag.active) {
        if (Math.abs(e.clientY - drag.startY) > 8) { window.clearTimeout(drag.timer); cleanup(); }
        return;
      }
      e.preventDefault();
      if (e.clientY < 90) window.scrollBy(0, -12);
      else if (e.clientY > window.innerHeight - 90) window.scrollBy(0, 12);
      moveDrag(e.clientY);
    };
    // iOS Safari ignores pointermove preventDefault for scrolling;
    // a non-passive touchmove guard stops the page taking the gesture
    // over (pointercancel) once the long-press has activated.
    const onTouchMove = (e: TouchEvent) => { if (drag.active) e.preventDefault(); };
    const onUp = () => { cleanup(); endDrag(); };
    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      document.removeEventListener("touchmove", onTouchMove);
    };
    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    document.addEventListener("touchmove", onTouchMove, { passive: false });
  }

  function rowClick(user: User) {
    if (suppressClick.current) { suppressClick.current = false; return; }
    if (selectMode && !isDesktop) { toggleSelected(user.id); return; }
    setEditingUser(user);
  }

  function toggleSelectMode() {
    setSelectMode((on) => {
      if (on) setSelected(new Set());
      return !on;
    });
  }

  const checkBox = (user: User) => (
    <button type="button" aria-label={`Select ${user.name}`} aria-pressed={selected.has(user.id)}
      onClick={(e) => { e.stopPropagation(); toggleSelected(user.id); }}
      onPointerDown={(e) => e.stopPropagation()}
      className={`flex aspect-square h-6 min-h-0 w-6 shrink-0 items-center justify-center rounded-[7px] border-2 transition active:scale-90 ${
        selected.has(user.id)
          ? "border-[var(--field-dark)] bg-[var(--field-dark)] text-[var(--on-field-dark)]"
          : "border-[var(--border)] bg-[var(--surface)] text-transparent"}`}>
      <Check size={15} strokeWidth={3.5} />
    </button>
  );

  if (currentUser.role !== "admin") {
    return (
      <div className={`${PAGE_FRAME} pt-5 pb-36 lg:pb-20`}>
        <div className="mt-8">
          <EmptyState title="Admin only">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck size={15} />
              {currentUser.name}
            </span>
          </EmptyState>
        </div>
      </div>
    );
  }

  const accounts = orderedUsers.filter((u) => u.hasAccount);
  const splitOnly = orderedUsers.filter((u) => !u.hasAccount);
  const shownUsers = shownNow;
  const allShownSelected = shownUsers.length > 0 && shownUsers.every((u) => selected.has(u.id));

  return (
    <div className={`${PAGE_FRAME} pt-5 pb-36 lg:pb-20`}>
      <div className="max-w-lg">
        <Segmented<Tab> label="Admin section" value={tab} onChange={setTab}
          options={[
            { value: "users", label: "People" },
            { value: "sessions", label: "Sessions" },
            { value: "keys", label: "API Keys" },
            { value: "logs", label: "Logs" },
          ]} />
      </div>

      <div key={tab} className="animate-screen-in" style={tabVars}>
      {tab === "users" && (
        <div className="max-w-2xl lg:max-w-none">
          <div className="mt-5 flex items-center gap-2" role="group" aria-label="Filter people">
            <Chip active={peopleFilter === "all"} onClick={() => setPeopleFilter("all")}>
              All {state.users.length}
            </Chip>
            <Chip active={peopleFilter === "accounts"} onClick={() => setPeopleFilter("accounts")}>
              Accounts {accounts.length}
            </Chip>
            <Chip active={peopleFilter === "split"} onClick={() => setPeopleFilter("split")}>
              Split-only {splitOnly.length}
            </Chip>
            {!isDesktop && (
              <button type="button" aria-label="Select people" aria-pressed={selectMode}
                onClick={toggleSelectMode}
                className={`ml-auto flex aspect-square h-6 min-h-0 w-6 shrink-0 items-center justify-center rounded-[7px] border-2 transition active:scale-90 ${
                  selectMode
                    ? "border-[var(--field-dark)] bg-[var(--field-dark)] text-[var(--on-field-dark)]"
                    : "border-[var(--border)] bg-[var(--surface)] text-transparent"}`}>
                <Check size={15} strokeWidth={3.5} />
              </button>
            )}
          </div>

          {error && <p className={`${errorClass} mt-3`}>{error}</p>}
          {selected.size > 0 && (
            <div className="animate-pop-in mt-3 flex flex-wrap items-center gap-2 rounded-[var(--radius)] bg-[var(--field-dark)] px-3 py-2.5 text-[var(--on-field-dark)]">
              <button type="button" aria-label="Clear selection" onClick={() => setSelected(new Set())}
                className="flex h-7 w-7 items-center justify-center rounded-full transition active:scale-90">
                <X size={16} strokeWidth={2.8} />
              </button>
              <span className="font-display text-sm font-bold">{selected.size}</span>
              {([["split", "Split-only"], ["user", "User"], ["admin", "Admin"], ["developer", "Developer"]] as const).map(([v, label]) => (
                <button key={v} type="button" onClick={() => void batch(v, null)}
                  className="rounded-full bg-white/15 px-3 py-1.5 text-[13px] font-bold transition active:scale-95">{label}</button>
              ))}
              <button type="button" onClick={() => void batch(null, true)}
                className="rounded-full bg-white/15 px-3 py-1.5 text-[13px] font-bold transition active:scale-95">Active</button>
              <button type="button" onClick={() => void batch(null, false)}
                className="rounded-full bg-white/15 px-3 py-1.5 text-[13px] font-bold transition active:scale-95">Inactive</button>
            </div>
          )}
          {isDesktop ? (
          <div ref={listRef} className="mt-4 overflow-hidden rounded-[var(--radius)] bg-[var(--surface)] shadow-sm">
            <table className="w-full text-left text-sm" aria-label="People">
              <thead>
                <tr className="border-b border-[var(--border)] text-[13px] text-[var(--field-label)]">
                  <th className="w-12 py-4 pl-5">
                    <button type="button" aria-label="Select all" aria-pressed={allShownSelected}
                      onClick={() => setSelected(allShownSelected ? new Set() : new Set(shownUsers.map((u) => u.id)))}
                      className={`flex aspect-square h-6 min-h-0 w-6 items-center justify-center rounded-[7px] border-2 transition active:scale-90 ${
                        allShownSelected ? "border-[var(--field-dark)] bg-[var(--field-dark)] text-[var(--on-field-dark)]"
                        : "border-[var(--border)] bg-[var(--surface)] text-transparent"}`}>
                      <Check size={15} strokeWidth={3.5} />
                    </button>
                  </th>
                  <th className="px-5 py-4 font-semibold">Person</th>
                  <th className="px-5 py-4 font-semibold">Username</th>
                  <th className="px-5 py-4 font-semibold">Email</th>
                  <th className="px-5 py-4 font-semibold">Access</th>
                  <th className="px-5 py-4 font-semibold">Status</th>
                </tr>
              </thead>
              <tbody>
                {shownUsers.map((user, ui) => (
                  <tr key={user.id} data-person-id={user.id} onClick={() => rowClick(user)} style={staggerStyle(ui)}
                    className={`cursor-pointer border-b border-[var(--border)] transition last:border-0 hover:bg-[var(--field-hover)] ${user.active ? "" : "opacity-45"} ${dragId === user.id ? "bg-[var(--field-hover)] opacity-70" : ""} ${selected.has(user.id) ? "bg-[var(--field-hover)]" : ""}`}>
                    <td className="py-4 pl-5">{checkBox(user)}</td>
                    <td className="px-5 py-4">
                      <span className="flex items-center gap-2.5 font-display font-bold text-[var(--text)]">
                        <span role="button" aria-label={`Drag ${user.name}`} title="Drag"
                          onPointerDown={(e) => { e.stopPropagation(); e.preventDefault(); beginDrag(user.id, e.clientY, true); }}
                          onClick={(e) => e.stopPropagation()}
                          className="flex cursor-grab touch-none items-center text-[var(--dim)] transition hover:text-[var(--text)] active:cursor-grabbing">
                          <GripVertical size={18} />
                        </span>
                        <Avatar user={user} size={32} /> {user.name}
                      </span>
                    </td>
                    <td className="px-5 py-4 text-[var(--dim)]">
                      {user.username ? `@${user.username}` : "—"}
                    </td>
                    <td className="px-5 py-4 text-[var(--dim)]">{user.email || "—"}</td>
                    <td className="px-5 py-4"><Chip active={user.hasAccount && user.role !== "member"}>{accessLabel(user)}</Chip></td>
                    <td className="px-5 py-4 text-[var(--dim)]">{user.active ? "Active" : "Inactive"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          ) : (
          <div ref={listRef} className="mt-4 overflow-hidden rounded-[var(--radius)] bg-[var(--surface)] shadow-sm">
            {shownUsers.length === 0 && (
              <p className="px-4 py-6 text-center text-sm font-semibold text-[var(--dim)]">
                No one here yet.
              </p>
            )}
            {shownUsers.map((user, i) => (
              <div key={user.id} data-person-id={user.id} role="button" tabIndex={0}
                onClick={() => rowClick(user)}
                onPointerDown={(e) => { if (!selectMode) beginDrag(user.id, e.clientY, false); }}
                onContextMenu={(e) => e.preventDefault()}
                aria-label={`Edit user ${user.name}`} style={staggerStyle(i)}
                className={`animate-fade flex w-full select-none items-center gap-3 px-4 py-3.5 text-left [-webkit-touch-callout:none] ${
                  i > 0 ? "border-t border-[var(--border)]" : ""
                } ${user.active ? "" : "opacity-45"} ${dragId === user.id ? "relative z-10 scale-[1.02] bg-[var(--field-hover)] shadow-lg" : ""} ${selected.has(user.id) ? "bg-[var(--field-hover)]" : ""} ${dragId !== null ? "touch-none" : ""}`}>
                {selectMode && <span className="animate-pop-in flex">{checkBox(user)}</span>}
                <Avatar user={user} size={40} />
                <span className="min-w-0 flex-1">
                  <span className="font-display block truncate font-bold text-[var(--text)]">
                    {user.name}
                    {user.username && (
                      <span className="ml-2 text-sm font-semibold text-[var(--dim)]">
                        @{user.username}
                      </span>
                    )}
                  </span>
                  <span className="block truncate text-sm text-[var(--dim)]">
                    {user.hasAccount ? user.email || "No email" : "Split-only"}
                  </span>
                </span>
                <Chip active={user.hasAccount && user.role !== "member"}>
                  {accessLabel(user)}
                </Chip>
                {!user.active && <Chip tone="flag">inactive</Chip>}
              </div>
            ))}
          </div>
          )}
          <button type="button" onClick={() => setEditingUser("new")}
            className="mt-4 flex w-full items-center justify-center gap-2 rounded-full bg-[var(--field-dark)] py-3 font-display font-bold text-[var(--on-field-dark)] transition active:scale-[0.99]">
            <Plus size={17} strokeWidth={2.8} /> Add person
          </button>
        </div>
      )}

      {tab === "sessions" && (
        <SessionsSection state={state} currentUser={currentUser}
          onChanged={onChanged} />
      )}

      {tab === "keys" && (
        <KeysSection state={state} currentUser={currentUser} onChanged={onChanged} />
      )}

      {tab === "logs" && <LogsSection state={state} />}
      </div>

      {editingUser && (
        <UserSheet state={state} currentUser={currentUser}
          user={editingUser === "new" ? null : editingUser}
          onClose={() => setEditingUser(null)}
          onSaved={() => { setEditingUser(null); onChanged(); }}
          onChanged={onChanged} />
      )}
    </div>
  );
}

