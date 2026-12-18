// One transaction row, raised off the page (date headers recede flat
// and italic behind it). The list is grouped by date, so the row itself
// carries only two lines with room to breathe: merchant + amount, then
// a quiet meta line (payer, category). Date-added lives in the detail
// view — repeating it here just crowded the line. Only the first
// selected category is shown. Flag chips arrive pre-filtered:
// discrepancies are visible only to the person who paid.
import { memo } from "react";
import { ArrowLeftRight, Flag, ListChecks, Paperclip, TrendingUp } from "lucide-react";
import type { RowIconMode, State, Transaction } from "../lib/types";
import { FLAG_LABELS, type Flag as FlagKind } from "../lib/flags";
import { fmt, userById } from "../lib/money";
import { Avatar, CategoryIcon, Chip } from "./ui";
import { cleanAttachmentName } from "../lib/attachmentName";
import { AnimatedMoney } from "./motion";

// Memoised: Ledger re-renders (search, cards, rail) skip unchanged rows.
export const TxnRow = memo(function TxnRow({
  state, txn, flags, onOpen, currentUserId, iconMode = "attachment",
}: {
  state: State;
  txn: Transaction;
  flags: FlagKind[];
  onOpen: (txn: Transaction) => void;
  currentUserId: number;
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

  return (
    <button
      type="button"
      onClick={() => onOpen(txn)}
      aria-label={`${txn.merchant || "Untitled"} ${fmt(txn.amountCents)}${flagged ? ", needs review" : ""}`}
      className={`w-full rounded-[var(--radius)] px-5 py-5 text-left transition active:scale-[0.99] sm:px-6 ${
        flagged
          ? "border-2 border-[var(--flag-border)] bg-[var(--flag-bg)] shadow-[0_6px_16px_rgba(120,72,0,0.16),0_2px_6px_rgba(22,19,15,0.08)]"
          : "border border-[var(--border)] bg-[var(--surface)] shadow-[0_6px_16px_rgba(22,19,15,0.11),0_2px_6px_rgba(22,19,15,0.06)]"
      }`}
    >
      <span className="flex items-start gap-4">
        <span key={preview ? `img-${preview.id}` : iconMode} className="animate-icon-pop shrink-0">
        {preview ? (
          <span className="relative shrink-0">
            <img src={preview.url} alt={cleanAttachmentName(preview.name, 0)}
              loading="lazy" decoding="async" 
              className="h-12 w-12 rounded-2xl object-cover ring-1 ring-[var(--border)]" />
            {txn.attachments.length > 1 && (
              <span aria-label={`${txn.attachments.length} attachments`}
                className="absolute -right-1.5 -bottom-1.5 grid h-5 min-w-5 place-items-center rounded-full bg-[var(--text)] px-1 text-[10px] font-extrabold text-[var(--bg)] ring-2 ring-[var(--surface)]">
                {txn.attachments.length}
              </span>
            )}
          </span>
        ) : txn.type === "transfer" ? (
          <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-[#2563EB22] text-[#2563EB]">
            <ArrowLeftRight size={22} />
          </span>
        ) : txn.type === "income" ? (
          <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-[#16A34A22] text-[#16A34A]">
            <TrendingUp size={22} />
          </span>
        ) : (
          <CategoryIcon icon={category?.icon ?? "tag"} color={category?.color ?? "#6B7280"} size={48} />
        )}
        </span>
        <span className="min-w-0 flex-1 pt-0.5">
          <span className="block truncate font-display text-[17px] leading-6 font-bold text-[var(--text)]">
            {txn.merchant || "(no merchant)"}
          </span>
          {hasMeta && (
            <span className="mt-2 flex items-center gap-2 text-[13px] leading-5 text-[var(--dim)]">
              {payer && (
                <>
                  <Avatar user={payer} size={20} />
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
        <span className={`money shrink-0 pt-0.5 font-display text-[17px] leading-6 font-bold ${
          creditedToMe || txn.type === "income"
            ? "text-[var(--success)]" : "text-[var(--text)]"
        }`}>
          {sign}<AnimatedMoney cents={txn.amountCents} format={fmt} />
        </span>
      </span>
      {flagged && (
        <span className="mt-4 flex flex-wrap gap-2 pl-[64px]">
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
