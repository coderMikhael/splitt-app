// Login — email + password, or "Email me a code" for an emailed
// code (entered in the 3–3 seam CodeEntry, like the admin
// backup code). Both verify on the server; no Google or other
// social sign-in. No sign-up anywhere — the admin creates every
// account. A first sign-in asks for that person's admin-given
// code once, then never again. Sessions are long-lived and
// renew on use, so signing in is rare; on an enrolled device
// the app instead opens locked and unlocks with Face ID /
// fingerprint (lib/biometric.ts), password/code as fallback.
import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { actionFields } from "@hatch/space-sdk/fields";
import type { Actions } from "../../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();
import { deviceLabel } from "../lib/auth";
import {
  biometricLabel, deviceSignInOffer, signInWithBiometric,
  startConditionalPasskey, unlockWithBiometric,
} from "../lib/biometric";
import { errorClass, useAutoVanish } from "../components/ui";
import { CodeEntry, type CodeState } from "../components/CodeEntry";
import { AsyncButton, reducedMotion, staggerStyle, useScreenVars } from "../components/motion";
import { SplittLogo, SplittScene, type MascotState } from "../components/Logo";
import { Eye, EyeOff, Fingerprint, ScanFace } from "lucide-react";

type Mode = "password" | "emailCode" | "link" | "unlock";

