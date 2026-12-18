// Connected Gemini key — Config → Admin → API Keys. The key is
// connected here (pasted once, live-tested, stored server-side)
// and extraction runs on it. Shown masked only; the row opens the
// manage sheet: status, live Test, replace, remove.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, KeyRound, Sparkles } from "lucide-react";
import { api } from "../api";
import { actionFields } from "@hatch/space-sdk/fields";
import type { Actions } from "../../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();
import {
  Field, ResultCard, Sheet, errorClass, inputClass, useAutoVanish,
} from "./ui";
import { AsyncButton, HoldToConfirm } from "./motion";

export function useGeminiKeyStatus(actorId: number) {
  return useQuery({
    queryKey: ["gemini-key-status", actorId],
    queryFn: () => api.geminiKeyStatus({ actorId }),
    staleTime: 60_000,
    retry: false,
  });
}

function StatusPill({ connected, pending, error }: {
  connected: boolean; pending: boolean; error: boolean;
}) {
  if (pending) {
    return (
      <span className="rounded-full bg-[var(--field-subtle)] px-2 py-0.5 text-[11px] font-bold text-[var(--field-label)]">
        Checking…
      </span>
    );
  }
  return connected ? (
    <span className="animate-chip-in rounded-full bg-[#dcf2e3] px-2 py-0.5 text-[11px] font-bold text-[#15803d]">
      Connected
    </span>
  ) : (
    <span className="animate-chip-in rounded-full bg-[var(--field-danger-bg)] px-2 py-0.5 text-[11px] font-bold text-[var(--field-danger-ink)]">
      {error ? "Couldn't check" : "Not connected"}
    </span>
  );
}

export function GeminiKeyStatusRow({ actorId, onManage }: {
  actorId: number; onManage: () => void;
}) {
  const { data, isPending, isError } = useGeminiKeyStatus(actorId);
  const connected = data?.connected === true;
  return (
    <button type="button" onClick={onManage}
      aria-label="Manage Gemini API key"
      className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition active:bg-[var(--surface-2)]">
      <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-[var(--tile-lavender)] text-[var(--nav-add-ink)]">
        <KeyRound size={20} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-sm font-semibold text-[var(--text)]">
            {data?.fingerprint || "Gemini API key"}
          </span>
          <StatusPill connected={connected} pending={isPending} error={isError} />
        </span>
        <span className="mt-0.5 block truncate text-sm text-[var(--dim)]">
          Gemini · the key extraction uses
        </span>
      </span>
      <ChevronRight size={18} aria-hidden className="shrink-0 text-[var(--dim)]" />
    </button>
  );
}

export function GeminiKeyManageSheet({ actorId, onClose, onChanged }: {
  actorId: number; onClose: () => void; onChanged: () => void;
}) {
  const queryClient = useQueryClient();
  const { data, isPending, isError } = useGeminiKeyStatus(actorId);
  const connected = data?.connected === true;
  const hasKey = data?.keyId !== null && data?.keyId !== undefined;
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    text: string; ok: boolean;
  } | null>(null);
  const [secret, setSecret] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useAutoVanish(error, () => setError(""));
  // Failed test (warning) auto-vanishes; success stays until closed.
  useAutoVanish(testResult && !testResult.ok ? testResult.text : "",
    () => setTestResult(null));

  const refresh = () => {
    void queryClient.invalidateQueries({
      queryKey: ["gemini-key-status", actorId],
    });
    onChanged();
  };

  const runTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const { ok, error: testError } = await api.testGemini({ actorId });
      setTestResult(ok
        ? { text: "Working — extraction is live on this key.", ok: true }
        : { text: `Test failed${testError ? `: ${testError}` : ""}`, ok: false });
      refresh();
    } catch {
      setTestResult({ text: "Test failed — try again.", ok: false });
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    if (secret.trim().length < 20) {
      setError("Paste the full Gemini key first.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await api.saveGeminiKey({ actorId, secret: secret.trim() });
      setSecret("");
      setTestResult({
        text: "Connected — extraction is live on this key.", ok: true,
      });
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save — try again.");
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    setError("");
    try {
      await api.removeGeminiKey({ actorId });
      setTestResult(null);
      refresh();
    } catch {
      setError("Couldn't remove — try again.");
    }
  };

  return (
    <Sheet title="Gemini API key" onClose={onClose} fit>
      <div className="space-y-5">
        <div className="flex items-center gap-3">
          <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-[var(--tile-lavender)] text-[var(--nav-add-ink)]">
            <KeyRound size={22} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-[15px] font-semibold text-[var(--text)]">
                {data?.fingerprint || "Gemini API key"}
              </span>
              <StatusPill connected={connected} pending={isPending} error={isError} />
            </span>
            <span className="mt-0.5 block text-sm text-[var(--dim)]">
              Used for receipt, photo and statement extraction.
            </span>
          </span>
        </div>

        {!connected && data?.error && (
          <p role="alert" className="rounded-2xl bg-[var(--flag-bg)] px-4 py-3 text-sm font-semibold break-words text-[var(--flag-text)]">
            {data.error}
          </p>
        )}

        <Field label={hasKey ? "Replace key" : "API Key"}>
          <span className="flex items-center gap-2">
            <input {...FIELDS.saveGeminiKey.secret} aria-label="Gemini API key" autoComplete="off"
              className={`${inputClass} flex-1 font-mono`}
              type={showSecret ? "text" : "password"}
              placeholder="Paste key"
              value={secret} onChange={(e) => setSecret(e.target.value)} />
            <button type="button" onClick={() => setShowSecret((v) => !v)}
              aria-pressed={showSecret}
              className="shrink-0 rounded-full bg-[var(--field-subtle)] px-3.5 py-2 text-sm font-bold text-[var(--field-label)] transition active:scale-95">
              {showSecret ? "Hide" : "Show"}
            </button>
          </span>
        </Field>
        {error && <p role="alert" className={errorClass}>{error}</p>}

        <AsyncButton ariaLabel={hasKey ? "Replace Gemini key" : "Connect Gemini key"}
          busy={saving} onClick={() => void save()}
          className="flex w-full items-center justify-center gap-2 rounded-full bg-[var(--ink-card)] py-3.5 font-display font-bold text-[var(--on-ink)] transition active:scale-[0.99]">
          <KeyRound size={18} />
          {saving ? "Testing key…" : hasKey ? "Replace key" : "Connect key"}
        </AsyncButton>

        {hasKey && (
          <div>
            <AsyncButton ariaLabel="Test Gemini key" busy={testing}
              onClick={() => void runTest()}
              className="flex w-full items-center justify-center gap-2 rounded-full bg-[var(--field-subtle)] py-3.5 font-display font-bold text-[var(--field-ink)] transition active:scale-[0.99]">
              <Sparkles size={18} />
              {testing ? "Testing…" : "Test connection"}
            </AsyncButton>
            <HoldToConfirm ariaLabel="Remove Gemini key"
              onConfirm={() => void remove()}
              className="mt-3 flex w-full items-center justify-center rounded-full bg-[var(--field-danger-bg)] py-3 font-display text-sm font-bold text-[var(--field-danger-ink)]">
              Hold to remove key
            </HoldToConfirm>
          </div>
        )}

        {testResult && (
          <ResultCard tone={testResult.ok ? "success" : "warning"}
            onClose={() => setTestResult(null)}>
            <span className="break-words">{testResult.text}</span>
          </ResultCard>
        )}
      </div>
    </Sheet>
  );
}
