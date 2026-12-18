// Shared UI primitives — every screen composes these, nothing re-styles ad hoc.
// Spacing breathability pass (Dec 17): fields/buttons/chips/sheets run
// roomier than the preview metrics below (46px fields, 44px dark
// buttons, 24px sheet padding) at the user's request.
// Form properties are copied from the provided splitt_preview.html:
// .field label 13px/600 ink-2 with 5px gap; input/select 42px tall,
// 0 13px padding, 11px radius, #f8f8f6 fill, hairline rgba border,
// 16px text, focus = near-black border on white; seg-bar 3px pad /
// 2px gap on #f3f4f6 with 36px buttons (30px from 820px up, as in the
// preview); chip 36px/13px/500; form-card #fafaf8 14px radius 11px 12px
// padding; collapse-line #f3f3ef 12px radius 10px 12px padding;
// btn-xs 36px/12.5px on #f3f4f6, btn-soft 38px/13.5px bordered,
// btn-dark 40px/13.5px near-black; switch 34x20; modal head 14px 20px,
// body 16px 20px gap 14px, foot 12px 20px. Colours live in the
// --field-* tokens in theme.css (dark mode adapts them).
// Motion tokens also come from that file: ease-out cubic-bezier
// (0.23,1,0.32,1), drawer (0.32,0.72,0,1), press scale 0.96, tabular money.
import { createContext, memo, useCallback, useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
Apple, Baby, Banknote, Beer, Bike, BookOpen, Briefcase, Building2, Bus, Car,
ChevronLeft, ChevronRight,
Clapperboard, Coffee, Coins, CreditCard, Dog, Dumbbell, Flower2, Fuel, Gamepad2,
Gift, Globe, GraduationCap, Hammer, Heart, HeartPulse, Home, KeyRound, Landmark,
Laptop, MapPin, Music, Package, Phone, PiggyBank, Pill, Pizza, Plane, Receipt,
Scissors, ShieldCheck, Shirt, ShoppingBag, ShoppingCart, Smartphone, Sparkles,
Star, Store, Tag, Ticket, TreePine, TrendingUp, Truck, Tv, Umbrella, Utensils,
Wallet, Wifi, Wine, Wrench, X, Zap, type LucideIcon,
} from "lucide-react";
import type { User } from "../lib/types";
import { centsToInput, parseMoney } from "../lib/money";
import { AsyncButton, useGlidePill } from "./motion";

/** The one page frame every screen shares: same column width and
 *  side padding on Ledger / Add / Config / Admin and the App
 *  header, so title, identity pill and content edges line up on
 *  every page. Screens add only their own top/bottom spacing
 *  (pt-5 under the header; bottom clearance for the tab bar). */
export const PAGE_FRAME =
  "mx-auto w-full max-w-2xl px-5 sm:max-w-4xl sm:px-6 lg:max-w-6xl";

export const CATEGORY_ICONS: Record<string, LucideIcon> = {
  "shopping-cart": ShoppingCart, utensils: Utensils, home: Home, plane: Plane,
  "shopping-bag": ShoppingBag, zap: Zap, clapperboard: Clapperboard,
  "heart-pulse": HeartPulse, "trending-up": TrendingUp, car: Car, tag: Tag,
  coffee: Coffee, pizza: Pizza, beer: Beer, wine: Wine, fuel: Fuel, bus: Bus,
  bike: Bike, gift: Gift, shirt: Shirt, smartphone: Smartphone, laptop: Laptop,
  wifi: Wifi, tv: Tv, music: Music, "book-open": BookOpen,
  "graduation-cap": GraduationCap, dumbbell: Dumbbell, pill: Pill, baby: Baby,
  dog: Dog, "tree-pine": TreePine, ticket: Ticket, "gamepad-2": Gamepad2,
  landmark: Landmark, "piggy-bank": PiggyBank, receipt: Receipt, wrench: Wrench,
  hammer: Hammer, "key-round": KeyRound, "shield-check": ShieldCheck,
  sparkles: Sparkles, scissors: Scissors, "flower-2": Flower2, apple: Apple,
  umbrella: Umbrella, briefcase: Briefcase, wallet: Wallet,
  "credit-card": CreditCard, banknote: Banknote, coins: Coins, heart: Heart,
  star: Star, globe: Globe, "map-pin": MapPin, phone: Phone, package: Package,
  truck: Truck, store: Store, "building-2": Building2,
};

