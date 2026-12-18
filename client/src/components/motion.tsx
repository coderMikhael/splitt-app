// Shared motion primitives (the ten high-craft transitions),
// mapped onto Splitt's existing surfaces only. Transform/opacity
// based, one spring token family (theme.css), all inert under
// prefers-reduced-motion. Nothing here adds a feature or copy:
// each primitive wraps a control that already exists.
import {
  useEffect, useRef, useState,
  type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode,
} from "react";
import { Check, Star } from "lucide-react";

export const reducedMotion = () =>
  typeof window !== "undefined"
  && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/* 3 · Magnetic button — fine-pointer only: the button leans a few
 * px toward the cursor, its label/icon a little further, and both
 * spring back on leave. Transform only, no layout shift; touch and
 * disabled never move. */
function useMagnetic(disabled = false) {
  const ref = useRef<HTMLButtonElement>(null);
  const innerRef = useRef<HTMLSpanElement>(null);
  const [lean, setLean] = useState({ x: 0, y: 0 });
  const onPointerMove = (e: ReactPointerEvent) => {
    if (disabled || reducedMotion()) return;
    if (!window.matchMedia("(pointer: fine)").matches) return;
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const dx = (e.clientX - (r.left + r.width / 2)) / (r.width / 2);
    const dy = (e.clientY - (r.top + r.height / 2)) / (r.height / 2);
    setLean({
      x: Math.max(-1, Math.min(1, dx)) * 4,
      y: Math.max(-1, Math.min(1, dy)) * 3,
    });
  };
  const reset = () => setLean({ x: 0, y: 0 });
  const style: CSSProperties = {
    transform: `translate(${lean.x}px, ${lean.y}px)`,
    transition: lean.x === 0 && lean.y === 0
      ? "transform 0.45s var(--spring)"
      : "transform 0.18s ease-out",
  };
  const innerStyle: CSSProperties = {
    transform: `translate(${lean.x * 0.6}px, ${lean.y * 0.6}px)`,
    transition: style.transition,
  };
  return { ref, innerRef, style, innerStyle, onPointerMove, onPointerLeave: reset };
}

export function MagneticButton({
  children, onClick, disabled, className, ariaLabel,
}: {
  children: ReactNode; onClick: () => void; disabled?: boolean;
  className?: string; ariaLabel?: string;
}) {
  const m = useMagnetic(disabled);
  return (
    <button type="button" ref={m.ref} onClick={onClick} disabled={disabled}
      aria-label={ariaLabel} className={className} style={m.style}
      onPointerMove={m.onPointerMove} onPointerLeave={m.onPointerLeave}>
      <span ref={m.innerRef} style={m.innerStyle}
        className="inline-flex items-center justify-center gap-2">
        {children}
      </span>
    </button>
  );
}

/* 2 · Hold to confirm — destructive confirmations only. Press and
 * hold fills the button; releasing/leaving/blurring early drains
 * it back and cancels. Holding Enter/Space works the same way.
 * A plain click never confirms. */
