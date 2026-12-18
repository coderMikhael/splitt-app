import { useRef, useState } from "react";
import { Camera, Copy } from "lucide-react";
import { fileToBase64 } from "@hatch/space-sdk/client";
import { api } from "../../api";
import { actionFields } from "@hatch/space-sdk/fields";
import type { Actions } from "../../../../server/src/actions";
import type { State, User } from "../../lib/types";
import { Avatar, Field, FormFooter, Sheet, errorClass, inputClass, useAutoVanish } from "../../components/ui";
import { HoldToConfirm, staggerStyle } from "../../components/motion";


const FIELDS = actionFields<typeof Actions>();

const SWATCHES = ["#FF6B1A", "#EC4899", "#8B5CF6", "#0D9488", "#2563EB", "#16A34A", "#DC2626", "#B45309"];

/* ------------------------------------------------------------------ */
/* Edit User — display name, username, access, email, one-time code    */
/* ------------------------------------------------------------------ */

type Access = "split" | "user" | "admin" | "developer";

export function UserSheet({ state, currentUser, user, onClose, onSaved, onChanged }: {
  state: State; currentUser: User; user: User | null;
  onClose: () => void; onSaved: () => void; onChanged: () => void;
}) {
  const [name, setName] = useState(user?.name ?? "");
  const [username, setUsername] = useState(user?.username ?? "");
  const [email, setEmail] = useState(user?.email ?? "");
  // New people start split-only; account access is a deliberate pick.
  const [access, setAccess] = useState<Access>(
    !user ? "split"
      : user.hasAccount
        ? (user.role === "admin" ? "admin"
          : user.role === "developer" ? "developer" : "user")
        : "split",
  );
  const [color, setColor] = useState(user?.color ?? SWATCHES[0] ?? "#FF6B1A");
  const aliases = user?.aliases ?? "";
  const [avatarUpload, setAvatarUpload] = useState<{
    name: string; mimeType: string; dataBase64: string;
  } | null>(null);
  const [removeAvatar, setRemoveAvatar] = useState(false);
  const avatarRef = useRef<HTMLInputElement>(null);
  // One-time code, as specified in the review video: Generate is the
  // only action in the form; the code itself is shown once, in a
  // popup — copy it or lose it. It is never shown in the form, never
  // sent in getState, and the server resets it after it is used.
  const [freshCode, setFreshCode] = useState("");
  const [codeCopied, setCodeCopied] = useState(false);
  const [confirmLoseCode, setConfirmLoseCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useAutoVanish(error, () => setError(""));

  const activeAdmins = state.users.filter(
    (u) => u.role === "admin" && u.hasAccount && u.active,
  );
  const isLastAdmin = user !== null && activeAdmins.length === 1
    && activeAdmins[0]?.id === user.id;
  const isCurrent = user !== null && user.id === currentUser.id;

  const save = async () => {
    if (!name.trim()) { setError("Give them a display name first."); return; }
    if (access !== "split" && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) {
      setError("An account needs a valid email — add one, or make them split-only.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api.saveUser({
        actorId: currentUser.id, id: user?.id ?? null, name,
        username: username.trim().replace(/^@/, ""), email,
        role: access === "admin" ? "admin"
          : access === "developer" ? "developer" : "member",
        color, aliases,
        hasAccount: access !== "split",
        active: user?.active ?? true,
        avatar: avatarUpload,
        removeAvatar,
      });
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save — try again.");
      setBusy(false);
    }
  };

  const toggleActive = async () => {
    if (!user) return;
    setBusy(true);
    setError("");
    try {
      await api.saveUser({
        actorId: currentUser.id, id: user.id, name: user.name,
        username: user.username, email: user.email, role: user.role,
        color: user.color, aliases: user.aliases,
        hasAccount: user.hasAccount, active: !user.active,
        avatar: null, removeAvatar: false,
      });
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't update — try again.");
      setBusy(false);
    }
  };

  const generateCode = async () => {
    if (!user) return;
    setError("");
    try {
      const { code: next } = await api.regenerateOneTimeCode({
        actorId: currentUser.id, id: user.id, used: false,
      });
      setFreshCode(next);
      setCodeCopied(false);
      setConfirmLoseCode(false);
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't generate a code — try again.");
    }
  };

  // Closing the popup without copying loses the code — ask first.
  const closeCode = () => {
    if (!codeCopied && !confirmLoseCode) {
      setConfirmLoseCode(true);
      return;
    }
    setFreshCode("");
    setConfirmLoseCode(false);
  };

  const pickAvatar = async (file: File | undefined) => {
    if (!file) return;
    const { dataBase64, mimeType } = await fileToBase64(file);
    setAvatarUpload({
      name: file.name, mimeType: mimeType || file.type, dataBase64,
    });
    setRemoveAvatar(false);
  };
  const previewUser: User = {
    ...(user ?? {
      id: 0, name: name || "?", username: "", email: "",
      role: "member" as const, color, aliases: "", avatarUrl: "",
      hasAccount: false, active: true,
    }),
    name: name || user?.name || "?",
    color,
    avatarUrl: avatarUpload
      ? `data:${avatarUpload.mimeType};base64,${avatarUpload.dataBase64}`
      : removeAvatar ? "" : user?.avatarUrl ?? "",
  };

  return (
    <Sheet title={user ? "Edit User" : "Add Person"} onClose={onClose} fit>
      <div className="space-y-[18px]">
        <div className="flex items-center gap-3.5">
          <input ref={avatarRef} type="file" accept="image/*" className="hidden"
            aria-label="Upload profile image"
            onChange={(e) => void pickAvatar(e.target.files?.[0])} />
          <button type="button" onClick={() => avatarRef.current?.click()}
            aria-label="Edit profile image"
            className="relative shrink-0 rounded-full transition active:scale-95">
            <Avatar user={previewUser} size={56} />
            <span aria-hidden className="absolute -right-0.5 -bottom-0.5 grid h-6 w-6 place-items-center rounded-full bg-[var(--field-dark)] text-[var(--on-field-dark)] ring-2 ring-[var(--surface)]">
              <Camera size={12} />
            </span>
          </button>
          <div className="min-w-0 flex-1">
            <Field label="Display Name">
              <input {...FIELDS.saveUser.name} aria-label="Display name" className={inputClass}
                autoComplete="off" autoCorrect="off"
                value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
          </div>
        </div>
        {(avatarUpload || (user?.avatarUrl && !removeAvatar)) && (
          <button type="button"
            onClick={() => { setAvatarUpload(null); setRemoveAvatar(true); }}
            className="text-[13px] font-bold text-[var(--danger)]">
            Remove profile image
          </button>
        )}
        <Field label="Username">
          <span className="relative block">
            <span aria-hidden className="absolute top-1/2 left-[13px] -translate-y-1/2 text-[var(--field-placeholder)]">
              @
            </span>
            <input {...FIELDS.saveUser.username} aria-label="Username"
              className={`${inputClass} pl-8`} value={username}
              onChange={(e) => setUsername(e.target.value.replace(/^@/, ""))} />
          </span>
        </Field>
        <Field label={isLastAdmin ? "Access (Last active Admin)" : "Access"}>
          <select aria-label="Access" className={inputClass} value={access}
            onChange={(e) => setAccess(e.target.value as Access)}>
            <option value="split">Split-only</option>
            <option value="user">Account (User)</option>
            <option value="admin">Account (Admin)</option>
            <option value="developer">Account (Developer)</option>
          </select>
        </Field>
        {access !== "split" && (
          <Field label="Email *">
            <input {...FIELDS.saveUser.email} aria-label="User email" type="email"
              className={inputClass} value={email}
              onChange={(e) => setEmail(e.target.value)} />
          </Field>
        )}
        {/* Generate only — no code, Copy, or Reset in the form.
            Shown for a saved account; a person just switched to an
            account gets it after Save, split-only never. */}
        {user?.hasAccount && access !== "split" && (
          <div className="flex items-center justify-between gap-3">
            <p className="text-[13px] font-semibold text-[var(--field-label)]">
              One-Time Code
            </p>
            <button type="button" onClick={() => void generateCode()}
              aria-label={`Generate one-time code for ${user.name}`}
              className="rounded-full bg-[var(--field-dark)] px-4 py-2 text-[13px] font-bold text-[var(--on-field-dark)] transition active:scale-95">
              Generate
            </button>
          </div>
        )}
        {user && (
          <div className="flex items-center justify-between gap-3 border-t border-[var(--field-border)] pt-3.5">
            <p className="text-sm text-[var(--dim)]">
              Status:{" "}
              <span className="font-bold text-[var(--field-ink)]">
                {user.active ? "Active" : "Inactive"}
              </span>
              {isCurrent && <span> (Current user)</span>}
            </p>
            {user.active ? (
              <HoldToConfirm disabled={busy} onConfirm={() => void toggleActive()}
                ariaLabel={`Deactivate ${user.name}`}
                className="rounded-full bg-[var(--field-danger-bg)] px-3.5 py-1.5 text-sm font-bold text-[var(--field-danger-ink)] disabled:opacity-40">
                Hold to deactivate
              </HoldToConfirm>
            ) : (
              <button type="button" disabled={busy} onClick={() => void toggleActive()}
                className="rounded-full bg-[#dcf2e3] px-3.5 py-1.5 text-sm font-bold text-[#15803d] transition active:scale-95 disabled:opacity-40">
                Reactivate
              </button>
            )}
          </div>
        )}
        <Field label="Color">
          <div className="flex flex-wrap gap-2">
            {SWATCHES.map((c, ci) => (
              <button key={c} type="button" aria-label={`User color ${c}`} aria-pressed={color === c}
                onClick={() => setColor(c)}
                className={`animate-pop-in h-10 w-10 rounded-full transition active:scale-95 ${color === c ? "scale-110 ring-[2.5px] ring-[var(--field-dark)] ring-offset-2" : ""}`}
                style={{ ...staggerStyle(ci), backgroundColor: c }} />
            ))}
          </div>
        </Field>
        {error && <p role="alert" className={`${errorClass} sticky bottom-3 z-10 shadow-lg`}>{error}</p>}
        <FormFooter onCancel={onClose} onSubmit={() => void save()} disabled={busy}
          submitLabel="Save" busy={busy} />
      </div>
      {freshCode && (
        <Sheet title="One-time code" fit onClose={closeCode}>
          <div className="text-center">
            <p className="animate-pop-in money mt-1 font-mono text-4xl font-extrabold tracking-[0.18em] text-[var(--text)]">
              {freshCode}
            </p>
            <div className="mt-5 flex gap-2">
              <button type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(freshCode).catch(() => undefined);
                  setCodeCopied(true);
                  setConfirmLoseCode(false);
                }}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-full bg-[var(--field-dark)] py-3 font-display text-sm font-extrabold text-[var(--on-field-dark)] transition active:scale-95">
                <Copy size={15} /> <span key={codeCopied ? "copied" : "copy"} className="animate-chip-in inline-block">{codeCopied ? "Copied" : "Copy"}</span>
              </button>
              <button type="button" onClick={closeCode}
                className={`flex-1 rounded-full py-3 font-display text-sm font-extrabold transition active:scale-95 ${
                  confirmLoseCode
                    ? "bg-[var(--field-danger-bg)] text-[var(--field-danger-ink)]"
                    : "bg-[var(--field-subtle)] text-[var(--field-ink)]"}`}>
                {confirmLoseCode ? "Close without copying" : "Done"}
              </button>
            </div>
          </div>
        </Sheet>
      )}
    </Sheet>
  );
}
