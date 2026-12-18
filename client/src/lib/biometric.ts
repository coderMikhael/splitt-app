// Biometric unlock — Face ID on Apple devices, face/fingerprint
// on Android, via the WebAuthn platform authenticator.
//
// How it works: after a normal sign-in (email + password or
// emailed code), the person can enrol this device. Enrolment
// creates a platform credential whose private key never leaves
// the device's secure hardware (Secure Enclave / StrongBox).
// Splitt's session itself stays signed in (long-lived, renewed
// on use — see server sessions); on each open, if this device
// is enrolled, the app stays locked until the platform
// authenticator verifies the person with Face ID / fingerprint.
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
const STORAGE_KEY = "splitt.biometric.v1";

interface Enrolment { userId: number; credentialId: string }

function readEnrolment(): Enrolment | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object"
      && "userId" in parsed && "credentialId" in parsed) {
      const { userId, credentialId } = parsed as Enrolment;
      if (typeof userId === "number" && typeof credentialId === "string") {
        return { userId, credentialId };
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

/** Whether Face ID / fingerprint enrolment can run in this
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

/** What to call it on this device: Face ID on Apple, fingerprint
 *  elsewhere (Android face unlock answers the same prompt). */
export function biometricLabel(): string {
  return /iPhone|iPad|Macintosh|Mac OS/.test(navigator.userAgent)
    ? "Face ID" : "Fingerprint";
}

/** The enrolled person on this device, or null. */
export function biometricEnrolledUserId(): number | null {
  return readEnrolment()?.userId ?? null;
}

/** Enrol this device for the signed-in person. Throws when the
 *  person cancels or the device refuses — callers stay signed in
 *  either way. */
export async function enrolBiometric(
  userId: number, name: string,
): Promise<void> {
  let credential: Credential | null;
  try {
    credential = await navigator.credentials.create({
    publicKey: {
      challenge: challenge(),
      rp: { name: "Splitt" },
      user: {
        id: new TextEncoder().encode(`splitt-user-${userId}`),
        name,
        displayName: name,
      },
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -257 },
      ],
      authenticatorSelection: {
        authenticatorAttachment: "platform",
        userVerification: "required",
        residentKey: "preferred",
      },
      timeout: 60_000,
      attestation: "none",
    },
    });
  } catch (error) {
    const label = biometricLabel();
    const name_ = error instanceof DOMException ? error.name : "";
    if (name_ === "InvalidStateError") {
      // A credential for this person already exists on this
      // device — that IS enrolment. Its id isn't handed back,
      // so unlock asks the platform for the discoverable one.
      window.localStorage.setItem(
        STORAGE_KEY, JSON.stringify({ userId, credentialId: "" }));
      return;
    }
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
  if (!(credential instanceof PublicKeyCredential)) {
    throw new Error(`${biometricLabel()} enrolment didn't finish — try again.`);
  }
  const enrolment: Enrolment = {
    userId, credentialId: toBase64Url(credential.rawId),
  };
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(enrolment));
}

/** Verify the enrolled person with Face ID / fingerprint.
 *  Resolves true only when the platform authenticator accepts;
 *  false on cancel, mismatch, or no enrolment. */
export async function unlockWithBiometric(
  userId: number,
): Promise<boolean> {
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
        timeout: 60_000,
      },
    });
    return assertion instanceof PublicKeyCredential;
  } catch {
    return false;
  }
}

export function disableBiometric(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch { /* nothing persisted to remove */ }
}
