import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Ban, Copy, Pencil, Plus, Trash2 } from "lucide-react";

import { api } from "../../api";
import { actionFields } from "@hatch/space-sdk/fields";
import type { Actions } from "../../../../server/src/actions";
import type { ApiKey, State, User } from "../../lib/types";
import {
  Field, FormFooter, ResultCard, Sheet, btnSoftClass, errorClass,
  inputClass, useAutoVanish,
} from "../../components/ui";
import { staggerStyle } from "../../components/motion";
import {
  GeminiKeyManageSheet, GeminiKeyStatusRow, useGeminiKeyStatus,
} from "../../components/GeminiKey";
import { HoldToConfirm } from "../../components/motion";
import { useIsDesktop } from "../../lib/useMediaQuery";


const FIELDS = actionFields<typeof Actions>();

/* ------------------------------------------------------------------ */
/* API keys — masked rows, Add API Key sheet                           */
/* ------------------------------------------------------------------ */

export function KeysSection({ state, currentUser, onChanged }: {
  state: State; currentUser: User; onChanged: () => void;
}) {
  const [editing, setEditing] = useState<ApiKey | "new" | null>(null);
  const [geminiManageOpen, setGeminiManageOpen] = useState(false);
  const [armedDelete, setArmedDelete] = useState<number | null>(null);
  const [testResult, setTestResult] = useState<{
    text: string; ok: boolean;
  } | null>(null);
  // Failed test (warning) auto-vanishes; success stays until closed.
  useAutoVanish(testResult && !testResult.ok ? testResult.text : "",
    () => setTestResult(null));
  const [error, setError] = useState("");
  useAutoVanish(error, () => setError(""));

  // The connected Gemini key is the top row; its registry row is
  // not repeated below. Count = registry rows, plus the top row
  // only when it isn't one of them (no key connected yet).
  const geminiStatus = useGeminiKeyStatus(currentUser.id);
  const connectedKeyId = geminiStatus.data?.keyId ?? null;
  const connectedKey = state.apiKeys.find((k) => k.id === connectedKeyId) ?? null;
  const isDesktop = useIsDesktop();
  const registryKeys = state.apiKeys.filter((k) => k.id !== connectedKeyId);
  const keyCount = state.apiKeys.length + (connectedKeyId === null ? 1 : 0);

  const runTest = async () => {
    // Live call on the connected Gemini key — the one extraction uses.
    setTestResult({ text: "Testing Gemini…", ok: true });
    try {
      const { ok, error } = await api.testGemini({ actorId: currentUser.id });
      setTestResult(ok
        ? { text: "Gemini connected · extraction live", ok: true }
        : {
          text: `Gemini test failed${error ? `: ${error}` : ""}`,
          ok: false,
        });
    } catch {
      setTestResult({ text: "Gemini test failed — try again.", ok: false });
    }
  };

  const queryClient = useQueryClient();
  const act = async (fn: () => Promise<unknown>) => {
    setError("");
    try {
      await fn();
      setArmedDelete(null);
      void queryClient.invalidateQueries({
        queryKey: ["gemini-key-status", currentUser.id],
      });
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't update — try again.");
    }
  };

  const statusPill = (key: ApiKey) => key.revoked ? (
    <span className="animate-chip-in rounded-full bg-[var(--field-danger-bg)] px-2 py-0.5 text-[11px] font-bold whitespace-nowrap text-[var(--field-danger-ink)]">
      Revoked
    </span>
  ) : key.provider === "gemini" ? (
    key.hasSecret ? (
      <span className="rounded-full bg-[#dcf2e3] px-2 py-0.5 text-[11px] font-bold whitespace-nowrap text-[#15803d]">
        Stored
      </span>
    ) : (
      <span className="rounded-full bg-[var(--field-subtle)] px-2 py-0.5 text-[11px] font-bold whitespace-nowrap text-[var(--field-label)]">
        Fingerprint only
      </span>
    )
  ) : (
    <span className="rounded-full bg-[#dcf2e3] px-2 py-0.5 text-[11px] font-bold whitespace-nowrap text-[#15803d]">
      Active
    </span>
  );

  const keyActions = (key: ApiKey) => (
    <span className="flex items-center justify-end gap-2">
      {!key.revoked && (
        <button type="button" aria-label={`Revoke ${key.label}`}
          onClick={() => void act(() => api.revokeApiKey({
            actorId: currentUser.id, id: key.id,
          }))}
          className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[var(--field-subtle)] text-[var(--field-label)] transition active:scale-95">
          <Ban size={15} />
        </button>
      )}
      <button type="button" aria-label={`Edit ${key.label}`}
        onClick={() => setEditing(key)}
        className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[var(--field-subtle)] text-[var(--field-label)] transition active:scale-95">
        <Pencil size={15} />
      </button>
      {armedDelete === key.id ? (
        <span className="inline-flex">
        <HoldToConfirm
          ariaLabel={`Delete ${key.label}`}
          onConfirm={() => void act(() => api.deleteApiKey({
            actorId: currentUser.id, id: key.id,
          }))}
          className="grid h-9 shrink-0 place-items-center rounded-full bg-[var(--danger)] px-3 text-xs font-bold whitespace-nowrap text-white">
          Hold to delete
        </HoldToConfirm>
        </span>
      ) : (
        <button type="button"
          aria-label={`Delete ${key.label}`}
          onClick={() => setArmedDelete(key.id)}
          className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[var(--field-danger-bg)] text-[var(--field-danger-ink)] transition active:scale-95">
          <Trash2 size={15} />
        </button>
      )}
    </span>
  );

  return (
    <div>
      <div className="mt-5 flex items-center gap-2.5">
        <h2 className="font-display flex items-center gap-2 text-lg font-bold text-[var(--text)]">
          API Keys
          <span className="rounded-full bg-[var(--field-subtle)] px-2 py-0.5 text-xs font-bold text-[var(--field-label)]">
            {keyCount}
          </span>
        </h2>
        <span className="ml-auto flex items-center gap-2">
          <button type="button" onClick={() => void runTest()} className={btnSoftClass}>
            Test
          </button>
          <button type="button" onClick={() => setEditing("new")}
            aria-label="Add API key"
            className="flex items-center gap-1 rounded-full bg-[var(--field-dark)] px-4 py-2 text-sm font-bold text-[var(--on-field-dark)] transition active:scale-95">
            <Plus size={15} strokeWidth={2.8} /> Key
          </button>
        </span>
      </div>
      {testResult && (
        <ResultCard tone={testResult.ok ? "success" : "warning"}
          className="mt-2.5" onClose={() => setTestResult(null)}>
          {testResult.text}
        </ResultCard>
      )}
      {error && <p role="alert" className={`mt-3 ${errorClass}`}>{error}</p>}

      {isDesktop ? (
      <div className="mt-4 overflow-hidden rounded-[var(--radius)] bg-[var(--surface)] shadow-sm">
        <table className="w-full text-left text-sm" aria-label="API keys">
          <thead>
            <tr className="border-b border-[var(--border)] text-[13px] text-[var(--field-label)]">
              <th className="px-5 py-4 font-semibold">Key</th>
              <th className="px-5 py-4 font-semibold">Label</th>
              <th className="px-5 py-4 font-semibold">Provider</th>
              <th className="px-5 py-4 font-semibold">Status</th>
              <th className="px-5 py-4 font-semibold">Added</th>
              <th className="px-5 py-4 text-right font-semibold">Actions</th>
            </tr>
          </thead>
          <tbody>
            {/* The connected Gemini key extraction runs on — first row. */}
            <tr className="border-b border-[var(--border)]">
              <td className="px-5 py-4 font-mono font-semibold whitespace-nowrap text-[var(--text)]">
                {geminiStatus.data?.fingerprint || "Gemini API key"}
              </td>
              <td className="px-5 py-4 text-[var(--dim)]">
                {connectedKey?.label || "Extraction key"}
              </td>
              <td className="px-5 py-4 text-[var(--dim)]">Gemini</td>
              <td className="px-5 py-4">
                {geminiStatus.isPending ? (
                  <span className="rounded-full bg-[var(--field-subtle)] px-2 py-0.5 text-[11px] font-bold whitespace-nowrap text-[var(--field-label)]">
                    Checking…
                  </span>
                ) : geminiStatus.data?.connected ? (
                  <span className="animate-chip-in rounded-full bg-[#dcf2e3] px-2 py-0.5 text-[11px] font-bold whitespace-nowrap text-[#15803d]">
                    Connected
                  </span>
                ) : (
                  <span className="animate-chip-in rounded-full bg-[var(--field-danger-bg)] px-2 py-0.5 text-[11px] font-bold whitespace-nowrap text-[var(--field-danger-ink)]">
                    {geminiStatus.isError ? "Couldn't check" : "Not connected"}
                  </span>
                )}
              </td>
              <td className="px-5 py-4 whitespace-nowrap text-[var(--dim)]">
                {connectedKey
                  ? new Date(connectedKey.createdAt).toLocaleDateString("en-US")
                  : "—"}
              </td>
              <td className="px-5 py-4 text-right">
                <button type="button" aria-label="Manage Gemini API key"
                  onClick={() => setGeminiManageOpen(true)}
                  className={btnSoftClass}>
                  Manage
                </button>
              </td>
            </tr>
            {registryKeys.map((key, i) => (
              <tr key={key.id} style={staggerStyle(i)}
                className={`animate-fade border-b border-[var(--border)] last:border-0 ${
                  key.revoked ? "opacity-50" : ""}`}>
                <td className="px-5 py-4 font-mono font-semibold whitespace-nowrap text-[var(--text)]">
                  {key.fingerprint || `${key.prefix}••••`}
                </td>
                <td className="px-5 py-4 text-[var(--dim)]">{key.label}</td>
                <td className="px-5 py-4 text-[var(--dim)]">
                  {key.provider === "gemini" ? "Gemini" : "Splitt"}
                </td>
                <td className="px-5 py-4">{statusPill(key)}</td>
                <td className="px-5 py-4 whitespace-nowrap text-[var(--dim)]">
                  {new Date(key.createdAt).toLocaleDateString("en-US")}
                </td>
                <td className="px-5 py-4">{keyActions(key)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      ) : (
      <div className="mt-4 overflow-hidden rounded-[var(--radius)] bg-[var(--surface)] shadow-sm">
        <GeminiKeyStatusRow actorId={currentUser.id}
          onManage={() => setGeminiManageOpen(true)} />
        {registryKeys.map((key, i) => (
          <div key={key.id} style={staggerStyle(i)}
            className={`animate-fade flex items-center gap-3 border-t border-[var(--border)] px-4 py-3.5 ${
              key.revoked ? "opacity-50" : ""}`}>
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm font-semibold text-[var(--text)]">
                  {key.fingerprint || `${key.prefix}••••`}
                </span>
                {statusPill(key)}
              </span>
              <span className="mt-0.5 block truncate text-sm text-[var(--dim)]">
                {key.label} · {key.provider === "gemini" ? "Gemini" : "Splitt"} ·{" "}
                {new Date(key.createdAt).toLocaleDateString("en-US")}
              </span>
            </span>
            {keyActions(key)}
          </div>
        ))}
      </div>
      )}

      {geminiManageOpen && (
        <GeminiKeyManageSheet actorId={currentUser.id}
          onClose={() => setGeminiManageOpen(false)}
          onChanged={onChanged} />
      )}
      {editing && (
        <KeySheet currentUser={currentUser}
          apiKey={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void queryClient.invalidateQueries({
              queryKey: ["gemini-key-status", currentUser.id],
            });
            onChanged();
          }} />
      )}
    </div>
  );
}

function KeySheet({ currentUser, apiKey, onClose, onSaved }: {
  currentUser: User; apiKey: ApiKey | null;
  onClose: () => void; onSaved: () => void;
}) {
  const [label, setLabel] = useState(apiKey?.label ?? "");
  const [provider, setProvider] = useState<"splitt" | "gemini">(
    apiKey?.provider ?? "gemini",
  );
  const [secret, setSecret] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [freshKey, setFreshKey] = useState("");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useAutoVanish(error, () => setError(""));

  const save = async () => {
    if (!label.trim()) { setError("Give the key a label first."); return; }
    if (!apiKey && provider === "gemini" && secret.trim().length < 20) {
      setError("Paste the full Gemini key first.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (apiKey) {
        await api.updateApiKey({ actorId: currentUser.id, id: apiKey.id, label });
        onSaved();
      } else {
        const { key } = await api.createApiKey({
          actorId: currentUser.id, label, provider, secret: secret.trim(),
        });
        if (key) {
          // Generated Splitt key: shown once, here, then gone.
          setFreshKey(key);
          setBusy(false);
        } else {
          onSaved();
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save — try again.");
      setBusy(false);
    }
  };

  return (
    <Sheet title={apiKey ? "Edit API Key" : "Add API Key"} onClose={onClose}>
      <div className="space-y-[18px]">
        {freshKey ? (
          <>
            <div className="flex items-center gap-2 rounded-[14px] bg-[var(--ink-card)] p-4 text-[var(--on-ink)]">
              <code className="min-w-0 flex-1 truncate font-mono text-sm">{freshKey}</code>
              <button type="button" aria-label="Copy API key"
                onClick={() => {
                  void navigator.clipboard?.writeText(freshKey).catch(() => undefined);
                  setCopied(true);
                }}
                className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-white/15">
                <Copy size={16} />
              </button>
            </div>
            {copied && (
              <p role="status" className="text-sm font-bold text-[var(--success)]">Copied</p>
            )}
            <FormFooter submitLabel="Done" onSubmit={onSaved} />
          </>
        ) : (
          <>
            <Field label="Label (Friend / Name)">
              <input {...FIELDS.createApiKey.label} aria-label="API key label"
                className={inputClass} value={label}
                onChange={(e) => setLabel(e.target.value)} />
            </Field>
            <Field label="Provider">
              <select aria-label="Provider" className={inputClass} value={provider}
                disabled={apiKey !== null}
                onChange={(e) => setProvider(e.target.value as "splitt" | "gemini")}>
                <option value="gemini">Gemini</option>
                <option value="splitt">Splitt (generated here)</option>
              </select>
            </Field>
            {!apiKey && provider === "gemini" && (
              <Field label="API Key">
                <span className="flex items-center gap-2">
                  <input {...FIELDS.createApiKey.secret} aria-label="Gemini API key" className={`${inputClass} flex-1 font-mono`}
                    type={showSecret ? "text" : "password"}
                    autoComplete="off" value={secret}
                    onChange={(e) => setSecret(e.target.value)} />
                  <button type="button" onClick={() => setShowSecret((v) => !v)}
                    aria-pressed={showSecret}
                    className="shrink-0 rounded-full bg-[var(--field-subtle)] px-3.5 py-2 text-sm font-bold text-[var(--field-label)] transition active:scale-95">
                    {showSecret ? "Hide" : "Show"}
                  </button>
                </span>
              </Field>
            )}
            {apiKey && (
              <p className="font-mono text-sm text-[var(--dim)]">
                {apiKey.fingerprint || `${apiKey.prefix}••••`}
              </p>
            )}
            {error && <p role="alert" className={`${errorClass} sticky bottom-3 z-10 shadow-lg`}>{error}</p>}
            <FormFooter onCancel={onClose} onSubmit={() => void save()} disabled={busy}
              submitLabel="Save" busy={busy} />
          </>
        )}
      </div>
    </Sheet>
  );
}

