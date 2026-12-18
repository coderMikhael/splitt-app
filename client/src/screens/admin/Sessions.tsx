import { useState } from "react";

import { api } from "../../api";

import type { State, User } from "../../lib/types";
import { Avatar, errorClass, useAutoVanish } from "../../components/ui";
import { staggerStyle } from "../../components/motion";




/* ------------------------------------------------------------------ */
/* Sessions — who is signed in, kill one / selected / all              */
/* ------------------------------------------------------------------ */

export function SessionsSection({ state, currentUser, onChanged }: {
  state: State; currentUser: User; onChanged: () => void;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useAutoVanish(error, () => setError(""));
  const sessions = state.sessions;

  const kill = async (sessionIds: string[], all: boolean) => {
    setBusy(true);
    setError("");
    try {
      await api.killSessions({ actorId: currentUser.id, sessionIds, all });
      setSelected(new Set());
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't kill sessions — try again.");
    } finally {
      setBusy(false);
    }
  };
  const toggle = (id: string) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const when = (iso: string) => new Date(iso).toLocaleString("en-US", {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });

  return (
    <div className="max-w-2xl lg:max-w-4xl">
      <div className="mt-5 flex flex-wrap items-center gap-2">
        <h2 className="font-display flex items-center gap-2 text-lg font-bold text-[var(--text)]">
          Sessions
          <span className="rounded-full bg-[var(--field-subtle)] px-2 py-0.5 text-xs font-bold text-[var(--field-label)]">
            {sessions.length}
          </span>
        </h2>
        <span className="ml-auto flex items-center gap-2">
          <button type="button" disabled={busy || selected.size === 0}
            onClick={() => void kill([...selected], false)}
            className="rounded-full bg-[var(--field-subtle)] px-4 py-2 text-sm font-bold text-[var(--field-ink)] transition active:scale-95 disabled:opacity-40">
            Kill selected{selected.size > 0 ? ` (${selected.size})` : ""}
          </button>
          <button type="button" disabled={busy || sessions.length === 0}
            onClick={() => void kill([], true)}
            className="rounded-full bg-[var(--danger)] px-4 py-2 text-sm font-bold text-white transition active:scale-95 disabled:opacity-40">
            Kill all
          </button>
        </span>
      </div>
      {error && <p role="alert" className={`mt-3 ${errorClass}`}>{error}</p>}
      <div className="mt-4 overflow-hidden rounded-[var(--radius)] bg-[var(--surface)] shadow-sm">
        {sessions.length === 0 && (
          <p className="px-4 py-8 text-center text-sm font-semibold text-[var(--dim)]">
            No active sessions
          </p>
        )}
        {sessions.map((session, i) => {
          const person = state.users.find((u) => u.id === session.userId);
          const checked = selected.has(session.id);
          return (
            <div key={session.id} style={staggerStyle(i)}
              className={`animate-fade flex items-center gap-3 px-4 py-3.5 ${i > 0 ? "border-t border-[var(--border)]" : ""}`}>
              <button type="button" role="checkbox" aria-checked={checked}
                aria-label={`Select session for ${person?.name ?? "unknown"} on ${session.device || "device"}`}
                onClick={() => toggle(session.id)}
                className={`grid h-6 min-h-6 w-6 min-w-0 shrink-0 place-items-center rounded-[7px] border text-xs font-extrabold transition active:scale-95 ${
                  checked
                    ? "border-[var(--field-dark)] bg-[var(--field-dark)] text-[var(--on-field-dark)]"
                    : "border-[var(--field-border-strong)] text-transparent"
                }`}>
                <span key={checked ? "on" : "off"} className={checked ? "animate-icon-pop inline-block" : "inline-block"}>✓</span>
              </button>
              <Avatar user={person} size={38} />
              <span className="min-w-0 flex-1">
                <span className="font-display block truncate font-bold text-[var(--text)]">
                  {person?.name ?? "Unknown"}
                  {session.userId === currentUser.id && (
                    <span className="ml-2 text-xs font-bold text-[var(--accent)]">You</span>
                  )}
                </span>
                <span className="block truncate text-sm text-[var(--dim)]">
                  {session.device || "Device"} · signed in {when(session.createdAt)}
                  {" · "}last seen {when(session.lastSeenAt)}
                </span>
              </span>
              <button type="button" disabled={busy}
                aria-label={`Kill session for ${person?.name ?? "unknown"} on ${session.device || "device"}`}
                onClick={() => void kill([session.id], false)}
                className="shrink-0 rounded-full bg-[var(--field-danger-bg)] px-3.5 py-1.5 text-[13px] font-bold text-[var(--field-danger-ink)] transition active:scale-95 disabled:opacity-40">
                Kill
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

