// Auth seam — the ONLY client module that knows how sign-in works.
//
// Sign-in is email + password or an emailed code, verified on
// the server, which creates a session row an admin can see and
// kill. Sessions last 90 days and renew on use, so this stored
// { userId, sessionId } normally survives refreshes and restarts
// indefinitely; getState validates it and the app signs out
// locally only if it was killed or finally expired. On an
// enrolled device the stored session opens behind a Face ID /
// fingerprint lock (lib/biometric.ts).
import { useSyncExternalStore } from "react";

export interface Session { userId: number; sessionId: string | null }

const STORAGE_KEY = "splitt.session.v2";
const listeners = new Set<() => void>();
let cached: Session | null | undefined;

function readStorage(): Session | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && "userId" in parsed) {
      const userId = (parsed as { userId: unknown }).userId;
      const sessionId = (parsed as { sessionId?: unknown }).sessionId;
      if (typeof userId === "number" && Number.isInteger(userId)) {
        return {
          userId,
          sessionId: typeof sessionId === "string" ? sessionId : null,
        };
      }
    }
    return null;
  } catch {
    return null;
  }
}

function emit() {
  cached = undefined;
  for (const listener of listeners) listener();
}

const auth = {
  getSession(): Session | null {
    if (cached === undefined) cached = readStorage();
    return cached;
  },
  signIn(userId: number, sessionId: string | null) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ userId, sessionId }));
    } catch {
      cached = { userId, sessionId };
      for (const listener of listeners) listener();
      return;
    }
    emit();
  },
  signOut() {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Nothing persisted; clearing the cache below is enough.
    }
    cached = null;
    for (const listener of listeners) listener();
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

/** Current session, or null when signed out. The one hook screens use. */
export function useSession(): Session | null {
  return useSyncExternalStore(auth.subscribe, auth.getSession, () => null);
}

export const signIn = (userId: number, sessionId: string | null) =>
  auth.signIn(userId, sessionId);
export const signOut = () => auth.signOut();

/** Short device label stored with the session (Admin → Sessions). */
export function deviceLabel(): string {
  const ua = navigator.userAgent;
  const os = /iPhone/.test(ua) ? "iPhone"
    : /iPad/.test(ua) ? "iPad"
    : /Android/.test(ua) ? "Android"
    : /Macintosh|Mac OS/.test(ua) ? "Mac"
    : /Windows/.test(ua) ? "Windows"
    : /Linux/.test(ua) ? "Linux" : "Device";
  const browser = /Edg\//.test(ua) ? "Edge"
    : /CriOS|Chrome\//.test(ua) ? "Chrome"
    : /FxiOS|Firefox\//.test(ua) ? "Firefox"
    : /Safari\//.test(ua) ? "Safari" : "";
  return browser ? `${os} · ${browser}` : os;
}