export function HoldToConfirm({
  children, onConfirm, className, ariaLabel, disabled, holdMs = 900,
}: {
  children: ReactNode; onConfirm: () => void; className?: string;
  ariaLabel: string; disabled?: boolean; holdMs?: number;
}) {
  const [progress, setProgress] = useState(0);
  const raf = useRef(0);
  const startedAt = useRef(0);
  const holding = useRef(false);
  const done = useRef(false);

  const stop = (complete: boolean) => {
    cancelAnimationFrame(raf.current);
    holding.current = false;
    if (complete && !done.current) {
      done.current = true;
      setProgress(1);
      onConfirm();
    } else if (!done.current) {
      setProgress(0);
    }
  };
  const start = () => {
    if (disabled || holding.current || done.current) return;
    holding.current = true;
    startedAt.current = performance.now() - progress * holdMs;
    const tick = (now: number) => {
      if (!holding.current) return;
      const p = Math.min(1, (now - startedAt.current) / holdMs);
      setProgress(p);
      if (p >= 1) stop(true);
      else raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
  };
  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  return (
    <button type="button" disabled={disabled}
      aria-label={`Hold to confirm: ${ariaLabel}`}
      aria-keyshortcuts="Enter Space"
      data-hold-progress={Math.round(progress * 100)}
      className={`relative overflow-hidden select-none ${className ?? ""}`}
      style={{ touchAction: "none" }}
      onPointerDown={(e) => { e.preventDefault(); start(); }}
      onPointerUp={() => stop(false)}
      onPointerLeave={() => stop(false)}
      onPointerCancel={() => stop(false)}
      onBlur={() => stop(false)}
      onClick={(e) => e.preventDefault()}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if ((e.key === "Enter" || e.key === " ") && !e.repeat) {
          e.preventDefault();
          start();
        }
      }}
      onKeyUp={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          stop(false);
        }
      }}>
      <span aria-hidden
        className="absolute inset-0 origin-left bg-black/25"
        style={{
          transform: `scaleX(${progress})`,
          transition: holding.current ? "none" : "transform 0.35s var(--spring-soft)",
        }} />
      <span className="relative inline-flex items-center justify-center gap-1.5">
        {children}
      </span>
      <span role="status" aria-live="polite" className="sr-only">
        {progress > 0 && progress < 1 ? "Keep holding to confirm" : ""}
      </span>
    </button>
  );
}

/* 6 · Button to progress — an async action's button morphs into
 * its own progress bar (indeterminate sweep; real progress when
 * the caller has it), blocks double-submit, flashes a brief
 * success check, and restores on error. Magnetic on desktop. */
export function AsyncButton({
  children, onClick, busy, error = false, progress, disabled, className, ariaLabel,
}: {
  children: ReactNode; onClick: () => void; busy: boolean;
  error?: boolean; progress?: number; disabled?: boolean;
  className?: string; ariaLabel?: string;
}) {
  const m = useMagnetic(disabled || busy);
  const [success, setSuccess] = useState(false);
  const wasBusy = useRef(false);
  useEffect(() => {
    if (busy) {
      wasBusy.current = true;
      setSuccess(false);
    } else if (wasBusy.current) {
      wasBusy.current = false;
      if (!error && !reducedMotion()) {
        setSuccess(true);
        const t = window.setTimeout(() => setSuccess(false), 900);
        return () => window.clearTimeout(t);
      }
    }
  }, [busy, error]);

  return (
    <button type="button" ref={m.ref} onClick={onClick}
      disabled={disabled || busy}
      aria-label={ariaLabel ?? (typeof children === "string" ? children : undefined)}
      aria-busy={busy} data-async-state={busy ? "busy" : success ? "success" : "idle"}
      className={`relative overflow-hidden ${className ?? ""}`} style={m.style}
      onPointerMove={m.onPointerMove} onPointerLeave={m.onPointerLeave}>
      {busy && (
        <span aria-hidden className="absolute inset-x-0 bottom-0 h-[3px] bg-black/20">
          {progress !== undefined ? (
            <span className="block h-full bg-current transition-[width] duration-200"
              style={{ width: `${Math.round(progress * 100)}%` }} />
          ) : (
            <span className="animate-progress-sweep block h-full w-2/5 bg-current" />
          )}
        </span>
      )}
      <span ref={m.innerRef} style={m.innerStyle}
        className="relative inline-flex items-center justify-center gap-2">
        {success ? <Check size={16} strokeWidth={3} aria-hidden /> : children}
      </span>
    </button>
  );
}

/* 5 · Skeleton handoff — shimmering placeholder shapes that match
 * the content they stand in for; the real content reveals through
 * the same shapes (animate-skeleton-reveal on the container).
 * Shown only while genuinely loading — never a fake delay. */
export function SkeletonBlock({ className }: { className?: string }) {
  return (
    <span aria-hidden
      className={`animate-skeleton block rounded-2xl bg-[var(--surface-2)] ${className ?? ""}`} />
  );
}

