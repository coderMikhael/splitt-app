// Passkey / Face ID device sign-in verification.
//
// Enrolment (after a password or emailed-code sign-in) stores
// the WebAuthn credential's public key server-side and issues
// a random device token (only its SHA-256 hash is stored),
// tied to that credential and expiring 30 days after the full
// sign-in that issued it. Passkey sign-in does NOT extend the
// expiry: once it passes, password or emailed code is required
// again, which re-issues the token for another 30 days.
// Signing out revokes the session only — the device credential
// survives, so the login screen can offer Face ID / fingerprint.
//
// A passkey sign-in is a real WebAuthn assertion check, not a
// token alone: server-issued single-use challenge, origin and
// RP-id hash, user-presence + user-verification flags, and the
// signature over authenticatorData || SHA-256(clientDataJSON)
// verified against the stored public key.
import { createHash, createPublicKey, verify } from "node:crypto";

export const DEVICE_CREDENTIAL_MS = 30 * 86_400_000;

const sha256 = (data: Buffer | string): Buffer =>
  createHash("sha256").update(data).digest();

export const hashDeviceToken = (token: string): string =>
  sha256(token).toString("hex");

export const hashChallenge = (challenge: Buffer): string =>
  sha256(challenge).toString("hex");

const fromBase64Url = (text: string): Buffer =>
  Buffer.from(text.replace(/-/g, "+").replace(/_/g, "/"), "base64");

export interface AssertionInput {
  credentialId: string;
  authenticatorData: string; // base64url
  clientDataJSON: string; // base64url
  signature: string; // base64url
}

export interface StoredCredential {
  credentialId: string;
  publicKey: string; // base64url SPKI DER
  alg: number; // COSE alg: -7 ES256, -257 RS256
  challengeHash: string;
  challengeExpiresAt: Date | null;
}

const allowedOrigin = (origin: string): URL | null => {
  try {
    const url = new URL(origin);
    if (url.protocol === "https:"
      && (url.hostname === "splitt-app.vercel.app"
        || url.hostname.endsWith(".vercel.app"))) return url;
    if (url.hostname === "localhost" || url.hostname === "127.0.0.1") {
      return url;
    }
    return null;
  } catch {
    return null;
  }
};

/** Throws a plain error on any mismatch; returns nothing on success. */
export function verifyAssertion(
  stored: StoredCredential, input: AssertionInput,
): void {
  const fail = () => {
    throw new Error("Face ID sign-in didn't verify — use password or email code.");
  };
  if (!stored.challengeHash || !stored.challengeExpiresAt
    || stored.challengeExpiresAt.getTime() <= Date.now()) fail();
  if (input.credentialId !== stored.credentialId) fail();

  let clientData: { type?: unknown; challenge?: unknown; origin?: unknown };
  try {
    clientData = JSON.parse(
      fromBase64Url(input.clientDataJSON).toString("utf8")) as typeof clientData;
  } catch { return fail(); }
  if (clientData.type !== "webauthn.get"
    || typeof clientData.challenge !== "string"
    || typeof clientData.origin !== "string") fail();
  const origin = allowedOrigin(clientData.origin as string);
  if (!origin) fail();
  // Single-use server challenge, compared by hash.
  if (hashChallenge(fromBase64Url(clientData.challenge as string))
    !== stored.challengeHash) fail();

  const authData = fromBase64Url(input.authenticatorData);
  if (authData.length < 37) fail();
  // RP ID hash must be SHA-256 of the origin's hostname.
  if (!authData.subarray(0, 32).equals(sha256((origin as URL).hostname))) fail();
  const flags = authData[32] as number;
  const userPresent = (flags & 0x01) !== 0;
  const userVerified = (flags & 0x04) !== 0;
  if (!userPresent || !userVerified) fail();

  const signed = Buffer.concat([
    authData, sha256(fromBase64Url(input.clientDataJSON)),
  ]);
  let ok = false;
  try {
    const key = createPublicKey({
      key: fromBase64Url(stored.publicKey), format: "der", type: "spki",
    });
    ok = verify(
      "sha256", signed, key, fromBase64Url(input.signature));
  } catch {
    ok = false;
  }
  if (!ok) fail();
}

/** Whether a base64url SPKI public key parses (enrolment gate). */
export function isUsablePublicKey(publicKey: string, alg: number): boolean {
  if (alg !== -7 && alg !== -257) return false;
  try {
    createPublicKey({
      key: fromBase64Url(publicKey), format: "der", type: "spki",
    });
    return true;
  } catch {
    return false;
  }
}
