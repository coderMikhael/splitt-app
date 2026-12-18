// Biometric unlock — Passkey on Apple devices, passkey
// on Android, via the WebAuthn platform authenticator.
//
// How it works: after a normal sign-in (email + password or
// emailed code), the person can enrol this device. Enrolment
// creates a platform credential whose private key never leaves
// the device's secure hardware (Secure Enclave / StrongBox).
// Splitt's session itself stays signed in (long-lived, renewed
// on use — see server sessions); on each open, if this device
// is enrolled, the app stays locked until the platform
// authenticator verifies the person with Passkey.
// Password or emailed code always remain as the fallback.
//
// Setup has two entry points, both always visible: the offer
// after each sign-in (until enrolled — "Not now" only dismisses
// it for that sign-in, never for good), and Config → Sign-in.
// Where this window blocks WebAuthn (the sandboxed Muse window
// can deny publickey-credentials-create/get) or the device has
// no platform authenticator, setup cannot run here — Config
// shows "can't be set up here" when blocked and "isn't
// available on this device" only when genuinely unsupported
// (no internal explanation in the UI either way), and sign-in
// works exactly as before.
import { api } from "../api";
import { deviceLabel } from "./auth";

const STORAGE_KEY = "splitt.biometric.v1";

interface Enrolment {
  userId: number;
  credentialId: string;
  /** Display name for the login-screen offer. */
  name?: string;
  /** WebAuthn public key (base64url SPKI) + COSE alg, kept so
   *  a password/code sign-in can re-issue the 30-day device
   *  token without creating a new credential. */
  publicKey?: string;
  alg?: number;
  /** Server device token (hashed server-side, 30-day expiry).
   *  Survives sign-out — that is the point. */
  deviceToken?: string;
  deviceExpiresAt?: string;
}

function readEnrolment(): Enrolment | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object"
      && "userId" in parsed && "credentialId" in parsed) {
      const enrolment = parsed as Enrolment;
      if (typeof enrolment.userId === "number"
        && typeof enrolment.credentialId === "string") {
        return enrolment;
      }
    }
    return null;
  } catch {
    return null;
  }
}

const toBase64Url = (bytes: ArrayBuffer): string => {
  const binary = Array.from(new Uint8Array(bytes),
    (b) => String.fromCharCode(b)).join("");
  return window.btoa(binary)
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

const fromBase64Url = (text: string): BufferSource => {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/")
    .padEnd(Math.ceil(text.length / 4) * 4, "=");
  const binary = window.atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
};

const challenge = (): BufferSource =>
  window.crypto.getRandomValues(new Uint8Array(32));

export type BiometricAvailability = "available" | "blocked" | "unsupported";

/** Whether Passkey enrolment can run in this
 *  window on this device — and when it can't, why not, so the
 *  UI can say so instead of silently offering nothing:
 *  "blocked" = the device may have it, but this window's
 *  permissions policy denies creating/using a credential
 *  (enrolment there always ended in "didn't finish");
 *  "unsupported" = no WebAuthn platform authenticator here. */
export async function biometricAvailability(): Promise<BiometricAvailability> {
  try {
    if (!window.isSecureContext || !window.PublicKeyCredential
      || !navigator.credentials?.create
      || !navigator.credentials?.get) {
      return "unsupported";
    }
    const policy = (document as unknown as {
      permissionsPolicy?: { allowsFeature(name: string): boolean };
      featurePolicy?: { allowsFeature(name: string): boolean };
    }).permissionsPolicy
      ?? (document as unknown as {
        featurePolicy?: { allowsFeature(name: string): boolean };
      }).featurePolicy;
    if (policy && (!policy.allowsFeature("publickey-credentials-create")
      || !policy.allowsFeature("publickey-credentials-get"))) {
      return "blocked";
    }
    return await PublicKeyCredential
      .isUserVerifyingPlatformAuthenticatorAvailable()
      ? "available" : "unsupported";
  } catch {
    return "unsupported";
  }
}

/** One name everywhere: Passkey. */
export function biometricLabel(): string {
  return "Passkey";
}

/** The enrolled person on this device, or null. */
export function biometricEnrolledUserId(): number | null {
  return readEnrolment()?.userId ?? null;
}

const saveEnrolment = (enrolment: Enrolment) =>
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(enrolment));

/** Issue/refresh the server device token for a credential.
 *  Needs the live password/code session (api injects it); the
 *  30-day window restarts from this full sign-in. */
async function issueDeviceToken(enrolment: Enrolment): Promise<Enrolment> {
  if (!enrolment.publicKey || enrolment.alg === undefined) return enrolment;
  const { deviceToken, expiresAt } = await api.enrolDeviceCredential({
    actorId: enrolment.userId,
    credentialId: enrolment.credentialId,
    publicKey: enrolment.publicKey,
    alg: enrolment.alg,
    device: deviceLabel(),
  });
  const saved = { ...enrolment, deviceToken, deviceExpiresAt: expiresAt };
  saveEnrolment(saved);
  return saved;
}

