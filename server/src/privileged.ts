// Privileged host work: Gemini extraction on the key connected in
// Admin → API Keys. That key is stored server-side in api_keys and
// passed in per call; it is never returned to the client or logged.
// (The Muse secure-storage connector route cannot be reached from
// this daemon-spawned process — authd socket connect fails, verified
// Dec 18, 2026 — so the surrogate path below is only a fallback for
// when no key is connected in the app.)
import {
  definePrivilegedContracts, definePrivilegedHandlers, z,
} from "@hatch/space-sdk";
import { isTransientGeminiError } from "./geminiErrors.js";

const GEMINI_HOST = "generativelanguage.googleapis.com";
// Flash first for reading quality; flash-lite is the reconnect
// fallback — Dec 17 night flash generateContent hung past 90s
// (key itself valid: models listed instantly) while lite answered
// in ~2s, so a hung/overloaded flash must never stall extraction
// or report the connected key as dead.
const FLASH = { name: "gemini-flash-latest", timeoutMs: 30_000 } as const;
const LITE = { name: "gemini-flash-lite-latest", timeoutMs: 40_000 } as const;
// Attempts in order: flash, then lite, then lite again. Extra
// attempts only ever run when the earlier ones failed fast
// (overload answer, dropped connection) — the deadline in
// geminiGenerate stops a new attempt starting too late, so
// slow timeouts can never overrun the privileged budget.
const EXTRACT_ATTEMPTS = [FLASH, LITE, LITE, LITE] as const;
const PING_ATTEMPTS = [
  { name: "gemini-flash-lite-latest", timeoutMs: 20_000 },
  { name: "gemini-flash-lite-latest", timeoutMs: 20_000 },
] as const;

export const privilegedContracts = definePrivilegedContracts({
  geminiExtract: {
    request: z.object({
      // The connected Gemini key from Admin → API Keys ("" = fall
      // back to the Muse connector surrogate, unreachable from the
      // daemon-spawned process today but kept for that route).
      apiKey: z.string().max(200),
      // Statement text extracted from a PDF rides in the prompt
      // (a chunk of pages at a time), so the cap fits that.
      prompt: z.string().max(40000),
      image: z.object({
        dataBase64: z.string(),
        mimeType: z.string().max(80),
      }).nullable(),
      // Gemini structured-output schema (OpenAPI subset), as JSON text.
      responseSchemaJson: z.string().max(20000),
    }),
    response: z.object({
      ok: z.boolean(),
      // The model's JSON answer as text; "" when ok is false.
      json: z.string(),
      error: z.string(),
    }),
    capabilities: ["Use the connected Gemini key to read receipts and statements"],
    timeoutMs: 120000,
  },
  geminiPing: {
    request: z.object({ apiKey: z.string().max(200) }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    capabilities: ["Use the connected Gemini key to read receipts and statements"],
    timeoutMs: 60000,
  },
  // Upload re-encode: decode an uploaded image for real and write
  // it back as a fresh image (same dimensions, EXIF/extras gone).
  // Host-only because image decoding needs Bun.Image, which action
  // code may not touch. Type/size checks happen in uploads.ts
  // before this is ever called.
  sanitizeImage: {
    request: z.object({
      dataBase64: z.string().max(21_000_000),
      kind: z.enum(["jpeg", "png", "webp", "gif"]),
    }),
    response: z.object({
      ok: z.boolean(),
      dataBase64: z.string(),
      mimeType: z.string(),
      extension: z.string(),
      // "unreadable" | "too-large" | "" — uploads.ts words the error.
      error: z.string(),
    }),
    capabilities: ["Re-save uploaded images as fresh images, stripping hidden extras"],
    timeoutMs: 60000,
  },
  // PDF statement text layer, page by page. A statement PDF can
  // be megabytes of embedded fonts around a few KB of text;
  // sending the whole file to Gemini is what got the connection
  // reset (Dec 18, 2026: "read ECONNRESET" even on a 2-page
  // slice). When the PDF carries real text, extraction sends
  // the text instead and the file never leaves. Scanned PDFs
  // with no text layer return ok:false and the caller falls
  // back to sending the file itself.
  extractPdfText: {
    request: z.object({
      dataBase64: z.string().max(21_000_000),
    }),
    response: z.object({
      ok: z.boolean(),
      // One entry per page, exact-duplicate pages removed.
      pages: z.array(z.string().max(60000)).max(200),
      error: z.string(),
    }),
    capabilities: ["Read the text layer of an uploaded PDF statement"],
    timeoutMs: 60000,
  },
  // Display status for Admin → API Keys: is a Gemini key
  // connected in Muse secure storage? The real key (and any real
  // fingerprint of it) never leaves secure storage, so the
  // fingerprint returned is fully masked — display only.
  geminiStatus: {
    request: z.object({}),
    // error distinguishes "no key connected" from "couldn't check"
    // (socket/proxy failure) — the UI must never claim Not connected
    // for a check that simply failed. Never contains the key.
    response: z.object({
      connected: z.boolean(), fingerprint: z.string(), error: z.string(),
    }),
    capabilities: ["Use the connected Gemini key to read receipts and statements"],
    timeoutMs: 30000,
  },
});

/** Body of an HTTP response, decoding chunked transfer-encoding. */
function httpBody(head: string, body: string): string {
  if (!/transfer-encoding:\s*chunked/i.test(head)) return body;
  let out = "";
  let rest = body;
  for (;;) {
    const lineEnd = rest.indexOf("\r\n");
    if (lineEnd < 0) break;
    const size = Number.parseInt(rest.slice(0, lineEnd), 16);
    if (!Number.isFinite(size) || size <= 0) break;
    out += rest.slice(lineEnd + 2, lineEnd + 2 + size);
    rest = rest.slice(lineEnd + 2 + size + 2);
  }
  return out;
}

/** True once a full HTTP response (headers + body) has arrived. */
function httpComplete(raw: string): boolean {
  const split = raw.indexOf("\r\n\r\n");
  if (split < 0) return false;
  const head = raw.slice(0, split);
  const body = raw.slice(split + 4);
  if (/transfer-encoding:\s*chunked/i.test(head)) {
    return /(^|\r\n)0\r\n/.test(body);
  }
  const length = /content-length:\s*(\d+)/i.exec(head)?.[1];
  return length === undefined || Buffer.byteLength(body) >= Number(length);
}

/** Fallback key from the environment (GEMINI_API_KEY) when no key
 *  is connected in Admin -> API Keys. */
async function geminiSurrogate(): Promise<{ header: string; value: string }> {
  const value = process.env.GEMINI_API_KEY?.trim() ?? "";
  if (!value) throw new Error("Gemini is not connected");
  return { header: "x-goog-api-key", value };
}

/** Error message plus its cause chain — fetch wraps the real
 *  reason (the reset, the DNS failure) in `cause`. */
function errorChain(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    parts.push(current instanceof Error ? current.message : String(current));
    current = current instanceof Error
      ? (current as { cause?: unknown }).cause : null;
  }
  return parts.join(" · ");
}

