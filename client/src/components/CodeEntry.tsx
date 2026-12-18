// CodeEntry — the 3–3 seam one-time-code entry (Login's emailed
// code and the admin backup code), exactly as shown in the
// reference reel: six digit boxes in two halves of three, joined
// at a dash in the middle (482-910), sitting right below the
// code label. One real input sits over the whole graphic, so
// typing, backspace, paste, autofill
// (autocomplete="one-time-code") and screen readers all work on
// the actual value; the boxes and seam are the visual layer
// underneath it.
//
// The effect: at six digits the two halves pull together at the
// seam; while checking they spring wind-up against the seam;
// a correct code folds the halves into a green check; a wrong
// code opens the seam with a red exclamation while the digits
// stay readable, then the caller auto-clears and the halves
// spring back together. Every phase is a reversible CSS
// transition driven by data-state, so interrupting mid-motion
// simply runs it backwards.
import {
  useRef, useState,
  type RefObject,
} from "react";

export type CodeState = "idle" | "verifying" | "success" | "error";

const LEFT = [0, 1, 2];
const RIGHT = [3, 4, 5];

export function CodeEntry({
  value, onChange, state, disabled, ariaLabel, onSubmit, inputRef,
}: {
  value: string;
  onChange: (digits: string) => void;
  state: CodeState;
  disabled: boolean;
  ariaLabel: string;
  onSubmit: () => void;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  const tapIndex = useRef<number | null>(null);
  const activeBox = Math.min(caret, 5);

  const handleChange = (raw: string, caretPos: number | null) => {
    const digitsBeforeCaret = raw
      .slice(0, caretPos ?? raw.length).replace(/\D/g, "").length;
    const digits = raw.replace(/\D/g, "").slice(0, 6);
    onChange(digits);
    const pos = Math.min(digitsBeforeCaret, digits.length);
    setCaret(pos);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el && document.activeElement === el) {
        el.setSelectionRange(pos, pos);
      }
    });
  };

  const renderBox = (i: number) => {
    const digit = value[i];
    const isActive = focused && state === "idle" && i === activeBox;
    return (
      <span
        key={i}
        className="otp-box relative flex h-14 flex-1 items-center justify-center rounded-[13px] border-[1.5px] font-mono text-[22px] font-bold"
        data-filled={digit !== undefined}
        data-active={isActive}
      >
        {digit !== undefined && (
          <span key={`${i}-${digit}`} className="otp-digit">{digit}</span>
        )}
        {isActive && (
          <span
            className="otp-caret"
            style={{
              left: caret === 6 ? "calc(100% - 9px)"
                : digit !== undefined ? "7px" : "50%",
            }}
          />
        )}
      </span>
    );
  };

  return (
    <span
      className="otp relative block h-14"
      data-state={state}
      data-focused={focused}
      data-full={value.length === 6}
    >
      {/* Two halves of three, joined at the seam dash. The row
          spans the full field width, so the first box's left
          edge lines up with the label above it and the last
          box's right edge with the button below. */}
      <span aria-hidden className="absolute inset-0 flex items-center gap-2">
        <span className="otp-half otp-half-left flex flex-1 gap-2">
          {LEFT.map(renderBox)}
        </span>
        <span className="otp-seam relative grid w-5 shrink-0 place-items-center">
          <span className="otp-dash block h-[3px] w-3.5 rounded-full" />
          <span className="otp-alert absolute grid h-6 w-6 place-items-center rounded-full font-display text-[15px] font-extrabold">
            !
          </span>
        </span>
        <span className="otp-half otp-half-right flex flex-1 gap-2">
          {RIGHT.map(renderBox)}
        </span>
      </span>

      {/* Success: the halves fold into this green check. */}
      <span aria-hidden className="otp-check absolute top-1/2 left-1/2 grid h-12 w-12 place-items-center rounded-full">
        <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none"
          stroke="#fff" strokeWidth="3.2"
          strokeLinecap="round" strokeLinejoin="round">
          <path className="otp-check-path" d="M4.5 12.5 l5 5 L19.5 6.5" />
        </svg>
      </span>

      {/* The real input, over everything. */}
      <input
        ref={inputRef}
        aria-label={ariaLabel}
        aria-invalid={state === "error"}
        aria-busy={state === "verifying"}
        className="absolute inset-0 z-20 h-full w-full bg-transparent text-center font-mono text-xl font-bold text-transparent caret-transparent outline-none selection:bg-transparent"
        autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]*"
        autoCapitalize="none" autoCorrect="off" spellCheck={false}
        disabled={disabled}
        value={value}
        onChange={(e) => handleChange(e.target.value, e.target.selectionStart)}
        onKeyDown={(e) => {
          if (e.key === "Enter") onSubmit();
        }}
        onPointerDown={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          tapIndex.current = Math.max(0, Math.min(6,
            Math.floor(((e.clientX - rect.left) / rect.width) * 6)));
        }}
        onClick={() => {
          const el = inputRef.current;
          if (!el || tapIndex.current === null) return;
          const pos = Math.min(tapIndex.current, value.length);
          el.setSelectionRange(pos, pos);
          setCaret(pos);
          tapIndex.current = null;
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
      />
      <span role="status" aria-live="polite" className="sr-only">
        {state === "verifying" ? "Verifying code"
          : state === "success" ? "Code accepted"
          : state === "error" ? "Code not accepted" : ""}
      </span>
    </span>
  );
}
