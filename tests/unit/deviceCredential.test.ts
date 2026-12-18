// Passkey assertion verification: a real ES256 keypair signs a
// WebAuthn-shaped assertion; tampering, wrong challenge, wrong
// origin and missing user verification must all fail.
import { describe, expect, test } from "bun:test";
import {
  createHash, generateKeyPairSync, randomBytes, sign,
} from "node:crypto";
import {
  hashChallenge, verifyAssertion, type StoredCredential,
} from "../../server/src/deviceCredential";

const sha256 = (data: Buffer | string) =>
  createHash("sha256").update(data).digest();
const b64url = (data: Buffer) => data.toString("base64url");

function makeAssertion(overrides: {
  origin?: string; flags?: number; challenge?: Buffer;
} = {}) {
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const challenge = overrides.challenge ?? randomBytes(32);
  const origin = overrides.origin ?? "https://splitt-app.vercel.app";
  const clientDataJSON = Buffer.from(JSON.stringify({
    type: "webauthn.get",
    challenge: b64url(challenge),
    origin,
    crossOrigin: false,
  }));
  const rpIdHash = sha256(new URL(origin).hostname);
  const authData = Buffer.concat([
    rpIdHash,
    Buffer.from([overrides.flags ?? 0x05]), // UP + UV
    Buffer.from([0, 0, 0, 1]), // sign count
  ]);
  const signature = sign(
    "sha256", Buffer.concat([authData, sha256(clientDataJSON)]),
    privateKey);
  const stored: StoredCredential = {
    credentialId: "cred-1",
    publicKey: b64url(publicKey.export({
      format: "der", type: "spki",
    }) as Buffer),
    alg: -7,
    challengeHash: hashChallenge(challenge),
    challengeExpiresAt: new Date(Date.now() + 60_000),
  };
  const input = {
    credentialId: "cred-1",
    authenticatorData: b64url(authData),
    clientDataJSON: b64url(clientDataJSON),
    signature: b64url(signature),
  };
  return { stored, input };
}

describe("verifyAssertion", () => {
  test("valid ES256 assertion passes", () => {
    const { stored, input } = makeAssertion();
    expect(() => verifyAssertion(stored, input)).not.toThrow();
  });
  test("wrong challenge fails", () => {
    const { stored, input } = makeAssertion();
    stored.challengeHash = hashChallenge(randomBytes(32));
    expect(() => verifyAssertion(stored, input)).toThrow();
  });
  test("expired challenge fails", () => {
    const { stored, input } = makeAssertion();
    stored.challengeExpiresAt = new Date(Date.now() - 1);
    expect(() => verifyAssertion(stored, input)).toThrow();
  });
  test("foreign origin fails", () => {
    const { stored, input } = makeAssertion({
      origin: "https://evil.example.com",
    });
    expect(() => verifyAssertion(stored, input)).toThrow();
  });
  test("no user verification fails", () => {
    const { stored, input } = makeAssertion({ flags: 0x01 });
    expect(() => verifyAssertion(stored, input)).toThrow();
  });
  test("tampered signature fails", () => {
    const { stored, input } = makeAssertion();
    const sig = Buffer.from(input.signature, "base64url");
    sig[sig.length - 1] = (sig[sig.length - 1] as number) ^ 0xff;
    input.signature = b64url(sig);
    expect(() => verifyAssertion(stored, input)).toThrow();
  });
});
