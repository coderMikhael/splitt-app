// Gemini failure handling — a dropped connection retries like
// an overload does, and no raw upstream error (HTTP codes,
// ECONNRESET, internal routes) ever reaches the UI.
// Run: bun test tests/unit
import { describe, expect, test } from "bun:test";
import {
  geminiPlainError, isTransientGeminiError, statementGeminiError,
} from "../../server/src/geminiErrors";

describe("isTransientGeminiError", () => {
  test("dropped connections retry (the Dec 18 statement failure)", () => {
    expect(isTransientGeminiError("read ECONNRESET")).toBe(true);
    expect(isTransientGeminiError("fetch failed · connect ECONNREFUSED"))
      .toBe(true);
    expect(isTransientGeminiError("socket hang up")).toBe(true);
  });
  test("overload and hangs retry", () => {
    expect(isTransientGeminiError("Gemini HTTP 503: high demand")).toBe(true);
    expect(isTransientGeminiError("Gemini HTTP 429: quota")).toBe(true);
    expect(isTransientGeminiError("Gemini gemini-flash-latest timed out"))
      .toBe(true);
  });
  test("a rejected key never retries", () => {
    expect(isTransientGeminiError("Gemini HTTP 400: API key not valid"))
      .toBe(false);
    expect(isTransientGeminiError("Gemini HTTP 403: permission denied"))
      .toBe(false);
  });
});

describe("plain wording", () => {
  const rawErrors = [
    "read ECONNRESET",
    "Gemini HTTP 503: This model is currently experiencing high demand",
    "Gemini HTTP 400: API key not valid. Please pass a valid API key.",
    "authd surrogate HTTP 404 (/run/hatch/auth/authd.sock)",
    "Gemini returned no answer",
    "",
  ];
  test("statement errors never leak the raw error", () => {
    for (const raw of rawErrors) {
      const worded = statementGeminiError(raw);
      expect(worded).not.toMatch(/ECONN|HTTP \d|authd|surrogate|socket/i);
      expect(worded.length).toBeGreaterThan(10);
    }
    expect(statementGeminiError("read ECONNRESET"))
      .toContain("connection dropped");
  });
  test("key errors never leak the raw error", () => {
    for (const raw of rawErrors) {
      expect(geminiPlainError(raw))
        .not.toMatch(/ECONN|HTTP \d|authd|surrogate|socket/i);
    }
    expect(geminiPlainError("Gemini HTTP 400: API key not valid"))
      .toContain("rejected that key");
  });
});