async function geminiGenerate(
  apiKey: string,
  prompt: string,
  image: { dataBase64: string; mimeType: string } | null,
  responseSchema: unknown | null,
  attempts: ReadonlyArray<{ name: string; timeoutMs: number }> = EXTRACT_ATTEMPTS,
  budgetMs = 110_000,
): Promise<string> {
  const surrogate = apiKey
    ? { header: "x-goog-api-key", value: apiKey }
    : await geminiSurrogate();
  const parts: Array<Record<string, unknown>> = [{ text: prompt }];
  if (image) {
    parts.push({
      inline_data: { mime_type: image.mimeType, data: image.dataBase64 },
    });
  }
  // Room for a long statement's lines (up to 500) in one answer.
  const generationConfig: Record<string, unknown> = {
    temperature: 0, maxOutputTokens: 16384,
  };
  if (responseSchema) {
    generationConfig.responseMimeType = "application/json";
    generationConfig.responseSchema = responseSchema;
  }
  const body = JSON.stringify({ contents: [{ parts }], generationConfig });
  let lastError: Error = new Error("Gemini failed");
  const startedAt = Date.now();
  const backoffMs = [1500, 3000, 6000];
  for (const [attempt, model] of attempts.entries()) {
    if (attempt > 0) {
      // Never start an attempt that cannot finish inside the
      // budget; fast failures (reset/overload) leave room for
      // every retry, slow timeouts use the budget up first.
      if (Date.now() - startedAt > budgetMs - 15_000) break;
      await new Promise((resolve) =>
        setTimeout(resolve, backoffMs[attempt - 1] ?? 6000));
    }
    try {
      const response = await fetch(
        `https://${GEMINI_HOST}/v1beta/models/${model.name}:generateContent`,
        {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(model.timeoutMs),
          headers: {
            "Content-Type": "application/json",
            [surrogate.header]: surrogate.value,
          },
          body,
        },
      );
      const text = await response.text();
      if (!response.ok) {
        // Google's human message only, not the whole JSON body.
        let message = text.slice(0, 200);
        try {
          const parsed = JSON.parse(text) as {
            error?: { message?: string };
          };
          if (parsed.error?.message) message = parsed.error.message;
        } catch { /* keep raw slice */ }
        throw new Error(`Gemini HTTP ${response.status}: ${message}`);
      }
      const result = JSON.parse(text) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const answer = (result.candidates?.[0]?.content?.parts ?? [])
        .map((part) => part.text ?? "").join("");
      if (!answer) throw new Error("Gemini returned no answer");
      return answer;
    } catch (error) {
      lastError = error instanceof Error
        && (error.name === "TimeoutError" || error.name === "AbortError")
        ? new Error(`Gemini ${model.name} timed out`)
        : new Error(errorChain(error) || "Gemini failed");
      if (!isTransientGeminiError(lastError.message)) throw lastError;
    }
  }
  throw lastError;
}

