// Bookkeeper tokens: each account holder's own AI assistant acts
// with their own token, on their own usage. Raw token shows once.
import { useState } from "react";
import { Ban, Copy, Plus } from "lucide-react";
import { api } from "../../api";
import type { State, User } from "../../lib/types";
import {
  SectionTitle, btnDarkClass, errorClass, inputClass, useAutoVanish,
} from "../../components/ui";
import { staggerStyle } from "../../components/motion";

export function BookkeeperSection({ state, currentUser, onChanged }: {
  state: State; currentUser: User; onChanged: () => void;
}) {
  const [label, setLabel] = useState("");
  const [created, setCreated] = useState("");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useAutoVanish(error, () => setError(""));

  const create = async () => {
    if (!label.trim() || busy) return;
    setBusy(true);
    try {
      const { token } = await api.createPersonalToken({
        actorId: currentUser.id, label: label.trim(),
      });
      setCreated(token);
      setCopied(false);
      setLabel("");
      onChanged();
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Couldn't create token.");
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id: number) => {
    try {
      await api.revokePersonalToken({ actorId: currentUser.id, id });
      onChanged();
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Couldn't revoke token.");
    }
  };

  return (
    <>
      <SectionTitle>Bookkeeper</SectionTitle>
      <div className="animate-row-in rounded-[var(--radius)] bg-[var(--surface)] p-5 shadow-sm">
        {state.myTokens.map((token, index) => (
          <div key={token.id} style={staggerStyle(index)}
            className="animate-row-in flex items-center gap-3 py-2">
            <span className="min-w-0 flex-1">
              <span className="block truncate font-bold text-[var(--text)]">
                {token.label}
              </span>
              <span className="block truncate font-mono text-xs text-[var(--dim)]">
                {token.prefix}…
              </span>
            </span>
            <button type="button" aria-label={`Revoke ${token.label}`}
              onClick={() => void revoke(token.id)}
              className="flex items-center gap-1 rounded-full bg-[var(--field-subtle)] px-3 py-1.5 text-sm font-bold text-[var(--text)] transition active:scale-95">
              <Ban size={14} /> Revoke
            </button>
          </div>
        ))}
        <div className="mt-2 flex items-center gap-2">
          <input aria-label="Token label" className={`${inputClass} flex-1`}
            value={label} onChange={(e) => setLabel(e.target.value)} />
          <button type="button" onClick={() => void create()}
            disabled={!label.trim() || busy} className={btnDarkClass}>
            <Plus size={15} strokeWidth={2.8} /> Token
          </button>
        </div>
        {created && (
          <div className="animate-pop-in mt-3 flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-[10px] bg-[var(--field-subtle)] px-3 py-2 font-mono text-xs text-[var(--text)]">
              {created}
            </code>
            <button type="button" aria-label="Copy token"
              onClick={() => {
                void navigator.clipboard.writeText(created)
                  .then(() => setCopied(true)).catch(() => undefined);
              }}
              className="flex items-center gap-1 rounded-full bg-[var(--field-subtle)] px-3 py-1.5 text-sm font-bold text-[var(--text)] transition active:scale-95">
              <Copy size={14} /> {copied ? "Copied" : "Copy"}
            </button>
            <button type="button" onClick={() => setCreated("")}
              className="rounded-full bg-[var(--field-subtle)] px-3 py-1.5 text-sm font-bold text-[var(--text)] transition active:scale-95">
              Done
            </button>
          </div>
        )}
        {error && <p role="alert" className={`mt-3 ${errorClass}`}>{error}</p>}
      </div>
    </>
  );
}
