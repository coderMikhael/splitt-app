// Clerk Frontend API client — sign-in runs HERE, on the server,
// not through ClerkJS in the browser. The Muse shell can sandbox
// the page without allow-same-origin (desktop), where
// document.cookie / web storage throw and ClerkJS cannot even
// load — password and emailed-code sign-in died before starting.
// Server-side there are no cookies to read: Clerk's client token
// travels in the Authorization header, the session JWT it returns
// is verified against Clerk's JWKS in auth.ts, and Splitt's own
// session is created from that. Email + password or emailed
// code only — no Google or other social sign-in.
// No secret key here — the Frontend API is the public sign-in API,
// the same one ClerkJS calls. Passwords/codes pass through to
// Clerk and are never stored or logged.
const FAPI = process.env.CLERK_FRONTEND_API_URL ?? "https://bursting-kid-8905.clerk.accounts.dev/v1/client";
const API_VERSION = "2025-04-10";

interface Factor {
  strategy: string;
  email_address_id?: string;
}
interface SignInAttempt {
  id: string;
  status: string;
  created_session_id: string | null;
  supported_first_factors?: Factor[] | null;
  supported_second_factors?: Factor[] | null;
}
interface ClerkClientState {
  sessions?: Array<{
    id: string;
    last_active_token?: { jwt?: string } | null;
  }>;
}
interface FapiReply {
  attempt: SignInAttempt | null;
  client: ClerkClientState | null;
  clientToken: string;
}

/** A sign-in either finished (session JWT) or needs an emailed
 *  code to continue (first factor, or second factor when Clerk
 *  asks for extra proof on a new device). */
export type ClerkSignInResult =
  | { kind: "token"; token: string }
  | {
      kind: "code";
      signInId: string;
      clientToken: string;
      factor: "first" | "second";
    };

/** Clerk's own error text can reveal whether an account exists
 *  ("Couldn't find your account") — it never reaches the screen.
 *  Every failure is the caller's plain generic message; only a
 *  lockout/rate-limit hint survives, without naming the account. */
export function genericClerkError(
  clerkMessage: string | undefined, fallback: string,
): string {
  if (clerkMessage && /lock|too many|rate.?limit/i.test(clerkMessage)) {
    return "Too many sign-in tries — wait a bit, then try again.";
  }
  return fallback;
}

async function fapi(
  path: string,
  form: Record<string, string>,
  clientToken = "",
  failureMessage = "Sign-in failed — try again.",
): Promise<FapiReply> {
  let response: Response;
  try {
    response = await fetch(`${FAPI}${path}?__clerk_api_version=${API_VERSION}`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        ...(clientToken
          ? { Authorization: `Bearer ${clientToken}` }
          : {}),
      },
      body: new URLSearchParams(form).toString(),
    });
  } catch {
    throw new Error("Couldn't reach sign-in — check your connection and try again.");
  }
  const body = (await response.json().catch(() => null)) as {
    response?: SignInAttempt;
    client?: ClerkClientState;
    errors?: Array<{ long_message?: string; message?: string }>;
    meta?: { client?: ClerkClientState };
  } | null;
  const nextToken =
    response.headers.get("authorization")?.replace(/^Bearer\s+/i, "")
    ?? clientToken;
  if (!response.ok || !body?.response) {
    const message = body?.errors?.[0]?.long_message
      ?? body?.errors?.[0]?.message;
    throw new Error(genericClerkError(message, failureMessage));
  }
  return {
    attempt: body.response,
    client: body.client ?? body.meta?.client ?? null,
    clientToken: nextToken,
  };
}

/** Session JWT from a completed attempt: the client's active
 *  token, or one minted for the created session. */
async function sessionToken(reply: FapiReply): Promise<string> {
  const sessionId = reply.attempt?.created_session_id;
  const session = reply.client?.sessions?.find((s) => s.id === sessionId)
    ?? reply.client?.sessions?.[0];
  const jwt = session?.last_active_token?.jwt;
  if (jwt) return jwt;
  if (!sessionId) throw new Error("Sign-in failed — try again.");
  let response: Response;
  try {
    response = await fetch(
      `${FAPI}/sessions/${sessionId}/tokens?__clerk_api_version=${API_VERSION}`,
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
        headers: { Authorization: `Bearer ${reply.clientToken}` },
      },
    );
  } catch {
    throw new Error("Couldn't reach sign-in — check your connection and try again.");
  }
  const body = (await response.json().catch(() => null)) as
    { jwt?: string } | null;
  if (!response.ok || !body?.jwt) {
    throw new Error("Sign-in failed — try again.");
  }
  return body.jwt;
}

/** After any attempt step: complete → token; needs a code factor
 *  → prepare the emailed code and report where to continue. */
async function settle(
  reply: FapiReply, failureMessage = "Sign-in failed — try again.",
): Promise<ClerkSignInResult> {
  const attempt = reply.attempt;
  if (!attempt) throw new Error("Sign-in failed — try again.");
  if (attempt.status === "complete") {
    return { kind: "token", token: await sessionToken(reply) };
  }
  const stage = attempt.status === "needs_second_factor"
    ? {
        factor: "second" as const,
        factors: attempt.supported_second_factors,
        prepare: "prepare_second_factor",
      }
    : attempt.status === "needs_first_factor"
      ? {
          factor: "first" as const,
          factors: attempt.supported_first_factors,
          prepare: "prepare_first_factor",
        }
      : null;
  const emailCode = stage?.factors?.find((f) => f.strategy === "email_code");
  if (!stage || !emailCode?.email_address_id) {
    throw new Error(
      "More verification needed — use your password or an emailed code.");
  }
  const prepared = await fapi(
    `/sign_ins/${attempt.id}/${stage.prepare}`,
    { strategy: "email_code", email_address_id: emailCode.email_address_id },
    reply.clientToken,
    failureMessage,
  );
  return {
    kind: "code",
    signInId: attempt.id,
    clientToken: prepared.clientToken,
    factor: stage.factor,
  };
}

/** Email + password. May still land on an emailed code when Clerk
 *  wants extra proof for a new device. */
export async function clerkPasswordSignIn(
  identifier: string, password: string,
): Promise<ClerkSignInResult> {
  const failure = "That email and password don't match.";
  return settle(
    await fapi("/sign_ins", { identifier, password }, "", failure), failure);
}

/** "Send code": start a sign-in and email the code. The account
 *  must already exist — the admin creates every account. */
export async function clerkSendEmailCode(
  identifier: string,
): Promise<ClerkSignInResult> {
  const failure =
    "Couldn't send a code to that email — check it and try again.";
  const reply = await fapi("/sign_ins", { identifier }, "", failure);
  const result = await settle(reply, failure);
  if (result.kind !== "code") {
    throw new Error("Email codes aren't available for this account — use your password.");
  }
  return result;
}

/** Verify the emailed code on the attempt that sent it. */
export async function clerkVerifyEmailCode(
  signInId: string, clientToken: string,
  factor: "first" | "second", code: string,
): Promise<ClerkSignInResult> {
  const failure = "That code didn't work — check it and try again.";
  return settle(await fapi(
    `/sign_ins/${signInId}/attempt_${factor}_factor`,
    { strategy: "email_code", code },
    clientToken,
    failure,
  ), failure);
}