/** After a password/code sign-in: if this device already has a
 *  credential for the person, quietly re-issue its 30-day
 *  device token. Returns true when passkey sign-in is live. */
export async function refreshDeviceCredential(
  userId: number, name: string,
): Promise<boolean> {
  const enrolment = readEnrolment();
  if (!enrolment || enrolment.userId !== userId || !enrolment.publicKey) {
    return false;
  }
  try {
    await issueDeviceToken({ ...enrolment, name });
    return true;
  } catch {
    return false;
  }
}

/** The passkey sign-in offer for the login screen, or null.
 *  Expired offers say so (password/code required again). */
export function deviceSignInOffer(): {
  userId: number; name: string; expired: boolean;
} | null {
  const enrolment = readEnrolment();
  if (!enrolment?.deviceToken || !enrolment.credentialId) return null;
  return {
    userId: enrolment.userId,
    name: enrolment.name ?? "",
    expired: !enrolment.deviceExpiresAt
      || new Date(enrolment.deviceExpiresAt).getTime() <= Date.now(),
  };
}

/** Sign in with Passkey after sign-out: server
 *  challenge, platform assertion, server verifies the signature
 *  against the enrolled public key and the 30-day expiry. */
export async function signInWithBiometric(): Promise<{
  userId: number; sessionId: string;
}> {
  if (document.visibilityState !== "visible" || !document.hasFocus()) {
    throw new Error(`${biometricLabel()} sign-in didn't finish — try again.`);
  }
  const enrolment = readEnrolment();
  if (!enrolment?.deviceToken) {
    throw new Error(
      `${biometricLabel()} sign-in isn't set up on this device.`);
  }
  const { challenge } = await api.deviceLoginChallenge({
    deviceToken: enrolment.deviceToken,
  });
  const assertion = await navigator.credentials.get({
    publicKey: {
      challenge: fromBase64Url(challenge),
      allowCredentials: [{
        type: "public-key" as const,
        id: fromBase64Url(enrolment.credentialId),
        transports: ["internal" as const],
      }],
      userVerification: "required",
      rpId: window.location.hostname,
      timeout: 60_000,
    },
  });
  if (!(assertion instanceof PublicKeyCredential)
    || !(assertion.response instanceof AuthenticatorAssertionResponse)) {
    throw new Error(`${biometricLabel()} sign-in didn't finish — try again.`);
  }
  const result = await api.deviceLogin({
    deviceToken: enrolment.deviceToken,
    credentialId: enrolment.credentialId,
    authenticatorData: toBase64Url(assertion.response.authenticatorData),
    clientDataJSON: toBase64Url(assertion.response.clientDataJSON),
    signature: toBase64Url(assertion.response.signature),
    device: deviceLabel(),
  });
  return { userId: result.userId, sessionId: result.sessionId };
}

/** Enrol this device for the signed-in person. Throws when the
 *  person cancels or the device refuses — callers stay signed in
 *  either way. Also registers the credential server-side and
 *  stores the 30-day device token for sign-in after sign-out. */
export async function enrolBiometric(
  userId: number, name: string,
): Promise<void> {
  const existing = readEnrolment();
  if (existing?.userId === userId && existing.publicKey) {
    // Already enrolled here: confirm with Passkey, then just
    // re-issue the 30-day token — no new credential.
    if (!(await unlockWithBiometric(userId))) {
      throw new Error(`${biometricLabel()} didn't match — try again.`);
    }
    await issueDeviceToken({ ...existing, name });
    return;
  }
  const create = (handle: string) => navigator.credentials.create({
    publicKey: {
      challenge: challenge(),
      rp: { id: window.location.hostname, name: "Splitt" },
      user: {
        id: new TextEncoder().encode(handle),
        name,
        displayName: name,
      },
      pubKeyCredParams: [
        { type: "public-key" as const, alg: -7 },
        { type: "public-key" as const, alg: -257 },
      ],
      authenticatorSelection: {
        authenticatorAttachment: "platform" as const,
        userVerification: "required" as const,
        residentKey: "required" as const,
        requireResidentKey: true,
      },
      timeout: 60_000,
      attestation: "none" as const,
    },
  });
  let credential: Credential | null;
  try {
    try {
      credential = await create(`splitt-user-${userId}`);
    } catch (error) {
      // A credential from an older enrolment (no public key kept)
      // already exists for this handle — make a fresh one under
      // a new handle so its public key can be registered.
      if (!(error instanceof DOMException)
        || error.name !== "InvalidStateError") throw error;
      credential = await create(`splitt-user-${userId}-${Date.now()}`);
    }
  } catch (error) {
    const label = biometricLabel();
    const name_ = error instanceof DOMException ? error.name : "";
    throw new Error(
      name_ === "NotAllowedError" || name_ === "AbortError"
        ? `${label} enrolment was cancelled.`
        : name_ === "SecurityError"
          ? `${label} can't be set up here.`
          : name_ === "NotSupportedError"
            ? `${label} isn't available on this device.`
            : `${label} enrolment didn't finish — try again.`,
    );
  }
  if (!(credential instanceof PublicKeyCredential)
    || !(credential.response instanceof AuthenticatorAttestationResponse)) {
    throw new Error(`${biometricLabel()} enrolment didn't finish — try again.`);
  }
  const publicKey = credential.response.getPublicKey?.();
  const alg = credential.response.getPublicKeyAlgorithm?.();
  if (!publicKey || alg === undefined) {
    throw new Error(`${biometricLabel()} enrolment didn't finish — try again.`);
  }
  await issueDeviceToken({
    userId,
    name,
    credentialId: toBase64Url(credential.rawId),
    publicKey: toBase64Url(publicKey),
    alg,
  });
}