const errorText = (error: unknown): string =>
  (error instanceof Error ? error.message : "Gemini failed").slice(0, 300);

export const privilegedHandlers = definePrivilegedHandlers(
  privilegedContracts,
  {
    async geminiExtract(args) {
      try {
        const answer = await geminiGenerate(
          args.apiKey,
          args.prompt,
          args.image,
          JSON.parse(args.responseSchemaJson) as unknown,
        );
        // Structured output should already be JSON; validate before
        // handing it on so callers never parse prose.
        return { ok: true, json: JSON.stringify(JSON.parse(answer) as unknown), error: "" };
      } catch (error) {
        return { ok: false, json: "", error: errorText(error) };
      }
    },
    async geminiPing(args) {
      try {
        // Ping proves the key, so it runs on the fast model —
        // a hung flash must not make Test report "not connected".
        // One retry: a dropped connection proves nothing either.
        await geminiGenerate(
          args.apiKey, "Reply with exactly: ok", null, null,
          PING_ATTEMPTS, 50_000,
        );
        return { ok: true, error: "" };
      } catch (error) {
        return { ok: false, error: errorText(error) };
      }
    },
    async sanitizeImage(args) {
      const fail = (error: string) => ({
        ok: false, dataBase64: "", mimeType: "", extension: "", error,
      });
      try {
        const bytes = Buffer.from(args.dataBase64, "base64");
        const { default: sharp } = await import("sharp");
        const image = sharp(bytes, { failOn: "error" }).rotate();
        const meta = await image.metadata();
        if (!meta.width || !meta.height || meta.width > 12_000
          || meta.height > 12_000
          || meta.width * meta.height > 60_000_000) {
          return fail("too-large");
        }
        const out = args.kind === "jpeg"
          ? { bytes: await image.jpeg({ quality: 92 }).toBuffer(), mimeType: "image/jpeg", extension: "jpg" }
          : args.kind === "webp"
            ? { bytes: await image.webp({ quality: 92 }).toBuffer(), mimeType: "image/webp", extension: "webp" }
            : { bytes: await image.png().toBuffer(), mimeType: "image/png", extension: "png" };
        return {
          ok: true, dataBase64: out.bytes.toString("base64"),
          mimeType: out.mimeType, extension: out.extension, error: "",
        };
      } catch {
        return fail("unreadable");
      }
    },
    async extractPdfText(args) {
      try {
        // Dynamic import: if the PDF reader cannot load in this
        // process, only this handler fails and the caller falls
        // back to sending the file — Gemini work is unaffected.
        const { extractText, getDocumentProxy } = await import("unpdf");
        const bytes = Uint8Array.from(
          atob(args.dataBase64), (char) => char.charCodeAt(0),
        );
        const pdf = await getDocumentProxy(bytes);
        const { text } = await extractText(pdf, { mergePages: false });
        const rawPages = Array.isArray(text) ? text : [text];
        // Repeated pages (split/merged statements carry the
        // same pages twice, differing only in a footer line)
        // would double every line in the review sheet. A page
        // whose lines almost all appear on an earlier kept
        // page is the same page again — skip it.
        const keptLineSets: Array<Set<string>> = [];
        const pages: string[] = [];
        let totalChars = 0;
        for (const rawPage of rawPages) {
          const page = rawPage.trim();
          if (!page) continue;
          const lines = new Set(
            page.split("\n").map((l) => l.trim()).filter(Boolean));
          const repeated = lines.size > 3 && keptLineSets.some((kept) => {
            const shared = [...lines].filter((l) => kept.has(l)).length;
            return shared / Math.min(lines.size, kept.size) >= 0.9;
          });
          if (repeated) continue;
          if (totalChars + page.length > 240_000) break;
          keptLineSets.push(lines);
          pages.push(page.slice(0, 60_000));
          totalChars += page.length;
          if (pages.length >= 200) break;
        }
        return { ok: pages.length > 0, pages, error: "" };
      } catch {
        return { ok: false, pages: [], error: "unreadable" };
      }
    },
    async geminiStatus() {
      try {
        await geminiSurrogate();
        return { connected: true, fingerprint: "••••••••••••", error: "" };
      } catch (error) {
        return { connected: false, fingerprint: "", error: errorText(error) };
      }
    },
  },
);
