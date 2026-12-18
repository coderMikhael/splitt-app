// Payment card face + rail card (split out of Config, same UI).
// Style swatches, card finish, and the rail card with its actions.
import type { CSSProperties } from "react";
import {
  Banknote, Flame, Gem, Home, Landmark, Pencil, Plane,
  ShoppingCart, Wallet, Zap, type LucideIcon,
} from "lucide-react";
import type { PaymentMethod, State, User } from "../../lib/types";
import { userById } from "../../lib/money";
import { initials } from "../../components/ui";
import { HoldToConfirm } from "../../components/motion";

export function PencilIcon() {
  return <Pencil size={11} strokeWidth={2.8} aria-hidden />;
}

/**
 * Card colour and watermark icon are separate pickers (user,
 * Dec 17): plain rich colours only in one, icons only in the
 * other. Picking a colour never changes the icon and vice versa.
 */
export const STYLE_ICONS: Record<string, LucideIcon> = {
  plane: Plane, gem: Gem, landmark: Landmark, banknote: Banknote,
  flame: Flame, zap: Zap, cart: ShoppingCart, home: Home, wallet: Wallet,
};
export const CARD_COLORS: Array<{ color: string; label: string }> = [
  { color: "#1B2436", label: "Midnight" },
  { color: "#8A5A12", label: "Gold" },
  { color: "#065F46", label: "Emerald" },
  { color: "#3730A3", label: "Indigo" },
  { color: "#0C4A6E", label: "Ocean" },
  { color: "#881337", label: "Ruby" },
  { color: "#6D28D9", label: "Violet" },
  { color: "#374151", label: "Graphite" },
];
export const CARD_ICON_OPTIONS: Array<{ icon: string; label: string }> = [
  { icon: "", label: "None" },
  { icon: "plane", label: "Plane" },
  { icon: "gem", label: "Gem" },
  { icon: "landmark", label: "Bank" },
  { icon: "banknote", label: "Cash" },
  { icon: "flame", label: "Flame" },
  { icon: "zap", label: "Bolt" },
  { icon: "cart", label: "Cart" },
  { icon: "home", label: "Home" },
];

/** Mix a hex colour toward white (amount > 0) or black (< 0). */
function shade(hex: string, amount: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m?.[1]) return hex;
  const n = parseInt(m[1], 16);
  const mix = (channel: number) => Math.round(
    amount >= 0
      ? channel + (255 - channel) * amount
      : channel * (1 + amount),
  );
  const r = mix((n >> 16) & 255), g = mix((n >> 8) & 255), b = mix(n & 255);
  return `rgb(${r}, ${g}, ${b})`;
}

/**
 * The rich card finish from the liked desktop cards: a diagonal
 * light band sweeping the face, glow top-left, deep shade at the
 * bottom edge — colours read metallic instead of flat.
 */
export function cardBackground(color: string): CSSProperties {
  return {
    backgroundColor: color,
    backgroundImage: [
      "radial-gradient(120% 90% at 12% 0%, rgba(255,255,255,0.28) 0%, transparent 46%)",
      `linear-gradient(118deg, ${shade(color, 0.22)} 0%, ${color} 34%, ${shade(color, -0.34)} 68%, ${shade(color, 0.08)} 100%)`,
      "linear-gradient(180deg, transparent 55%, rgba(0,0,0,0.32) 100%)",
    ].join(", "),
  };
}