/** Verify the enrolled person with Passkey.
 *  Resolves true only when the platform authenticator accepts;
 *  false on cancel, mismatch, or no enrolment. */
export async function unlockWithBiometric(
  userId: number,
): Promise<boolean> {
  // Never surface an OS prompt from a background/unfocused tab.
  if (document.visibilityState !== "visible" || !document.hasFocus()) {
    return false;
  }
  const enrolment = readEnrolment();
  if (!enrolment || enrolment.userId !== userId) return false;
  try {
    const assertion = await navigator.credentials.get({
      publicKey: {
        challenge: challenge(),
        ...(enrolment.credentialId
          ? {
            allowCredentials: [{
              type: "public-key" as const,
              id: fromBase64Url(enrolment.credentialId),
              transports: ["internal" as const],
            }],
          }
          : {}),
        userVerification: "required",
        rpId: window.location.hostname,
        timeout: 60_000,
      },
    });
    return assertion instanceof PublicKeyCredential;
  } catch {
    return false;
  }
}

export function disableBiometric(): void {
  const enrolment = readEnrolment();
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch { /* nothing persisted to remove */ }
  if (enrolment?.credentialId) {
    void api.revokeDeviceCredential({
      actorId: enrolment.userId,
      credentialId: enrolment.credentialId,
    }).catch(() => undefined);
  }
}

// App lock: an enrolled device re-locks after a fixed 15
// minutes idle or in the background (banking-app behaviour),
// then Passkey unlocks again.
export function biometricLockMinutes(): number {
  return 15;
}

/** Conditional mediation (passkey autofill): the browser offers
 *  the discoverable credential in the email field's autofill.
 *  Returns an abort function; silent when unsupported. */
export function startConditionalPasskey(
  onSignIn: (userId: number, sessionId: string) => void,
): () => void {
  const enrolment = readEnrolment();
  if (!enrolment?.deviceToken || !window.PublicKeyCredential) return () => undefined;
  const abort = new AbortController();
  void (async () => {
    try {
      const available = await (PublicKeyCredential as unknown as {
        isConditionalMediationAvailable?: () => Promise<boolean>;
      }).isConditionalMediationAvailable?.();
      if (!available || abort.signal.aborted) return;
      const { challenge } = await api.deviceLoginChallenge({
        deviceToken: enrolment.deviceToken as string,
      });
      const assertion = await navigator.credentials.get({
        mediation: "conditional" as CredentialMediationRequirement,
        signal: abort.signal,
        publicKey: {
          challenge: fromBase64Url(challenge),
          allowCredentials: [],
          userVerification: "required",
          rpId: window.location.hostname,
          timeout: 300_000,
        },
      });
      if (!(assertion instanceof PublicKeyCredential)
        || !(assertion.response instanceof AuthenticatorAssertionResponse)) return;
      const result = await api.deviceLogin({
        deviceToken: enrolment.deviceToken as string,
        credentialId: toBase64Url(assertion.rawId),
        authenticatorData: toBase64Url(assertion.response.authenticatorData),
        clientDataJSON: toBase64Url(assertion.response.clientDataJSON),
        signature: toBase64Url(assertion.response.signature),
        device: deviceLabel(),
      });
      onSignIn(result.userId, result.sessionId);
    } catch { /* autofill dismissed / unsupported — manual paths remain */ }
  })();
  return () => abort.abort();
}

/** Tell the platform which credentials are still accepted, so
 *  removed passkeys disappear from autofill (Chrome signal API). */
export function signalAcceptedCredentials(): void {
  const enrolment = readEnrolment();
  const signal = (PublicKeyCredential as unknown as {
    signalAllAcceptedCredentials?: (o: unknown) => Promise<void>;
  })?.signalAllAcceptedCredentials;
  if (!signal || !enrolment) return;
  void signal({
    rpId: window.location.hostname,
    userId: toBase64Url(new TextEncoder().encode(`splitt-user-${enrolment.userId}`).buffer as ArrayBuffer),
    allAcceptedCredentialIds: [enrolment.credentialId],
  }).catch(() => undefined);
}