/* 10 · Liquid fill star — the default-attachment star fills like
 * liquid rising with a small slosh, then settles. Keyed by the
 * filled state so the rise replays exactly when it becomes the
 * default; un-filling drains. */
export function LiquidStar({ filled, size = 16 }: { filled: boolean; size?: number }) {
  return (
    <span className="relative inline-grid place-items-center" aria-hidden
      style={{ width: size, height: size }}>
      <Star size={size} />
      <span key={filled ? "on" : "off"}
        className={`absolute inset-0 overflow-hidden ${filled ? "animate-liquid-rise" : "animate-liquid-drain"}`}>
        <Star size={size} fill="currentColor" className="absolute inset-0" />
      </span>
    </span>
  );
}

/* ============================================================
   #4 Tab-pill glide — one shared hook for EVERY tab/segmented
   control (bottom nav, All/Review, Expense/Income/Transfer,
   Admin tabs, row-icon toggle). One pill glides to the active
   tab at exactly the tab's size — never wider, so it never
   overlaps the neighbouring label.
   Measured in a layout effect so it never flashes at 0,0, and
   re-measured on resize so it never jumps on rotation.
   ============================================================ */
import { useLayoutEffect } from "react";

export interface GlidePill {
  left: number; top: number; width: number; height: number;
  dir: number; gliding: boolean; ready: boolean;
}

export function useGlidePill(activeKey: string, keysSignature: string) {
  const wrapRef = useRef<HTMLElement | null>(null);
  const btnRefs = useRef(new Map<string, HTMLElement>());
  const [pill, setPill] = useState<GlidePill | null>(null);
  const prevKey = useRef(activeKey);
  const glideTimer = useRef(0);

  useLayoutEffect(() => {
    const measure = () => {
      const btn = btnRefs.current.get(activeKey);
      if (!btn) return;
      const moved = prevKey.current !== activeKey;
      const keys = keysSignature.split("|");
      const dir = Math.sign(keys.indexOf(activeKey) - keys.indexOf(prevKey.current));
      prevKey.current = activeKey;
      setPill((old) => ({
        left: btn.offsetLeft, top: btn.offsetTop,
        width: btn.offsetWidth, height: btn.offsetHeight,
        dir: moved ? dir : (old?.dir ?? 0),
        gliding: moved && !reducedMotion(),
        ready: true,
      }));
      if (moved && !reducedMotion()) {
        window.clearTimeout(glideTimer.current);
        glideTimer.current = window.setTimeout(() => {
          setPill((old) => (old ? { ...old, gliding: false } : old));
        }, 680);
      }
    };
    measure();
    const wrap = wrapRef.current;
    const observer = typeof ResizeObserver !== "undefined" && wrap
      ? new ResizeObserver(measure) : null;
    if (wrap && observer) observer.observe(wrap);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [activeKey, keysSignature]);

  const register = (key: string) => (el: HTMLElement | null) => {
    if (el) btnRefs.current.set(key, el);
    else btnRefs.current.delete(key);
  };

  /** Inline style for the pill element: position + stretch. */
  const pillStyle = (extra?: CSSProperties): CSSProperties => pill ? {
    left: pill.left, top: pill.top, width: pill.width, height: pill.height,
    // No stretch: a scaled pill is wider than its tab and
    // overlaps the neighbouring label mid-glide.
    transitionProperty: "left, width, top, height, opacity, background-color",
    // Same duration/easing as the screen change it accompanies.
    transitionTimingFunction: "var(--ease-screen)",
    transitionDuration:
      "var(--dur-slow), var(--dur-slow), var(--dur-slow), var(--dur-slow), 0.25s, var(--dur-slow)",
    ...extra,
  } : { opacity: 0, ...extra };

  return { wrapRef, register, pill, pillStyle };
}

/* Numbers count/morph to their new value instead of swapping.
   Used for balances, totals and breakdown amounts. */
export function AnimatedMoney({
  cents, format, className,
}: {
  cents: number;
  format: (cents: number) => string;
  className?: string;
}) {
  const [shown, setShown] = useState(cents);
  const fromRef = useRef(cents);
  const raf = useRef(0);
  useEffect(() => {
    const from = fromRef.current;
    if (from === cents || reducedMotion()) {
      fromRef.current = cents;
      setShown(cents);
      return;
    }
    const start = performance.now();
    const duration = 560;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const value = Math.round(from + (cents - from) * eased);
      setShown(value);
      fromRef.current = value;
      if (t < 1) raf.current = requestAnimationFrame(tick);
      else fromRef.current = cents;
    };
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
  }, [cents]);
  return <span className={`money ${className ?? ""}`}>{format(shown)}</span>;
}