export function CardFace({
  label, last4, color, styleIcon, owner, idLabel, subLine,
  footerRight, dimmed = false, actionStrip = false,
}: {
  label: string; last4: string; color: string;
  styleIcon: string;
  owner: User | undefined;
  idLabel?: string; subLine?: string; footerRight?: React.ReactNode;
  dimmed?: boolean;
  /** Rail card: the Edit/Replace/Archive strip sits bottom-right,
   *  so the card number lifts clear above it — never hidden. */
  actionStrip?: boolean;
}) {
  const Watermark = STYLE_ICONS[styleIcon];
  const digits = (last4 + "••••").slice(0, 4);
  return (
    <span
      className={`relative flex aspect-[1.6/1] w-full flex-col overflow-hidden rounded-[18px] px-5 py-[18px] text-left text-white ${dimmed ? "opacity-60 saturate-50" : ""}`}
      style={cardBackground(color)}>
      {Watermark && (
        <Watermark aria-hidden size={76} strokeWidth={1.4}
          className="pointer-events-none absolute right-4 bottom-9 opacity-[0.16]" />
      )}
      <span className="relative flex items-start justify-between gap-3">
        <span className="min-w-0">
          <span className="font-display block truncate text-[17px] leading-tight font-bold">
            {label}
          </span>
          {idLabel && (
            <span className="mt-0.5 block font-mono text-[11px] font-semibold tracking-wide opacity-75">
              {idLabel}
            </span>
          )}
        </span>
        {/* Gold chip on the right, as specified. */}
        <span aria-hidden
          className="relative block h-8 w-11 shrink-0 overflow-hidden rounded-[7px] bg-gradient-to-br from-[#fff3c4] via-[#e8c877] to-[#b8862f] shadow-[inset_0_1px_2px_rgba(255,255,255,0.7),0_1px_3px_rgba(0,0,0,0.35)]">
          <span className="absolute inset-x-0 top-1/2 h-px bg-black/25" />
          <span className="absolute inset-y-0 left-1/2 w-px bg-black/25" />
          <span className="absolute top-[6px] right-[8px] bottom-[6px] left-[8px] rounded-[3px] border border-black/25" />
        </span>
      </span>
      <span className="relative mt-auto block">
        <span className={`money block text-[15px] font-semibold tracking-[0.16em] ${
          actionStrip ? "mb-10" : "mb-3"}`}>
          {`•••• •••• •••• ${digits}`}
        </span>
        {subLine && (
          <span className="mt-1 block text-[12.5px] font-medium opacity-80">{subLine}</span>
        )}
        <span className="mt-2.5 flex items-end justify-between gap-3">
          <span className="font-display text-[13px] font-bold tracking-wide">
            {owner ? initials(owner.name) : "Shared"}
          </span>
          {footerRight}
        </span>
      </span>
    </span>
  );
}

/** PM-001 style id for a card face / log target. */
export function cardIdLabel(method: PaymentMethod): string {
  return `PM-${String(method.id).padStart(3, "0")}`;
}

/** "Replaced — 1234" when this card replaced an older one. */
export function cardSubLine(state: State, method: PaymentMethod): string | undefined {
  const replaces = state.paymentMethods.find((m) => m.replacedById === method.id);
  if (replaces) return `Replaced — ${replaces.last4 || replaces.label}`;
  return undefined;
}

/**
 * One rail card, exactly as the preview: the full face with
 * Edit / Replace / Archive in a dark pill bar inset at the
 * bottom-right, bleeding to the card edge. Tapping the face opens
 * the card's transactions and logs — nothing needs a tap to reveal.
 */
export function RailCard({ state, method, onOpen, onEdit, onReplace, onArchive }: {
  state: State; method: PaymentMethod;
  onOpen: () => void; onEdit: () => void; onReplace: () => void; onArchive: () => void;
}) {
  const owner = userById(state.users, method.ownerId);
  const actionClass =
    "min-h-9 px-[9px] text-xs font-medium text-white transition hover:bg-white/20 active:scale-95";
  return (
    <div className="relative">
      <button type="button" onClick={onOpen}
        aria-label={`Open card ${method.label}${method.last4 ? ` ending ${method.last4}` : ""}${owner ? `, ${owner.name}` : ""}`}
        className="block w-full rounded-[18px]"
        style={{ boxShadow: "var(--shadow-card)" }}>
        <CardFace label={method.label} last4={method.last4} color={method.color}
          styleIcon={method.styleIcon} owner={owner} actionStrip
          idLabel={cardIdLabel(method)} subLine={cardSubLine(state, method)} />
      </button>
      {/* Preview .card-bar: dark pill bleeding to the right edge. */}
      <div role="group" aria-label={`${method.label} actions`}
        className="absolute right-0 bottom-[14px] flex items-center gap-[2px] rounded-l-full border border-r-0 border-white/20 bg-black/55 py-[3px] pr-2.5 pl-[5px]">
        <button type="button" onClick={onEdit} aria-label={`Edit ${method.label}`}
          className={`${actionClass} rounded-full`}>Edit</button>
        <button type="button" onClick={onReplace} aria-label={`Replace ${method.label}`}
          className={`${actionClass} rounded-full`}>Replace</button>
        <HoldToConfirm onConfirm={onArchive} ariaLabel={`Archive ${method.label}`}
          className={`${actionClass} rounded-full`}>Hold to archive</HoldToConfirm>
      </div>
    </div>
  );
}

/**
 * Card detail: the face, transaction count + latest transactions,
 * and the card's logs. Edit / Replace / Archive (or Restore) are
 * plain buttons here too — the same actions as on the rail card.
 */
