// Gemini failure classification + plain wording, shared by the
// privileged caller (which retries) and the actions (which word
// the error for the person reading it). Raw upstream errors —
// HTTP codes, socket names like ECONNRESET, internal routes —
// never reach the UI.

/** Transient failures earn another attempt: overload/quota
 *  (429/5xx), a hang (timeout), or a dropped connection
 *  (ECONNRESET and friends — the Dec 18, 2026 statement upload
 *  died on "read ECONNRESET" with no retry because only
 *  overload counted as transient). A rejected key fails the
 *  same way on every attempt, so it never retries. */
export function isTransientGeminiError(raw: string): boolean {
  return /timed out|HTTP (429|5\d\d)/i.test(raw) || isConnectionDrop(raw);
}

function isConnectionDrop(raw: string): boolean {
  return /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|ENOTFOUND|EAI_AGAIN|UND_ERR|fetch failed|socket|network|connection (reset|closed|refused)|other side closed|terminated/i
    .test(raw);
}

function isBusy(raw: string): boolean {
  return /HTTP (429|5\d\d)|timed out|high demand|UNAVAILABLE/i.test(raw);
}

function isKeyRejected(raw: string): boolean {
  return /HTTP (400|401|403)|API key not valid|api key.*invalid|permission/i
    .test(raw);
}

function isNotConnected(raw: string): boolean {
  return /not connected|authd|surrogate/i.test(raw);
}

/** Upstream Gemini failure in plain words. */
export function geminiPlainError(raw: string): string {
  if (isBusy(raw)) return "Gemini is busy right now — try again in a minute.";
  if (isKeyRejected(raw)) {
    return "Google rejected that key — check it and paste it again.";
  }
  if (isNotConnected(raw)) {
    return "No Gemini key connected — add it in Config → Admin → API Keys.";
  }
  if (isConnectionDrop(raw)) {
    return "The connection to Gemini dropped — try again.";
  }
  return "Gemini didn't answer — try again.";
}

/** Statement-reading failure, worded by cause. The CSV is an
 *  alternative, never the excuse. */
export function statementGeminiError(raw: string): string {
  if (isBusy(raw)) {
    return "Gemini is busy right now — try the upload again in a minute, or use the CSV export.";
  }
  if (isKeyRejected(raw)) {
    return "The Gemini key was rejected — check it in Config → Admin → API Keys, then upload again.";
  }
  if (isNotConnected(raw)) {
    return "Gemini key isn't connected — add it in Config → Admin → API Keys, then upload again.";
  }
  if (isConnectionDrop(raw)) {
    return "The connection dropped while Gemini was reading — try the upload again, or use the CSV export.";
  }
  return "Gemini couldn't read that statement — try again, or use the CSV export.";
}