/** Search words per icon, for the searchable icon picker. */
const ICON_KEYWORDS: Record<string, string> = {
  "shopping-cart": "groceries grocery supermarket food shop",
  utensils: "food restaurant dining eat meal",
  home: "rent house housing apartment",
  plane: "travel flight trip vacation",
  "shopping-bag": "shopping clothes retail",
  zap: "electricity bills utilities power",
  clapperboard: "movies entertainment film cinema",
  "heart-pulse": "health medical doctor",
  "trending-up": "income salary growth",
  car: "car auto vehicle drive",
  coffee: "coffee cafe drink",
  pizza: "pizza food takeout",
  beer: "beer alcohol bar drinks",
  wine: "wine alcohol",
  fuel: "gas petrol fuel station",
  bus: "bus transit transport commute",
  bike: "bike cycle",
  gift: "gift present birthday",
  shirt: "clothes clothing fashion",
  smartphone: "phone mobile",
  laptop: "computer laptop tech",
  wifi: "internet wifi broadband",
  tv: "tv streaming subscriptions",
  music: "music concert spotify",
  "book-open": "books reading education",
  "graduation-cap": "education school college course",
  dumbbell: "gym fitness workout",
  pill: "pharmacy medicine",
  baby: "baby kids child",
  dog: "pet dog animal",
  "tree-pine": "outdoors nature park camping",
  ticket: "tickets events concert",
  "gamepad-2": "games gaming",
  landmark: "bank finance",
  "piggy-bank": "savings save",
  receipt: "bills receipt tax",
  wrench: "repair maintenance fix",
  hammer: "tools diy repair",
  "key-round": "rent keys deposit",
  "shield-check": "insurance protection",
  sparkles: "beauty salon self care",
  scissors: "haircut salon grooming",
  "flower-2": "flowers garden",
  apple: "fruit groceries health food",
  umbrella: "insurance rainy",
  briefcase: "work job business",
  wallet: "money wallet cash",
  "credit-card": "card credit payment",
  banknote: "cash money",
  coins: "money coins",
  heart: "donation charity love",
  star: "favourite special",
  globe: "travel world international",
  "map-pin": "places location travel",
  phone: "phone bill mobile",
  package: "delivery package shipping amazon",
  truck: "moving delivery transport",
  store: "store shop retail",
  "building-2": "office rent building",
  tag: "other miscellaneous",
};

export function searchIcons(query: string): string[] {
  const q = query.trim().toLowerCase();
  const keys = Object.keys(CATEGORY_ICONS);
  if (!q) return keys;
  return keys.filter((k) => k.includes(q) || (ICON_KEYWORDS[k] ?? "").includes(q));
}

/** Suggest an icon from a category name (first keyword match wins). */
export function suggestIcon(name: string): string | null {
  const n = name.trim().toLowerCase();
  if (n.length < 3) return null;
  for (const [icon, words] of Object.entries(ICON_KEYWORDS)) {
    if (words.split(" ").some((w) => w.length >= 3 && (n.includes(w) || w.includes(n)))) {
      return icon;
    }
  }
  return null;
}

export const CategoryIcon = memo(function CategoryIcon({ icon, color, size = 40 }: { icon: string; color: string; size?: number }) {
  const Icon = CATEGORY_ICONS[icon] ?? Tag;
  return (
    <span
      className="grid shrink-0 place-items-center rounded-2xl transition-colors duration-300"
      style={{ width: size, height: size, backgroundColor: `${color}22`, color }}
      aria-hidden
    >
      <span key={icon} className="animate-icon-pop grid place-items-center">
        <Icon size={size * 0.5} strokeWidth={2.2} />
      </span>
    </span>
  );
});

/** "Khilan Patel" → KP; a short single name like "KP" stays KP. */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 1 && (parts[0]?.length ?? 0) <= 3) {
    return (parts[0] ?? "?").toUpperCase();
  }
  return parts.slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "").join("") || "?";
}

export const Avatar = memo(function Avatar({ user, size = 32 }: { user: User | undefined; size?: number }) {
  if (!user) {
    return (
      <span className="grid shrink-0 place-items-center rounded-full bg-[var(--surface-2)] text-[var(--dim)]"
        style={{ width: size, height: size, fontSize: size * 0.4 }} aria-hidden>?</span>
    );
  }
  if (user.avatarUrl) {
    return (
      <img src={user.avatarUrl} alt={user.name} title={user.name}
        loading="lazy" decoding="async" 
        className="aspect-square max-w-none shrink-0 rounded-full object-cover object-center [image-orientation:from-image]"
        style={{ width: size, height: size }} />
    );
  }
  return (
    <span
      className="grid shrink-0 place-items-center rounded-full font-display font-bold text-white"
      style={{ width: size, height: size, backgroundColor: user.color, fontSize: size * 0.38 }}
      title={user.name} aria-label={user.name}
    >
      {initials(user.name)}
    </span>
  );
});

export function AvatarStack({ users, size = 26, max = 5 }: { users: User[]; size?: number; max?: number }) {
  const shown = users.slice(0, max);
  const extra = users.length - shown.length;
  return (
    <span className="flex -space-x-1.5" aria-label={users.map((u) => u.name).join(", ")}>
      {shown.map((u, i) => (
        <span key={u.id} className="animate-pop-in rounded-full ring-2 ring-[var(--surface)]"
          style={{ animationDelay: `${i * 45}ms` }}>
          <Avatar user={u} size={size} />
        </span>
      ))}
      {extra > 0 && (
        <span className="grid place-items-center rounded-full bg-[var(--surface-2)] font-display font-bold text-[var(--dim)] ring-2 ring-[var(--surface)]"
          style={{ width: size, height: size, fontSize: size * 0.36 }}>
          +{extra}
        </span>
      )}
    </span>
  );
}