/* Expand/collapse with animated height — content stays mounted
   so closing reverses the same motion; inert while closed. */
export function Collapse({
  open, children, className,
}: {
  open: boolean; children: ReactNode; className?: string;
}) {
  return (
    <div className={`collapse-grid ${className ?? ""}`} data-open={open}
      aria-hidden={!open} inert={!open}>
      <div>{children}</div>
    </div>
  );
}

/* Stagger delay helper for entering rows/cards (capped). */
export const staggerStyle = (index: number): CSSProperties => ({
  "--stagger": `${Math.min(index, 9) * 50}ms`,
} as CSSProperties);

/* Screen transitions, one pattern app-wide: a screen/tab/mode
   change slides the new surface in from the side it lives on
   and grows it from that side's origin (theme.css screen-in).
   Forward (later in `order`) comes from the right, back from
   the left — the same language on the main tabs, Admin tabs,
   Login modes, form types and filter facets. */
export const screenVars = (dir: number): CSSProperties => ({
  "--screen-x": `${(dir < 0 ? -1 : 1) * 44}px`,
  "--screen-origin": dir < 0 ? "0% 10%" : "100% 10%",
} as CSSProperties);

export function useScreenVars<T extends string>(
  order: readonly T[], current: T,
): CSSProperties {
  const prev = useRef(current);
  const dir = Math.sign(order.indexOf(current) - order.indexOf(prev.current)) || 1;
  useEffect(() => { prev.current = current; }, [current]);
  return screenVars(dir);
}

/* #5 Skeleton handoff state: when `signature` changes (tab,
   filter, period…), show skeleton shapes briefly, then hand
   off to the real content which reveals with a stagger.
   First mount can opt in so the effect is seen on entry.
   Search typing is excluded by the caller — rows animate
   in/out there instead of skeletonising every keystroke. */
export function useSkeletonHandoff(signature: string, firstMount = false) {
  const [phase, setPhase] = useState<"skeleton" | "content">(
    firstMount && !reducedMotion() ? "skeleton" : "content",
  );
  const prev = useRef(signature);
  const timer = useRef(0);
  useEffect(() => {
    if (prev.current === signature) {
      if (phase === "skeleton") {
        timer.current = window.setTimeout(() => setPhase("content"), 460);
        return () => window.clearTimeout(timer.current);
      }
      return;
    }
    prev.current = signature;
    if (reducedMotion()) { setPhase("content"); return; }
    setPhase("skeleton");
    timer.current = window.setTimeout(() => setPhase("content"), 460);
    return () => window.clearTimeout(timer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);
  return phase;
}

/* Skeleton shapes matching a transaction row (icon + two lines
   + amount), so the handoff morphs into the real rows. */
export function SkeletonRows({ count = 4 }: { count?: number }) {
  return (
    <div className="space-y-3.5" role="status" aria-label="Loading transactions">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} aria-hidden
          className="flex items-center gap-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-5 py-5 shadow-sm sm:px-6"
          style={staggerStyle(i)}>
          <SkeletonBlock className="h-12 w-12 shrink-0 !rounded-2xl" />
          <span className="min-w-0 flex-1 space-y-2.5">
            <SkeletonBlock className="h-4 w-2/5 rounded-full" />
            <SkeletonBlock className="h-3.5 w-3/5 rounded-full" />
          </span>
          <SkeletonBlock className="h-5 w-16 shrink-0 rounded-full" />
        </div>
      ))}
    </div>
  );
}