export function Login({
  onSignIn, lockedUser = null, onUnlock, onUsePassword,
}: {
  onSignIn: (userId: number, sessionId: string) => void;
  /** Signed in on an enrolled device: unlock with Face ID /
   *  fingerprint instead of signing in again. */
  lockedUser?: { id: number; name: string } | null;
  onUnlock?: () => void;
  onUsePassword?: () => void;
}) {
  const [mode, setMode] = useState<Mode>(lockedUser ? "unlock" : "password");
  // Step 1 email only, step 2 password (+ email-code option).
  const [step, setStep] = useState<"email" | "password">("email");
  const modeVars = useScreenVars(
    ["password", "emailCode", "link", "unlock"] as const, mode);
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [linkCode, setLinkCode] = useState("");
  const [linkState, setLinkState] = useState<CodeState>("idle");
  // Parked server-side sign-in (emailed code / first-time link):
  // the browser holds only this random handle.
  const [attemptId, setAttemptId] = useState("");
  // Emailed code digits, entered in the 3–3 seam CodeEntry.
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  // Which field the mascots are reacting to (SplittScene):
  // email = lean in and watch, password = paws over eyes,
  // password shown = peek. Codes are secrets too: cover.
  const [focused, setFocused] = useState<"email" | "password" | null>(null);
  // Visible height (visualViewport): iOS shrinks it for the
  // keyboard while 100dvh stays put, so a dvh-sized login got
  // scrolled up with the animals cut off. Size the phone/
  // tablet login to the visible area and shrink the scene
  // banner to fit instead of scrolling the form off-screen.
  const [visibleHeight, setVisibleHeight] = useState(
    () => window.visualViewport?.height ?? window.innerHeight);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => setVisibleHeight(vv.height);
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, []);
  const keyboardOpen = focused !== null
    || visibleHeight < window.innerHeight * 0.78;
  // The scene never compacts or crops for the keyboard: banner
  // keeps its full height and the whole card scales down
  // proportionally (anchored top) to fit the visible area.
  const bannerHeight = Math.max(220, Math.min(288, window.innerHeight - 470));
  const cardRef = useRef<HTMLDivElement>(null);
  const [cardNatural, setCardNatural] = useState(0);
  useEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const measure = () => setCardNatural(el.scrollHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [mode]);
  const cardScale = window.innerWidth < 1024 && cardNatural > 0
    ? Math.min(1, (visibleHeight - 16) / cardNatural)
    : 1;
  const [error, setError] = useState("");
  // Enrolled device, signed out: passkey sign-in offer (30-day
  // window from the last password/code sign-in).
  const [deviceOffer] = useState(() => deviceSignInOffer());
  useAutoVanish(error, () => setError(""));
  const [codeState, setCodeState] = useState<CodeState>("idle");
  const codeRef = useRef<HTMLInputElement>(null);
  const linkRef = useRef<HTMLInputElement>(null);
  // At six digits the halves pull together at the seam, then
  // verification runs on its own; editing before it starts
  // cancels the pending verification.
  const verifyTimer = useRef<number | null>(null);
  const busyRef = useRef(false);
  useEffect(() => { busyRef.current = busy; }, [busy]);
  const clearVerify = () => {
    if (verifyTimer.current !== null) {
      window.clearTimeout(verifyTimer.current);
      verifyTimer.current = null;
    }
  };
  useEffect(() => clearVerify, []);
  const scheduleVerify = (verify: () => void) => {
    clearVerify();
    verifyTimer.current = window.setTimeout(
      verify, reducedMotion() ? 60 : 500);
  };


  // A server sign-in result: code needed, link needed, or in.
  const applyResult = (result: {
    userId: number; sessionId: string;
    needsLink: boolean; needsCode: boolean; attemptId: string;
  }): boolean => {
    if (result.needsCode) {
      setAttemptId(result.attemptId);
      clearVerify();
      setCode("");
      setCodeState("idle");
      setMode("emailCode");
      return false;
    }
    if (result.needsLink) {
      setAttemptId(result.attemptId);
      setLinkCode("");
      setLinkState("idle");
      setMode("link");
      setError("");
      return false;
    }
    onSignIn(result.userId, result.sessionId);
    return true;
  };


  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error && e.message
        ? e.message : "Sign-in failed — try again.");
    } finally {
      setBusy(false);
    }
  };

  const submitPassword = () => void run(async () => {
    if (!identifier.trim() || !password) {
      throw new Error("Enter your email and password.");
    }
    applyResult(await api.signInPassword({
      identifier: identifier.trim(), password, device: deviceLabel(),
    }));
  });

  const submitSendCode = () => void run(async () => {
    if (!identifier.trim()) {
      throw new Error("Enter your email first");
    }
    const { attemptId: id } = await api.sendSignInCode({
      identifier: identifier.trim(),
    });
    setAttemptId(id);
    clearVerify();
    setCode("");
    setCodeState("idle");
    setMode("emailCode");
  });


  const submitLink = async (digits: string) => {
    if (busyRef.current) return;
    clearVerify();
    setBusy(true);
    setError("");
    setLinkState("verifying");
    try {
      const celebrate = async () => {
        setLinkState("success");
        await new Promise((resolve) => window.setTimeout(
          resolve, reducedMotion() ? 60 : 780));
      };
      const result = await api.completeSignIn({
        attemptId, linkCode: digits, device: deviceLabel(),
      });
      if (!result.needsLink) await celebrate();
      const done = applyResult(result);
      if (!done) throw new Error("That code doesn't match — ask the admin for yours.");
    } catch (e) {
      setError(e instanceof Error && e.message
        ? e.message : "Sign-in failed — try again.");
      // Wrong code auto-clears: the seam opens with the red
      // exclamation, then the boxes empty and focus returns
      // to the first box for a fresh entry.
      setLinkState("error");
      setBusy(false);
      window.setTimeout(() => {
        setLinkCode((current) => (current === digits ? "" : current));
        setLinkState("idle");
        const el = linkRef.current;
        if (el) {
          el.focus({ preventScroll: true });
          el.setSelectionRange(0, 0);
        }
      }, reducedMotion() ? 60 : 800);
    }
  };

  const onLinkChange = (digits: string) => {
    setLinkCode(digits);
    if (linkState === "error") setLinkState("idle");
    if (digits.length === 6) {
      scheduleVerify(() => void submitLink(digits));
    } else {
      clearVerify();
    }
  };

  const onCodeChange = (digits: string) => {
    setCode(digits);
    if (codeState === "error") setCodeState("idle");
    if (digits.length === 6) {
      scheduleVerify(() => void submitCode(digits));
    } else {
      clearVerify();
    }
  };

  const submitCode = async (digits: string) => {
    if (busyRef.current) return;
    clearVerify();
    setBusy(true);
    setError("");
    setCodeState("verifying");
    try {
      const result = await api.completeSignIn({
        attemptId, code: digits, device: deviceLabel(),
      });
      if (result.needsCode) {
        // Clerk wants a second emailed code.
        setCode("");
        setCodeState("idle");
        setBusy(false);
        return;
      }
      if (!result.needsLink) {
        setCodeState("success");
        await new Promise((resolve) => window.setTimeout(
          resolve, reducedMotion() ? 60 : 780));
      }
      applyResult(result);
      if (result.needsLink) setBusy(false);
    } catch (e) {
      setError(e instanceof Error && e.message
        ? e.message
        : "Sign-in failed — check the code and try again.");
      // Wrong code auto-clears: the seam opens with the red
      // exclamation, then the boxes empty and focus returns
      // to the first box for a fresh entry.
      setCodeState("error");
      setBusy(false);
      window.setTimeout(() => {
        setCode((current) => (current === digits ? "" : current));
        setCodeState("idle");
        const el = codeRef.current;
        if (el) {
          el.focus({ preventScroll: true });
          el.setSelectionRange(0, 0);
        }
      }, reducedMotion() ? 60 : 800);
    }
  };

  const submitUnlock = () => void run(async () => {
    if (!lockedUser) return;
    const ok = await unlockWithBiometric(lockedUser.id);
    if (!ok) {
      throw new Error(`${biometricLabel()} didn't match — try again.`);
    }
    onUnlock?.();
  });

  const submitDeviceSignIn = () => void run(async () => {
    const result = await signInWithBiometric();
    onSignIn(result.userId, result.sessionId);
  });

  // Banking-app behaviour: an enrolled device prompts Face ID /
  // fingerprint as soon as the locked screen opens. Some
  // browsers insist on a tap first — that failure stays silent
  // and the Unlock button below is the tap.
  const autoPrompted = useRef(false);
  useEffect(() => {
    if (mode !== "unlock" || !lockedUser || autoPrompted.current) return;
    autoPrompted.current = true;
    void unlockWithBiometric(lockedUser.id).then((ok) => {
      if (ok) onUnlock?.();
    });
  }, [mode, lockedUser, onUnlock]);

  useEffect(() => {
    if (mode !== "password" || step !== "email") return;
    return startConditionalPasskey(onSignIn);
  }, [mode, step, onSignIn]);

  // Industry-standard auth fields: a real, clearly visible text
  // box — 48px tall, 1.5px solid border on white, accent border
  // + ring on focus (.auth-input in theme.css), red border when
  // sign-in failed. No icons inside the box; label above it.
  const primaryClass =
    `flex ${keyboardOpen ? "h-11 lg:h-12" : "h-12"} w-full items-center justify-center rounded-xl bg-[var(--accent)] font-display text-base font-extrabold text-[var(--on-accent)] transition hover:brightness-[1.04] active:scale-[0.98] disabled:opacity-40`;
  const linkClass =
    "font-display text-sm font-extrabold text-[var(--accent)] transition active:scale-95 disabled:opacity-40";
  const authInputClass = (invalid: boolean) =>
    `auth-input ${keyboardOpen ? "h-11 lg:h-12" : "h-12"} w-full appearance-none rounded-xl border-[1.5px] bg-[var(--surface)] px-3.5 text-base text-[var(--text)] outline-none transition-colors placeholder:text-[var(--field-placeholder)] disabled:opacity-50 ${
      invalid
        ? "border-[var(--danger)] focus:border-[var(--danger)]"
        : "border-[var(--auth-border)] hover:border-[var(--auth-border-hover)] focus:border-[var(--accent)]"
    }`;
  const labelClass = keyboardOpen
    ? "mb-1 block text-[13px] font-semibold text-[var(--text)] lg:mb-1.5 lg:text-sm"
    : "mb-1.5 block text-sm font-semibold text-[var(--text)]";
  // Code label sits directly above the digit boxes, its left
  // edge aligned with the first box (same as Email/Password),
  // and the boxes span the full field width below it.
  const codeLabelClass = `${labelClass} text-left`;

  const heading = mode === "password" ? "Sign in"
    : mode === "emailCode" ? "Check your email"
    : mode === "unlock" ? (lockedUser?.name ?? "Welcome back")
    : "Enter admin code";

  const mascotState: MascotState =
    mode === "emailCode" || mode === "link" ? "cover"
    : showPassword && password ? "peek"
    : focused === "password" ? "cover"
    : "idle";

  return (
    // Phone/tablet: one centered card headed by the café scene.
    // Desktop: the scene full-bleed in the side panel beside the
    // form. Heading, fields, button, one link. Nothing else.
    <div style={window.innerWidth < 1024 ? { height: visibleHeight } : undefined}
      className={`relative isolate flex min-h-0 w-full flex-1 overflow-hidden [overflow-x:clip] px-4 ${keyboardOpen ? "py-2" : "py-4"} pb-safe-offset-4 sm:px-6 lg:h-auto lg:overflow-y-auto lg:px-10 lg:py-8 lg:pb-safe-offset-8`}>
      <span aria-hidden className="morph-blob -top-36 -left-36 -z-10 h-80 w-80 opacity-90 lg:hidden"
        style={{
          backgroundColor: mode === "password" ? "var(--blob-peach)"
            : mode === "emailCode" ? "var(--blob-butter)" : "var(--blob-mint)",
          borderRadius: "58% 42% 45% 55% / 48% 58% 42% 52%",
          transform: `rotate(${mode === "password" ? 0 : mode === "emailCode" ? 24 : -18}deg)`,
        }} />
      <span aria-hidden className="morph-blob -right-28 -bottom-32 -z-10 h-72 w-72 opacity-85 lg:hidden"
        style={{
          backgroundColor: mode === "password" ? "var(--blob-butter)"
            : mode === "emailCode" ? "var(--blob-butter)" : "var(--blob-peach)",
          borderRadius: "44% 56% 62% 38% / 55% 44% 56% 45%",
          transform: `rotate(${mode === "emailCode" ? -20 : 14}deg)`,
        }} />

      <div className="m-auto grid w-full max-w-[400px] sm:max-w-[460px] lg:max-w-6xl lg:grid-cols-[1.08fr_1fr] lg:gap-16 xl:gap-24">
        {/* Side panel (desktop only): the café scene full-bleed,
            edge to edge — no picture inside a frame, no copy.
            The wordmark sits in the arch's negative space like
            the café's sign. The pair reacts to the form beside
            them (watch / cover / peek, SplittScene). */}
        <aside aria-hidden style={staggerStyle(0)}
          className="animate-row-in relative hidden overflow-hidden rounded-[32px] bg-[#f6dfc9] shadow-[0_30px_60px_-24px_rgba(122,52,16,0.45)] lg:block lg:min-h-[min(840px,calc(100dvh_-_4rem))]">
          <span className={`absolute inset-0 block ${error ? "scene-shake" : ""}`}>
            <SplittScene state={mascotState} watching={focused === "email"}
              className="absolute inset-0 h-full w-full" />
            <span className="scene-word absolute inset-x-0 top-[8%] block text-center">
              <SplittLogo tone="scene" className="text-[68px] leading-none" />
            </span>
          </span>
          <span className="pointer-events-none absolute inset-0 rounded-[32px] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.35)]" />
        </aside>

        <div ref={cardRef}
          style={{ ...staggerStyle(1),
            transform: cardScale < 1 ? `scale(${cardScale})` : undefined,
            transformOrigin: "top center",
            transition: "transform 300ms ease-out" }}
          className={`animate-row-in w-full ${cardScale < 1 ? "self-start" : "self-center"} overflow-hidden rounded-[24px] border border-[var(--border)] bg-[var(--surface)] ${keyboardOpen ? "p-4 sm:p-5" : "p-5 sm:p-8"} shadow-[0_24px_60px_rgba(22,19,15,0.10)] lg:max-w-[440px] lg:justify-self-center lg:overflow-visible lg:border-0 lg:bg-transparent lg:p-0 lg:shadow-none`}>
          {/* Phone/tablet: the same scene as the card's header,
              bleeding to the card edges and fading into the
              form; wordmark in the arch, same as desktop. */}
          <div aria-hidden
            className={`relative ${keyboardOpen ? "-mx-4 -mt-4 sm:-mx-5 sm:-mt-5" : "-mx-5 -mt-5 sm:-mx-8 sm:-mt-8"} lg:hidden ${error ? "scene-shake" : ""}`}>
            <span className="block overflow-hidden transition-[height] duration-300 ease-out"
              style={{ height: bannerHeight }}>
              <SplittScene state={mascotState} watching={focused === "email"}
                className="h-full w-full" />
            </span>
            <span className={`scene-word absolute inset-x-0 top-4 block text-center opacity-100`}>
              <SplittLogo tone="scene"
                className={`text-4xl leading-none transition-[font-size] duration-300`} />
            </span>
            <span className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-[var(--surface)] to-transparent" />
          </div>
          <div key={mode} className="animate-screen-in" style={modeVars}>
            <h1 className={`font-display text-center ${keyboardOpen ? "mt-2 text-xl" : "mt-3 text-2xl"} leading-tight font-extrabold tracking-tight text-[var(--text)] lg:mt-0 lg:text-left lg:text-[28px]`}>
              {heading}
            </h1>
            {mode === "emailCode" && identifier.trim() && (
              <p className="mt-1.5 truncate text-center text-sm font-semibold text-[var(--dim)] lg:text-left">
                {identifier.trim()}
              </p>
            )}

            {mode === "unlock" && lockedUser && (
              <div className={`${keyboardOpen ? "mt-3 space-y-3" : "mt-5 space-y-4"} lg:mt-7 lg:space-y-4`}>
                {error && <p role="alert" className={errorClass}>{error}</p>}
                <AsyncButton busy={busy} onClick={submitUnlock}
                  className={primaryClass}>
                  <span className="flex items-center gap-2.5">
                    {biometricLabel() === "Face ID"
                      ? <ScanFace size={20} strokeWidth={2.4} aria-hidden />
                      : <Fingerprint size={20} strokeWidth={2.4} aria-hidden />}
                    Unlock with {biometricLabel()}
                  </span>
                </AsyncButton>
                <p className="pt-2 text-center lg:text-left">
                  <button type="button" disabled={busy}
                    onClick={() => { setError(""); setMode("password"); onUsePassword?.(); }}
                    className={linkClass}>
                    Use password instead
                  </button>
                </p>
              </div>
            )}

            {mode === "password" && (
              <div className={`${keyboardOpen ? "mt-3" : "mt-5"} lg:mt-7`}>
                {deviceOffer && !deviceOffer.expired && (
                  <div className={keyboardOpen ? "mb-3 lg:mb-5" : "mb-5"}>
                    <AsyncButton busy={busy} onClick={submitDeviceSignIn}
                      className={primaryClass}>
                      <span className="flex items-center gap-2.5">
                        {biometricLabel() === "Face ID"
                          ? <ScanFace size={20} strokeWidth={2.4} aria-hidden />
                          : <Fingerprint size={20} strokeWidth={2.4} aria-hidden />}
                        Sign in with {biometricLabel()}
                        {deviceOffer.name ? ` as ${deviceOffer.name}` : ""}
                      </span>
                    </AsyncButton>
                  </div>
                )}
                {deviceOffer?.expired && (
                  <p className="mb-4 text-center text-sm font-semibold text-[var(--dim)] lg:text-left">
                    {biometricLabel()} sign-in expired — use password or email code.
                  </p>
                )}
                <form className={keyboardOpen ? "space-y-3 lg:space-y-4" : "space-y-4"} noValidate
                  onSubmit={(e) => { e.preventDefault(); if (step === "email") { if (identifier.trim()) { setError(""); setStep("password"); } else setError("Enter your email first."); } else submitPassword(); }}>
                  {step === "email" && (
                  <div>
                    <label htmlFor="login-email" className={labelClass}>Email</label>
                    <input {...FIELDS.signInPassword.identifier} id="login-email"
                      name="email" className={authInputClass(!!error)} type="email"
                      placeholder="you@example.com"
                      autoComplete="username webauthn" autoCapitalize="none" autoCorrect="off"
                      inputMode="email" enterKeyHint="next" disabled={busy}
                      aria-invalid={!!error}
                      value={identifier}
                      onFocus={() => setFocused("email")}
                      onBlur={() => setFocused(null)}
                      onChange={(e) => setIdentifier(e.target.value)} />
                  </div>
                  )}
                  {step === "password" && (
                  <button type="button" onClick={() => setStep("email")}
                    className="flex w-full items-center justify-between rounded-xl bg-[var(--field-subtle)] px-3.5 py-2.5 text-sm font-semibold text-[var(--text)] transition active:scale-[0.99]">
                    <span className="truncate">{identifier.trim()}</span>
                    <span className="shrink-0 font-extrabold text-[var(--accent)]">Change</span>
                  </button>
                  )}
                  {step === "password" && (
                  <div>
                    <label htmlFor="login-password" className={labelClass}>Password</label>
                    <div className="relative">
                      <input {...FIELDS.signInPassword.password} id="login-password"
                        name="password" className={`${authInputClass(!!error)} pr-12`}
                        type={showPassword ? "text" : "password"}
                        placeholder="Enter your password"
                        autoComplete="current-password" enterKeyHint="go"
                        disabled={busy} aria-invalid={!!error}
                        value={password}
                        onFocus={() => setFocused("password")}
                        onBlur={() => setFocused(null)}
                        onChange={(e) => setPassword(e.target.value)} />
                      <button type="button" onClick={() => setShowPassword((v) => !v)}
                        aria-label={showPassword ? "Hide password" : "Show password"}
                        aria-pressed={showPassword}
                        className="absolute top-1/2 right-1.5 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-full text-[var(--field-placeholder)] transition hover:text-[var(--text)] active:scale-90">
                        {showPassword ? <EyeOff size={19} /> : <Eye size={19} />}
                      </button>
                    </div>
                  </div>
                  )}
                  {error && <p role="alert" className={errorClass}>{error}</p>}
                  <AsyncButton busy={busy}
                    onClick={() => step === "email"
                      ? (identifier.trim() ? (setError(""), setStep("password")) : setError("Enter your email first."))
                      : submitPassword()}
                    className={primaryClass}>
                    {step === "email" ? "Continue" : "Sign in"}
                  </AsyncButton>
                </form>
                {step === "password" && (
                <p className={`${keyboardOpen ? "mt-2.5" : "mt-4"} text-center lg:mt-6`}>
                  <button type="button" onClick={submitSendCode} disabled={busy}
                    className={linkClass}>
                    Email me a code
                  </button>
                </p>
                )}
              </div>
            )}
  
            {mode === "emailCode" && (
              <div className={`${keyboardOpen ? "mt-3 space-y-3" : "mt-5 space-y-4"} lg:mt-7 lg:space-y-4`}>
                <div>
                  <span className={codeLabelClass}>Email code</span>
                  <CodeEntry value={code} onChange={onCodeChange}
                    state={codeState} disabled={busy} ariaLabel="Email code"
                    onSubmit={() => void submitCode(code)} inputRef={codeRef} />
                </div>
                {error && <p role="alert" className={errorClass}>{error}</p>}
                <AsyncButton busy={busy && codeState === "verifying"}
                  error={codeState === "error"}
                  onClick={() => void submitCode(code)}
                  className={primaryClass}>
                  Sign in
                </AsyncButton>
                <div className="flex items-center justify-between pt-2">
                  <button type="button"
                    onClick={() => { clearVerify(); setMode("password"); setError(""); }}
                    className="font-display text-sm font-bold text-[var(--dim)] transition active:scale-95">
                    Back
                  </button>
                  <button type="button" onClick={submitSendCode} disabled={busy}
                    className={linkClass}>
                    Resend code
                  </button>
                </div>
              </div>
            )}
  
            {mode === "link" && (
              <div className={`${keyboardOpen ? "mt-3 space-y-3" : "mt-5 space-y-4"} lg:mt-7 lg:space-y-4`}>
                <div>
                  <span className={codeLabelClass}>Admin code</span>
                  <CodeEntry value={linkCode} onChange={onLinkChange}
                    state={linkState} disabled={busy} ariaLabel="Admin code"
                    onSubmit={() => void submitLink(linkCode)} inputRef={linkRef} />
                </div>
                {error && <p role="alert" className={errorClass}>{error}</p>}
                <AsyncButton busy={busy && linkState === "verifying"}
                  error={linkState === "error"}
                  onClick={() => void submitLink(linkCode)}
                  className={primaryClass}>
                  Sign in
                </AsyncButton>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