export function Segmented<T extends string>({
  options, value, onChange, label, tone = "field",
}: {
  options: Array<{ value: T; label: string; ariaLabel?: string; badge?: number }>;
  value: T; onChange: (v: T) => void; label: string;
  /** "field" = form segmented; "bar" = Ledger All/Review pill bar. */
  tone?: "field" | "bar";
}) {
  // #4 Tab pill glide: one pill physically glides/stretches
  // between tabs (shared hook — same motion as the bottom nav).
  const { wrapRef, register, pill, pillStyle } = useGlidePill(
    value, options.map((o) => o.value).join("|"));
  const bar = tone === "bar";
  return (
    <div ref={wrapRef as React.RefObject<HTMLDivElement>}
      className={bar
        ? "relative grid grid-cols-2 gap-1.5 rounded-full bg-[var(--surface)] p-1.5 shadow-sm"
        : "relative flex gap-1 rounded-full bg-[var(--field-subtle)] p-1"}
      role="tablist" aria-label={label}>
      {pill && (
        <span aria-hidden className={`absolute rounded-full ${
          bar ? "bg-[var(--text)]" : "bg-[var(--field-dark)] shadow-[0_2px_8px_rgba(15,23,42,0.16)]"
        }`}
          style={pillStyle({ top: bar ? 6 : 4, height: undefined, bottom: bar ? 6 : 4 })} />
      )}
      {options.map((o) => (
        <button
          key={o.value} type="button" role="tab" aria-selected={value === o.value}
          aria-label={o.ariaLabel}
          ref={register(o.value)}
          onClick={() => onChange(o.value)}
          className={`relative z-10 flex items-center justify-center gap-1.5 rounded-full whitespace-nowrap transition-colors duration-300 active:scale-[0.96] ${
            bar
              ? "h-10 min-w-0 px-2 text-[12px] font-bold"
              : "min-h-10 flex-1 px-4 text-[13px] font-semibold min-[820px]:h-[34px] min-[820px]:min-h-[34px]"
          } ${
            value === o.value
              ? bar ? "text-[var(--bg)]" : "text-[var(--on-field-dark)]"
              : bar ? "text-[var(--dim)]" : "text-[var(--field-label)]"
          }`}
        >
          <span className={`inline-block transition-transform duration-300 ${
            value === o.value ? "scale-105" : "scale-100"}`}>{o.label}</span>
          {o.badge !== undefined && o.badge > 0 && (
            <span key={o.badge} className="animate-pop-in grid h-4 min-w-4 place-items-center rounded-full bg-[var(--flag-border)] px-0.5 text-[10px] font-extrabold text-[#451a03]">
              {o.badge}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

export function Chip({
  active, onClick, children, tone = "default", equal = false,
}: {
  active?: boolean; onClick?: () => void; children: ReactNode;
  tone?: "default" | "flag"; equal?: boolean;
}) {
  const base = `inline-flex min-h-10 items-center justify-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium min-[820px]:h-[34px] min-[820px]:min-h-[34px] ${equal ? "min-w-0 flex-1 basis-0 px-1 text-xs leading-tight" : "whitespace-nowrap"}`;
  const style = tone === "flag"
    ? "bg-[var(--flag-bg)] text-[var(--flag-text)]"
    : active
      ? "border border-[var(--field-dark)] bg-[var(--field-dark)] text-[var(--on-field-chip)]"
      : "border border-[var(--field-border)] bg-[var(--surface)] text-[var(--field-label)] hover:border-[var(--field-border-strong)] hover:bg-[var(--field-hover)]";
  if (!onClick) return <span className={`${base} ${style}`}>{children}</span>;
  return (
    <button type="button" onClick={onClick} aria-pressed={active}
      className={`${base} ${style} transition duration-150 active:scale-[0.96]`}>
      {children}
    </button>
  );
}

/** Field wrappers are divs, never <label>s: the shell outlines
 *  label:has(>input:focus-visible) with a sharp orange rectangle
 *  around the whole label+field block, and that wrapper outline
 *  must not appear. Controls carry their own aria-label; tapping
 *  the label text focuses the control, as a label would. Attach
 *  to the label-text element; its parent is the field wrapper. */
export function focusFieldControl(e: { currentTarget: HTMLElement }) {
  const control = e.currentTarget.parentElement
    ?.querySelector<HTMLElement>("input, select, textarea");
  if (!control) return;
  // Focus without the browser's abrupt scroll jump; glide the
  // field into view smoothly instead.
  control.focus({ preventScroll: true });
  control.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <div className="block min-w-0">
      <span
        className="mb-2 block text-[13px] font-semibold text-[var(--field-label)]"
        onClick={focusFieldControl}
      >
        {label}
      </span>
      {children}
      {hint && <span className="mt-1.5 block text-xs text-[var(--field-placeholder)]">{hint}</span>}
    </div>
  );
}

/** Preview .field input/select, exactly: 42px, 0 13px, 11px radius,
 *  #f8f8f6 fill, hairline border, 16px; focus near-black border on white. */
export const inputBaseClass =
  "h-[46px] min-h-[46px] min-w-0 appearance-none rounded-[13px] border border-[var(--field-border)] bg-[var(--field-bg)] px-[15px] text-base text-[var(--field-ink)] outline-none transition-[border-color,background-color,transform] duration-300 focus:border-[var(--field-dark)] focus:bg-[var(--field-bg-focus)]";
export const inputClass = `w-full ${inputBaseClass}`;

/**
 * Money input that behaves on a phone keyboard. The text is local
 * while typing — "12." stays "12." instead of reformatting to
 * "12.00" under your fingers and throwing the cursor — and only
 * settles to two decimals on blur. Focusing selects the whole
 * amount, so typing replaces it instead of appending to it.
 */
export function MoneyInput({
  valueCents, onChange, ariaLabel, className,
}: {
  valueCents: number;
  onChange: (cents: number) => void;
  ariaLabel: string;
  className?: string;
}) {
  const [text, setText] = useState(() => centsToInput(valueCents));
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(centsToInput(valueCents));
  }, [valueCents]);
  return (
    <input
      aria-label={ariaLabel}
      className={className}
      inputMode="decimal"
      autoComplete="off"
      enterKeyHint="done"
      value={text}
      onFocus={(e) => { focused.current = true; e.target.select(); }}
      onBlur={() => { focused.current = false; setText(centsToInput(valueCents)); }}
      onChange={(e) => {
        const raw = e.target.value.replace(/[^0-9.]/g, "");
        const [whole = "", ...rest] = raw.split(".");
        const clean = rest.length > 0
          ? `${whole}.${rest.join("").slice(0, 2)}`
          : whole;
        setText(clean);
        onChange(parseMoney(clean));
      }}
    />
  );
}

/** Preview paste-lines textarea: 8px 10px padding, 10px radius, white
 *  fill, hairline border, no resize handle (call sites add resize-none). */
export const textareaClass =
  "w-full min-w-0 rounded-[12px] border border-[var(--field-border)] bg-[var(--field-bg-focus)] px-3.5 py-3 text-base text-[var(--field-ink)] outline-none transition-[border-color,background-color] duration-150 focus:border-[var(--field-dark)]";

/** Preview .btn-xs (36px pill, 30px from 820px) and .btn-soft (38px). */
export const btnXsClass =
  "inline-flex min-h-10 items-center justify-center gap-1.5 rounded-full bg-[var(--field-subtle)] px-3.5 text-[12.5px] font-semibold text-[var(--field-ink)] transition duration-150 hover:brightness-95 active:scale-[0.96] disabled:opacity-40 min-[820px]:min-h-[34px]";
export const btnSoftClass =
  "inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-full border border-[var(--field-border)] bg-[var(--surface)] px-4 text-[13.5px] font-semibold text-[var(--field-ink)] shadow-[0_1px_2px_rgba(13,15,20,0.04),0_4px_12px_rgba(13,15,20,0.03)] transition duration-150 hover:border-[var(--field-border-strong)] hover:bg-[var(--field-hover)] active:scale-[0.96] disabled:opacity-40";

/** Preview .btn-dark: 40px near-black pill, 13.5px/600. */
export const btnDarkClass =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-[var(--field-dark)] px-5 text-[13.5px] font-semibold tracking-[-0.008em] text-[var(--on-field-dark)] transition duration-150 hover:opacity-90 active:scale-[0.96] disabled:opacity-40";

/** Preview .field-error: 9px 12px, 10px radius, danger tint, 13px/600. */
export const errorClass =
  "animate-error-in rounded-[12px] bg-[var(--field-danger-bg)] px-4 py-3 text-[13px] font-semibold text-[var(--field-danger-ink)]";

/** Every notice/banner vanishes on its own after 15s, fading
 *  out, app-wide — every notice state passes through here. */
export function useAutoVanish(value: unknown, clear: () => void): void {
  useEffect(() => {
    if (!value) return;
    const timer = window.setTimeout(clear, 15_000);
    return () => window.clearTimeout(timer);
    // clear is a setState wrapper; re-arm only when the
    // banner text itself changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
}

/** Notice card: 15s life with vanish animation, success and
 *  warning alike (callers clear it via useAutoVanish). Only
 *  `stay` cards (statement import result) wait for Close. */
export function ResultCard({
  tone = "success", onClose, className = "", stay = false, children,
}: {
  tone?: "success" | "warning";
  onClose: () => void;
  className?: string;
  stay?: boolean;
  children: ReactNode;
}) {
  return (
    <div role={tone === "success" ? "status" : "alert"}
      className={`${stay ? "animate-toast-in" : "animate-error-in"} flex items-start gap-3 rounded-2xl px-4 py-3 text-sm font-semibold ${
        tone === "success"
          ? "bg-[var(--tile-mint)] text-[var(--nav-config-ink)]"
          : "bg-[var(--flag-bg)] text-[var(--flag-text)]"
      } ${className}`}>
      <div className="min-w-0 flex-1">{children}</div>
      <button type="button" aria-label="Close" onClick={onClose}
        className="grid h-7 w-7 shrink-0 place-items-center rounded-full font-bold transition active:scale-90">
        <X size={15} strokeWidth={2.8} />
      </button>
    </div>
  );
}

/** Preview .search-input as a wrap (icon + transparent input inside):
 *  40px pill, 0 14px, #f3f4f6 fill, transparent border; focus turns
 *  the border near-black on the hover fill. */
export const searchWrapClass =
  "search-wrap flex h-11 items-center gap-2.5 rounded-full border border-transparent bg-[var(--field-subtle)] px-4 focus-within:border-[var(--field-dark)] focus-within:bg-[var(--surface)]";
export const searchInputClass =
  "h-full w-full min-w-0 bg-transparent text-base text-[var(--field-ink)] outline-none";

/** iOS-style switch row used across forms instead of raw checkboxes. */
export function SwitchRow({
  label, hint, checked, onChange, disabled = false,
}: {
  label: string; hint?: string; checked: boolean;
  onChange: (v: boolean) => void; disabled?: boolean;
}) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="flex w-full items-center gap-4 rounded-[16px] border border-[var(--field-border)] bg-[var(--surface)] px-4 py-3.5 text-left">
      <span className="flex-1">
        <span className="block text-sm font-semibold text-[var(--field-ink)]">{label}</span>
        {hint && <span className="mt-0.5 block text-[13px] leading-snug text-[var(--dim)]">{hint}</span>}
      </span>
      {/* Preview .switch: 34x20, #f3f4f6 track, strong hairline,
          14px knob at 2px translating 14px, near-black when on. */}
      <span className={`relative h-5 w-[34px] shrink-0 rounded-full border transition-colors duration-150 ${
        checked ? "border-[var(--field-dark)] bg-[var(--field-dark)]" : "border-[var(--field-border-strong)] bg-[var(--field-subtle)]"
      } ${disabled ? "opacity-40" : ""}`}>
        {/* Squash toggle: knob stretches while travelling, settles
            back round with a spring (keyed so it replays per flip). */}
        <span key={checked ? "on" : "off"}
          className="animate-squash-knob absolute top-[2px] left-[2px] h-3.5 w-3.5 rounded-full bg-white shadow"
          style={{
            "--knob-x": checked ? "14px" : "0px",
            transform: `translateX(${checked ? 14 : 0}px)`,
          } as CSSProperties} />
      </span>
    </button>
  );
}

/**
 * Popup placement by screen size: phone slides up from the
 * bottom (header is drag-down-to-close), tablet slides in as a
 * right drawer, desktop grows from the centre. Variants only
 * change the panel's size (fit / wide / dropdown / fullscreen
 * detail+form), not where it appears or how it moves.
 *
 * Motion is transform/opacity only (no height animation, no
 * backdrop blur) so it stays at 60fps; dragging writes transform
 * directly to the node instead of re-rendering. The background is
 * locked in place while any sheet is open and never moves.
 */
let sheetLockCount = 0;
// Open sheets in mount order — Escape closes only the topmost
// (a picker sheet opened over a form sheet must not close both).
const sheetStack: symbol[] = [];
// The page does not scroll on window: the shell's generated root
// is a fixed overflow-auto scroller, so window.scrollY is always
// 0 and the old body-fixed lock restored the page to the top on
// close. Lock that scroller in place instead — freeze its
// overflow at the exact scroll position it had when the first
// sheet opened, and on close put it back exactly there (gliding
// smoothly only if something moved it while the sheet was open),
// with focus returned to whatever had it, without scrolling.
let lockedScroller: HTMLElement | null = null;
let lockedScrollTop = 0;
let lockedScrollLeft = 0;
let lockedWindowY = 0;
let lockedFocus: HTMLElement | null = null;

function lockBackgroundScroll(): () => void {
  if (sheetLockCount === 0) {
    lockedScroller = document.querySelector<HTMLElement>(
      "[data-generated-space-root]");
    lockedScrollTop = lockedScroller?.scrollTop ?? 0;
    lockedScrollLeft = lockedScroller?.scrollLeft ?? 0;
    lockedWindowY = window.scrollY;
    lockedFocus = document.activeElement instanceof HTMLElement
      && document.activeElement !== document.body
      ? document.activeElement : null;
    if (lockedScroller) lockedScroller.style.overflow = "hidden";
    document.documentElement.style.overscrollBehavior = "none";
  }
  sheetLockCount += 1;
  return () => {
    sheetLockCount -= 1;
    if (sheetLockCount !== 0) return;
    const scroller = lockedScroller;
    const focus = lockedFocus;
    lockedScroller = null;
    lockedFocus = null;
    document.documentElement.style.overscrollBehavior = "";
    const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ? "auto" as ScrollBehavior : "smooth" as ScrollBehavior;
    if (scroller) {
      scroller.style.overflow = "";
      if (Math.abs(scroller.scrollTop - lockedScrollTop) > 1
        || Math.abs(scroller.scrollLeft - lockedScrollLeft) > 1) {
        scroller.scrollTo({
          top: lockedScrollTop, left: lockedScrollLeft, behavior,
        });
      }
    }
    if (Math.abs(window.scrollY - lockedWindowY) > 1) {
      window.scrollTo({ top: lockedWindowY, behavior });
    }
    if (focus?.isConnected) focus.focus({ preventScroll: true });
  };
}

export type SheetVariant = "sheet" | "fullscreen" | "dropdown";

/** Animated close for anything rendered inside a Sheet (form
 *  footers especially): exit motion first, then unmount. */
export const SheetCloseContext = createContext<(() => void) | null>(null);

/** The sheet panel's footer slot: FormFooter portals into it, so
 *  the Cancel/Save bar sits in the panel's flex column UNDER the
 *  scrolling content — flush with the panel's bottom edge, opaque,
 *  safe-area padding inside the bar. It can never overlay or cut
 *  a field the way the old sticky-in-scroll footer did. */
const SheetFooterContext = createContext<HTMLElement | null>(null);

export function Sheet({
  title, onClose, children, wide = false, xl = false, pinned, variant = "sheet", fit = false,
  flush = false, dragCloseAtTopOnly = false,
}: {
  title: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean;
  /** Extra-wide desktop panel (880px) for two-column content
   *  like Upload statement: form beside its lines/result. */
  xl?: boolean;
  /** Drag-down-to-close from the handle/header only while the
   *  content is scrolled to the very top (transaction detail:
   *  mid-scroll, a header drag must not fight the content). */
  dragCloseAtTopOnly?: boolean;
  /** Fixed under the header, outside the scrolling content. */
  pinned?: ReactNode;
  variant?: SheetVariant;
  /** Height fits content (compact forms) instead of the fixed sheet height. */
  fit?: boolean;
  /** No content padding/scroll — children own their scroll regions
   *  and sticky footer (Amazon-style filters). */
  flush?: boolean;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [footerSlot, setFooterSlot] = useState<HTMLDivElement | null>(null);
  const footerRef = useCallback((el: HTMLDivElement | null) => {
    setFooterSlot(el);
  }, []);
  const dragStart = useRef<number | null>(null);
  const dragY = useRef(0);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // Exit motion mirrors the entrance: closing animates the
  // panel + backdrop out, then the parent unmounts it.
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const requestClose = () => {
    if (closingRef.current) return;
    closingRef.current = true;
    setClosing(true);
    // Matches the 0.42s sheet/drawer exit in theme.css.
    window.setTimeout(() => closeRef.current(), 430);
  };
  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;

  useEffect(() => {
    const unlock = lockBackgroundScroll();
    const token = Symbol("sheet");
    sheetStack.push(token);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && sheetStack[sheetStack.length - 1] === token) {
        requestCloseRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      unlock();
      const at = sheetStack.indexOf(token);
      if (at >= 0) sheetStack.splice(at, 1);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  const endDrag = () => {
    const panel = panelRef.current;
    if (dragStart.current === null || !panel) return;
    const shouldClose = dragY.current > 110;
    dragStart.current = null;
    dragY.current = 0;
    panel.style.transition = "transform 0.5s var(--ease-screen)";
    panel.style.transform = shouldClose ? "translateY(100%)" : "";
    if (shouldClose) {
      closingRef.current = true;
      setClosing(true);
      window.setTimeout(() => closeRef.current(), 460);
    }
  };

  // Placement by size: phone bottom sheet, tablet right drawer,
  // desktop centred popup with a margin around it. Variants size
  // the panel only.
  const frameClass = variant === "fullscreen"
    ? "items-end justify-center sm:items-stretch sm:justify-end lg:items-center lg:justify-center lg:p-5"
    : "items-end justify-center sm:items-stretch sm:justify-end lg:items-center lg:justify-center lg:p-6";

  const panelClass = variant === "fullscreen"
    // Detail/form: near-full height on phone, full-height drawer
    // on tablet, centred near-full panel on desktop.
    ? "h-[94dvh] max-h-[94dvh] w-full max-w-none rounded-t-[26px] sm:h-full sm:max-h-none sm:w-[560px] sm:rounded-t-none sm:rounded-l-[26px] lg:h-[92dvh] lg:max-h-[92dvh] lg:w-full lg:max-w-3xl lg:rounded-[26px]"
    : variant === "dropdown"
      // Filters: tall bottom sheet / drawer / centred panel.
      ? "h-[92dvh] max-h-[92dvh] w-full rounded-t-[24px] sm:h-full sm:max-h-none sm:w-[520px] sm:rounded-t-none sm:rounded-l-[24px] lg:h-[92dvh] lg:max-h-[92dvh] lg:w-[640px] lg:rounded-[24px]"
      : `${fit ? "max-h-[88dvh]" : "h-[86dvh]"} w-full rounded-t-[24px] sm:h-full sm:max-h-none ${xl ? "sm:w-[560px]" : wide ? "sm:w-[520px]" : "sm:w-[420px]"} sm:rounded-t-none sm:rounded-l-[24px] lg:h-auto lg:max-h-[92dvh] ${xl ? "lg:w-[880px]" : wide ? "lg:w-[640px]" : "lg:w-[520px]"} lg:rounded-[24px]`;

  // Entrance mirrors exit at every size (theme.css
  // .animate-sheet-in/out): up from the bottom on phone, in
  // from the right on tablet, grow from the centre on desktop.
  const animClass = closing ? "animate-sheet-out" : "animate-sheet-in";

  // Portal to body: a sheet opened inside another sheet (category
  // icon/color picker) must not inherit the parent panel's transform
  // as its containing block, or fixed positioning lands offset.
  return createPortal(
    <div
      className={`fixed inset-0 z-40 flex ${frameClass}`}
      role="dialog" aria-modal="true"
      aria-label={typeof title === "string" ? title : "Dialog"}
    >
      {/* Backdrop fades on its own layer. Fading the wrapper made
          the whole panel translucent while opening — the page
          behind ghosted through the sheet. */}
      <div aria-hidden onClick={requestClose}
        onTouchMove={(e) => e.preventDefault()}
        className={`${closing ? "animate-fade-out" : "animate-fade"} absolute inset-0 bg-black/45`} />
      <div
        ref={panelRef}
        className={`${animClass} sheet-panel relative z-10 flex w-full flex-col overscroll-contain bg-[var(--surface)] shadow-2xl ${panelClass}`}
      >
        {/* Grab handle + header are the drag surface (phone). */}
        <div
          className="shrink-0 cursor-grab touch-none select-none active:cursor-grabbing"
          onPointerDown={(e) => {
            if (window.innerWidth >= 640) return;
            if ((e.target as HTMLElement).closest("button")) return;
            if (dragCloseAtTopOnly && (scrollRef.current?.scrollTop ?? 0) > 2) return;
            dragStart.current = e.clientY;
            dragY.current = 0;
            const panel = panelRef.current;
            if (panel) panel.style.transition = "none";
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (dragStart.current === null) return;
            dragY.current = Math.max(0, e.clientY - dragStart.current);
            const panel = panelRef.current;
            if (panel) {
              panel.style.transform = `translateY(${dragY.current}px)`;
            }
          }}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        >
          <div className="flex justify-center pt-3 pb-1 sm:hidden" aria-hidden>
            <span className="h-1 w-9 rounded-full bg-[var(--field-border-strong)]" />
          </div>
          <div className="flex items-center justify-between gap-3 px-6 pt-2.5 pb-3 sm:pt-4">
            <h2 className="min-w-0 truncate text-[16.5px] leading-[1.25] font-semibold tracking-[-0.01em] text-[var(--field-ink)]">{title}</h2>
            <button type="button" onClick={requestClose} aria-label="Close"
              className="grid h-[34px] w-[34px] shrink-0 place-items-center rounded-full bg-[var(--field-subtle)] text-[var(--field-ink)] transition duration-150 active:scale-[0.96]">
              <X size={16} />
            </button>
          </div>
        </div>
        {pinned && (
          <div className="shrink-0 px-6 pb-4">{pinned}</div>
        )}
        <SheetCloseContext.Provider value={requestClose}>
        <SheetFooterContext.Provider value={footerSlot}>
        {flush ? (
          <div ref={scrollRef} data-sheet-scroll
            className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {children}
          </div>
        ) : (
          <div ref={scrollRef} data-sheet-scroll
            className="sheet-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pt-2 [overflow-anchor:none]">
            {children}
          </div>
        )}
        </SheetFooterContext.Provider>
        </SheetCloseContext.Provider>
        {/* Footer slot: FormFooter portals here, under the scroll
            area and flush with the panel's bottom edge. Empty (and
            hidden) for sheets without a form footer; the scroll
            area then carries the safe-area bottom padding instead
            (theme.css .sheet-scroll). */}
        <div ref={footerRef} data-sheet-footer
          className={`sheet-footer shrink-0 overflow-hidden empty:hidden ${
            variant === "fullscreen" ? "lg:rounded-b-[26px]" : "lg:rounded-b-[24px]"
          }`} />
      </div>
    </div>,
    document.body,
  );
}

// `className` replaces the default section spacing — the first
// section under a page title sits closer to it than later ones.
export function SectionTitle({ children, action, className = "mt-9 mb-4" }: {
  children: ReactNode; action?: ReactNode; className?: string;
}) {
  return (
    <div className={`${className} flex items-center justify-between`}>
      <h2 className="font-display text-lg font-bold text-[var(--text)]">{children}</h2>
      {action}
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="animate-pop relative overflow-hidden rounded-[var(--radius)] border-2 border-dashed border-[var(--border)] px-6 py-12 text-center">
      <span aria-hidden className="morph-blob -top-10 -left-10 h-32 w-32 opacity-85"
        style={{ backgroundColor: "var(--blob-peach)", borderRadius: "58% 42% 55% 45% / 48% 56% 44% 52%" }} />
      <span aria-hidden className="morph-blob -right-10 -bottom-12 h-32 w-32 opacity-85"
        style={{ backgroundColor: "var(--blob-lavender)", borderRadius: "44% 56% 48% 52% / 58% 44% 56% 42%" }} />
      <p className="font-display relative text-base font-bold text-[var(--text)]">{title}</p>
      {children && <div className="relative mt-3 text-sm text-[var(--dim)]">{children}</div>}
    </div>
  );
}

/**
 * Preview .modal-foot: border-top bar, optional left action (Delete /
 * Clear), Cancel (btn-soft) + submit (btn-dark) on the right.
 * Rendered into the sheet's footer slot (see SheetFooterContext),
 * outside the scrolling content: always visible, flush with the
 * panel's bottom edge, opaque, safe-area padding inside the bar —
 * fields scroll clear above it and are never cut or peek under it.
 * The scroll area's bottom padding (theme.css .sheet-scroll) is
 * the clearance between the last field and this bar.
 */
export function FormFooter({
  onCancel, submitLabel, onSubmit, disabled, left, busy = false, error = false,
}: {
  onCancel?: () => void;
  submitLabel: string;
  onSubmit: () => void;
  disabled?: boolean;
  left?: ReactNode;
  /** Async submit: button morphs into its progress bar. */
  busy?: boolean;
  error?: boolean;
}) {
  const sheetClose = useContext(SheetCloseContext);
  const footerSlot = useContext(SheetFooterContext);
  const footer = (
    <div className="flex items-center justify-between gap-3 border-t border-[var(--field-border)] bg-[var(--surface)] px-6 pt-4 pb-safe-offset-4 shadow-[0_-10px_24px_rgba(22,19,15,0.08)]">
      {left ?? <span />}
      <span className="flex items-center gap-2.5">
        {onCancel && (
          <button type="button" onClick={sheetClose ?? onCancel} className={btnSoftClass}>
            Cancel
          </button>
        )}
        <AsyncButton onClick={onSubmit} busy={busy} error={error}
          disabled={disabled} className={btnDarkClass}>
          {submitLabel}
        </AsyncButton>
      </span>
    </div>
  );
  return footerSlot ? createPortal(footer, footerSlot) : footer;
}

/**
 * Table pagination footer from the liked logs UI:
 * "1–10 of 12   [10 / page ▾]            ‹  ①  2  ›"
 * Page buttons collapse with an ellipsis past seven pages.
 */
export function Pagination({
  total, page, perPage, onPage, onPerPage, perPageOptions = [5, 10, 25, 50],
}: {
  total: number; page: number; perPage: number;
  onPage: (page: number) => void;
  onPerPage: (perPage: number) => void;
  perPageOptions?: number[];
}) {
  const pageCount = Math.max(1, Math.ceil(total / perPage));
  const current = Math.min(page, pageCount);
  const from = total === 0 ? 0 : (current - 1) * perPage + 1;
  const to = Math.min(total, current * perPage);
  const pages: Array<number | "…"> = pageCount <= 7
    ? Array.from({ length: pageCount }, (_, i) => i + 1)
    : [
        1,
        ...(current > 3 ? ["…"] as const : []),
        ...[current - 1, current, current + 1].filter((p) => p > 1 && p < pageCount),
        ...(current < pageCount - 2 ? ["…"] as const : []),
        pageCount,
      ];
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 px-5 py-4">
      <span className="text-sm text-[var(--dim)]">
        {from}–{to} of {total}
      </span>
      <select aria-label="Rows per page" value={perPage}
        onChange={(e) => { onPerPage(Number(e.target.value)); onPage(1); }}
        className="h-9 min-h-9 rounded-full border border-transparent bg-[var(--field-subtle)] pr-8 pl-3.5 text-sm font-semibold text-[var(--field-ink)] outline-none">
        {perPageOptions.map((n) => (
          <option key={n} value={n}>{n} / page</option>
        ))}
      </select>
      <span className="ml-auto flex items-center gap-1">
        <button type="button" aria-label="Previous page" disabled={current <= 1}
          onClick={() => onPage(current - 1)}
          className="grid h-9 w-9 place-items-center rounded-full text-[var(--dim)] transition active:scale-95 disabled:opacity-30">
          <ChevronLeft size={16} />
        </button>
        {pages.map((p, i) => p === "…" ? (
          <span key={`gap-${i}`} className="px-1 text-sm text-[var(--dim)]">…</span>
        ) : (
          <button key={p} type="button" aria-label={`Page ${p}`}
            aria-current={p === current ? "page" : undefined}
            onClick={() => onPage(p)}
            className={`grid h-9 min-w-9 place-items-center rounded-full px-2 text-sm font-bold transition active:scale-95 ${
              p === current
                ? "bg-[var(--field-dark)] text-[var(--on-field-dark)]"
                : "text-[var(--field-label)] hover:bg-[var(--field-hover)]"
            }`}>
            <span key={p === current ? `on-${p}` : `off-${p}`}
              className={p === current ? "animate-pop-in inline-block" : "inline-block"}>{p}</span>
          </button>
        ))}
        <button type="button" aria-label="Next page" disabled={current >= pageCount}
          onClick={() => onPage(current + 1)}
          className="grid h-9 w-9 place-items-center rounded-full text-[var(--dim)] transition active:scale-95 disabled:opacity-30">
          <ChevronRight size={16} />
        </button>
      </span>
    </div>
  );
}
