// Typed RPC client. Types come straight from `server/src/actions.ts` — no
// codegen. Every call carries the signed-in session id (injected here,
// from the auth seam's storage) so the server can verify identity;
// screens pass actorId as before and never handle the credential.
import type { Actions } from "../../server/src/actions";
import { createActionClient } from "@hatch/space-sdk/client";

const raw = createActionClient<typeof Actions>();

function storedSessionId(): string | null {
  try {
    const text = window.localStorage.getItem("splitt.session.v2");
    if (!text) return null;
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object" && "sessionId" in parsed) {
      const sessionId = (parsed as { sessionId: unknown }).sessionId;
      return typeof sessionId === "string" ? sessionId : null;
    }
    return null;
  } catch {
    return null;
  }
}

export const api = new Proxy(raw, {
  get(target, prop, receiver) {
    const value = Reflect.get(target, prop, receiver) as unknown;
    if (typeof value !== "function") return value;
    return (args: Record<string, unknown> = {}) =>
      (value as (a: Record<string, unknown>) => unknown)({
        sessionId: storedSessionId(),
        ...args,
        // An explicit sessionId in args (sign-out) wins; otherwise
        // the stored one above stands.
        ...(args.sessionId === undefined
          ? { sessionId: storedSessionId() }
          : {}),
      });
  },
}) as typeof raw;

export type { ApiResponse } from "@hatch/space-sdk/client";
