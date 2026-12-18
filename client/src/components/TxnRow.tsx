// One transaction row, raised off the page (date headers recede flat
// and italic behind it). The list is grouped by date, so the row itself
// carries only two lines with room to breathe: merchant + amount, then
// a quiet meta line (payer, category). Date-added lives in the detail
// view — repeating it here just crowded the line. Only the first
// selected category is shown. Flag chips arrive pre-filtered:
// discrepancies are visible only to the person who paid.
import { memo, useRef } from "react";
import { ArrowLeftRight, Check, Flag, ListChecks, Paperclip, TrendingUp } from "lucide-react";
import type { RowIconMode, State, Transaction } from "../lib/types";
import { FLAG_LABELS, type Flag as FlagKind } from "../lib/flags";
import { fmt, userById } from "../lib/money";
import { Avatar, CategoryIcon, Chip } from "./ui";
import { cleanAttachmentName } from "../lib/attachmentName";
import { AnimatedMoney } from "./motion";

// Memoised: Ledger re-renders (search, cards, rail) skip unchanged rows.
export const TxnRow = memo(function TxnRow({
  state, txn, flags, onOpen, currentUserId, iconMode = "attachment",
  selecting = false, selected = false, onLongPress, onToggleSelect,
}: {
  state: State;
  txn: Transaction;
  flags: FlagKind[];
  onOpen: (txn: Transaction) => void;
  currentUserId: number;
  /** Batch selection (mobile long-press): tap toggles instead of opening. */
  selecting?: boolean;
  selected?: boolean;
  onLongPress?: (txn: Transaction) => void;
  onToggleSelect?: (txn: Transaction) => void;
  /** Row icon: attachment image or category icon (home toggle). */
  iconMode?: RowIconMode;
}) {
  const primaryCategoryId = txn.categoryIds[0];
  const category = state.categories.find((c) => c.id === primaryCategoryId);
  const payer = userById(state.users, txn.paidById);
  const flagged = flags.length > 0;
  // Money credited to you (income you received, a transfer sent to
  // you) reads +$50.00 in green; money you sent out reads −.
  const creditedToMe =
    (txn.type === "income" && txn.paidById === currentUserId)
    || (txn.type === "transfer" && txn.paidById !== currentUserId
      && txn.splits.some((sp) => sp.userId === currentUserId));
  const sentByMe = txn.type === "transfer" && txn.paidById === currentUserId;
  const sign = creditedToMe ? "+" : sentByMe || txn.type === "expense" ? "−" : txn.type === "income" ? "+" : "";
  const showCategory = category !== undefined && txn.type !== "transfer";
  const hasMeta = payer !== undefined || showCategory || txn.attachments.length > 0;
  // Image preview in the Ledger itself: the default image (else the
  // first image attachment) replaces the category tile; extra
  // attachments get a count badge. In category mode the category
  // icon always wins.
  const preview = iconMode === "attachment"
    ? txn.attachments.find((a) => a.isDefault && a.mimeType.startsWith("image/"))
      ?? txn.attachments.find((a) => a.mimeType.startsWith("image/"))
    : undefined;

  const pressTimer = useRef<number | null>(null);
  const pressAt = useRef<{ x: number; y: number } | null>(null);
  const longPressed = useRef(false);
  const cancelPress = () => {
    if (pressTimer.current !== null) window.clearTimeout(pressTimer.current);
    pressTimer.current = null;
    pressAt.current = null;
  };

  return (
    <button
      type="button"
      onClick={() => {
        if (longPressed.current) { longPressed.current = false; return; }
        if (selecting) onToggleSelect?.(txn);
        else onOpen(txn);
      }}
      onContextMenu={(e) => { if (onLongPress) e.preventDefault(); }}
      onPointerDown={(e) => {
        if (!onLongPress || selecting || e.pointerType === "mouse") return;
        longPressed.current = false;
        pressAt.current = { x: e.clientX, y: e.clientY };
        pressTimer.current = window.setTimeout(() => {
          longPressed.current = true;
          navigator.vibrate?.(10);
          onLongPress(txn);
        }, 450);
      }}
      onPointerMove={(e) => {
        const at = pressAt.current;
        if (at && Math.hypot(e.clientX - at.x, e.clientY - at.y) > 10) cancelPress();
      }}
      onPointerUp={cancelPress}
      onPointerCancel={cancelPress}
      onPointerLeave={cancelPress}
      aria-pressed={selecting ? selected : undefined}
      aria-label={`${txn.merchant || "Untitled"} ${fmt(txn.amountCents)}${flagged ? ", needs review" : ""}`}
      className={`w-full touch-pan-y rounded-[var(--radius)] px-4 py-3 text-left sm:px-6 sm:py-5 transition duration-300 select-none active:scale-[0.99] ${
        selected
          ? "border-2 border-[var(--accent)] bg-[var(--surface)] shadow-[0_6px_16px_rgba(22,19,15,0.11),0_2px_6px_rgba(22,19,15,0.06)]"
          : flagged
          ? "border-2 border-[var(--flag-border)] bg-[var(--flag-bg)] shadow-[0_6px_16px_rgba(120,72,0,0.16),0_2px_6px_rgba(22,19,15,0.08)]"
          : "border border-[var(--border)] bg-[var(--surface)] shadow-[0_6px_16px_rgba(22,19,15,0.11),0_2px_6px_rgba(22,19,15,0.06)]"
      }`}
    >
      <span className="flex items-start gap-3 sm:gap-4">
        <span aria-hidden className={`grid shrink-0 place-items-center self-center overflow-hidden transition-all duration-300 ${
          selecting ? "w-7 opacity-100" : "-mr-4 w-0 opacity-0"
        }`}>
          <span className={`grid h-6 w-6 place-items-center rounded-full border-2 transition duration-300 ${
            selected
              ? "scale-100 border-[var(--accent)] bg-[var(--accent)] text-white"
              : "scale-90 border-[var(--border)] bg-[var(--surface)] text-transparent"
          }`}>
            <Check size={14} strokeWidth={3.5} />
          </span>
        </span>
        <span key={preview ? `img-${preview.id}` : iconMode} className="animate-icon-pop shrink-0">
        {preview ? (
          <span className="relative shrink-0">
            <img src={preview.url} alt={cleanAttachmentName(preview.name, 0)}
              loading="lazy" decoding="async" 
              className="h-11 w-11 rounded-xl object-cover sm:h-12 sm:w-12 sm:rounded-2xl ring-1 ring-[var(--border)]" />
            {txn.attachments.length > 1 && (
              <span aria-label={`${txn.attachments.length} attachments`}
                className="absolute -right-1.5 -bottom-1.5 grid h-5 min-w-5 place-items-center rounded-full bg-[var(--text)] px-1 text-[10px] font-extrabold text-[var(--bg)] ring-2 ring-[var(--surface)]">
                {txn.attachments.length}
              </span>
            )}
          </span>
        ) : txn.type === "transfer" ? (
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-[#2563EB22] sm:h-12 sm:w-12 sm:rounded-2xl text-[#2563EB]">
            <ArrowLeftRight size={22} />
          </span>
        ) : txn.type === "income" ? (
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-[#16A34A22] sm:h-12 sm:w-12 sm:rounded-2xl text-[#16A34A]">
            <TrendingUp size={22} />
          </span>
        ) : (
          <CategoryIcon icon={category?.icon ?? "tag"} color={category?.color ?? "#6B7280"} size={44} />
        )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-display text-[16px] leading-5 font-bold text-[var(--text)] sm:text-[17px] sm:leading-6">
            {txn.merchant || "(no merchant)"}
          </span>
          {hasMeta && (
            <span className="mt-1 flex items-center gap-1.5 text-[12.5px] leading-4 sm:mt-2 sm:gap-2 sm:text-[13px] sm:leading-5 text-[var(--dim)]">
              {payer && (
                <>
                  <Avatar user={payer} size={18} />
                  <span className="font-semibold whitespace-nowrap">{payer.name}</span>
                </>
              )}
              {payer && showCategory && <span aria-hidden className="opacity-60">·</span>}
              {showCategory && <span className="truncate">{category.name}</span>}
              {txn.attachments.length > 0 && (
                <Paperclip size={13} aria-label="Has attachment" className="ml-0.5 shrink-0" />
              )}
            </span>
          )}
        </span>
        <span className={`money shrink-0 font-display text-[16px] leading-5 sm:text-[17px] sm:leading-6 font-bold ${
          creditedToMe || txn.type === "income"
            ? "text-[var(--success)]" : "text-[var(--text)]"
        }`}>
          {sign}<AnimatedMoney cents={txn.amountCents} format={fmt} />
        </span>
      </span>
      {flagged && (
        <span className="mt-2.5 flex flex-wrap gap-1.5 pl-[56px] sm:mt-4 sm:gap-2 sm:pl-[64px]">
          {flags.map((f) => (
            <Chip key={f} tone="flag">
              {f === "duplicate" ? <ListChecks size={12} /> : <Flag size={12} />}
              {FLAG_LABELS[f]}
            </Chip>
          ))}
        </span>
      )}
    </button>
  );
});
