// Audit-log display model, shared by Admin Logs and the category
// sheet's Audit Logs table. The stored action is a dotted string
// ("payment_method.replaced"); everything the mockup UIs show —
// Log ID, Target chip, Action pill, Type group — derives from the
// stored row, never from invented data.
import type { LogEntry } from "./types";

export type LogVerb = "CREATE" | "UPDATE" | "DELETE" | "RESTORE" | "RECONCILE" | "SESSION";

/** 2026A0012 — year + A + zero-padded row id, as in the liked UI. */
export function logDisplayId(log: LogEntry): string {
  const year = new Date(log.createdAt).getUTCFullYear();
  return `${year}A${String(log.id).padStart(4, "0")}`;
}

const TARGET_PREFIX: Record<string, string> = {
  transaction: "TX",
  payment_method: "PM",
  category: "CAT",
  user: "PER",
  api_key: "KEY",
  statement: "STMT",
  app: "APP",
};

/** TX-1042 / PM-001 / CAT-001 / PER-003 … or "—" when untargeted. */
export function logTarget(log: LogEntry): string {
  const prefix = TARGET_PREFIX[log.entityType];
  if (!prefix || log.entityId === null) return "—";
  return `${prefix}-${String(log.entityId).padStart(3, "0")}`;
}

export function logVerb(log: LogEntry): LogVerb {
  const action = log.action;
  // Sign-in / sign-out / killed sessions are neutral session
  // events, never DELETE (older rows say session.deleted).
  if (action.startsWith("session.")) return "SESSION";
  if (action === "statement.imported") return "RECONCILE";
  if (action.endsWith(".deleted") || action.endsWith(".revoked")) return "DELETE";
  if (action.endsWith(".restored")) return "RESTORE";
  if (
    action.endsWith(".created") || action.endsWith(".added")
    || action === "app.seeded"
  ) return "CREATE";
  return "UPDATE";
}

/** Filter-panel Type groups: Transaction / Config / Session. */
export function logTypeGroup(log: LogEntry): "Transaction" | "Config" | "Session" {
  if (log.entityType === "transaction" || log.entityType === "statement") {
    return "Transaction";
  }
  if (log.entityType === "app" || log.entityType === "") return "Session";
  return "Config";
}

export function logTypeLabel(log: LogEntry): string {
  const labels: Record<string, string> = {
    transaction: "TRANSACTION",
    payment_method: "PAYMENT METHOD",
    category: "CATEGORY",
    user: "USER",
    api_key: "API KEY",
    statement: "STATEMENT",
    app: "SESSION",
  };
  return labels[log.entityType] ?? "SESSION";
}

/** Pill colours per verb, from the liked logs table. */
export const VERB_STYLES: Record<LogVerb, { bg: string; fg: string }> = {
  CREATE: { bg: "#dcf2e3", fg: "#15803d" },
  UPDATE: { bg: "#fdeeda", fg: "#b45309" },
  DELETE: { bg: "#fde3e3", fg: "#b91c1c" },
  RESTORE: { bg: "#e0e7ff", fg: "#4338ca" },
  RECONCILE: { bg: "#d7f0e8", fg: "#0f766e" },
  SESSION: { bg: "#eceae6", fg: "#57534e" },
};

/** "Dec 16, 4:18 PM" in the viewer's own timezone — log times must
 *  read as the time it actually was for the person reading them. */
export function formatLogTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-US", {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });
}

export interface LogChange { field: string; old: string; new: string }

export function parseLogChanges(log: LogEntry): LogChange[] {
  if (!log.changes) return [];
  try {
    const parsed = JSON.parse(log.changes) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (c): c is LogChange =>
        typeof c === "object" && c !== null
        && typeof (c as LogChange).field === "string",
    );
  } catch {
    return [];
  }
}

/** Everything the log search matches: ID, target, actor, diff, summary. */
export function logSearchText(log: LogEntry): string {
  return [
    logDisplayId(log), logTarget(log), log.actor, log.action,
    logVerb(log), logTypeGroup(log), log.detail,
    parseLogChanges(log).map((c) => `${c.field} ${c.old} ${c.new}`).join(" "),
  ].join(" ").toLowerCase();
}
