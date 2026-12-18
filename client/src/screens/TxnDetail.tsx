// Transaction detail — ONE scroll container (the sheet's).
// Order: attachment at the top of that same scroll. On phone/
// tablet it is picture only (no filenames, counts or labels —
// thumbnails and icon actions overlay the picture) and behaves
// as a collapsing sticky header: scrolling up shrinks it to a
// compact height, where it freezes while the rest of the detail
// scrolls behind/under it. Thumbnails switch the preview; full
// screen only from the expand icon; pinch zoom right on the
// preview itself and inside the viewer; star makes an image the
// transaction's default. Then the compact amount/vendor block,
// then ONE
// split table (components/SplitTable): merchant
// header + people columns, item rows with each person's value, columns
// totalling into the footer. No separate owes block.
// Duplicate review shows every involved transaction on this one screen,
// each with its added date and its own Keep / Delete decision.
// Nothing is ever auto-deleted.
import { useEffect, useRef, useState } from "react";
import {
Check, Copy, Flag as FlagIcon, Maximize2, Paperclip, Pencil, Plus, Star,
Trash2, X,
} from "lucide-react";
import { PdfViewer } from "@hatch/space-sdk/pdf";
import { fileToBase64 } from "@hatch/space-sdk/client";
import { AttachmentViewer } from "../components/AttachmentViewer";
import type { State, Transaction, User } from "../lib/types";
import { FLAG_LABELS, type Flag } from "../lib/flags";
import { fmt, userById } from "../lib/money";
import { fmtDate } from "../lib/parse";
import { cleanAttachmentName } from "../lib/attachmentName";
import {
  Avatar, AvatarStack, CategoryIcon, Chip, Sheet, btnXsClass,
  useAutoVanish,
} from "../components/ui";
import { AnimatedMoney, HoldToConfirm, LiquidStar, MagneticButton, staggerStyle } from "../components/motion";
import { SplitTable } from "../components/SplitTable";

export interface AttachmentUpload {
  name: string;
  mimeType: string;
  dataBase64: string;
}

const addedFull = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? ""
    : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
};

export interface TxnDetailProps {
  state: State;
  txn: Transaction;
  flags: Flag[];
  duplicates: Transaction[];
  currentUser: User;
  onClose: () => void;
  onEdit: (txn: Transaction) => void;
  onDelete: (txn: Transaction) => void;
  onToggleReview: (txn: Transaction) => void;
  onKeepDuplicate: (txn: Transaction) => void;
  /** Add uploads and/or remove one saved attachment, saved at once. */
  onAttach: (
    txn: Transaction,
    add: AttachmentUpload[],
    removeId: number | null,
  ) => Promise<void>;
  /** Make one attachment the transaction's default image. */
  onSetDefaultAttachment: (txn: Transaction, attachmentId: number) => Promise<void>;
  /** Open a prefilled settle transfer (from → to, amount) — the black
   *  "Your share to pay / Pay <payer>" card from the mockup. */
  onSettle: (fromId: number, toId: number, amountCents: number) => void;
  /** Inline under a desktop table row (expand-on-bottom) instead of
   *  inside the Sheet: no sticky attachment, tighter preview. */
  inline?: boolean;
}

/** The detail itself, sheet-free so the desktop Ledger table can
 *  expand it directly below the row. TxnDetail wraps it in a Sheet
 *  for phone/tablet. */
export function TxnDetailBody({
  state, txn, flags, duplicates, currentUser, onEdit, onDelete,
  onToggleReview, onKeepDuplicate, onAttach, onSetDefaultAttachment,
  onSettle, inline = false,
}: TxnDetailProps) {
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<number | null>(null);
  const [attachmentBusy, setAttachmentBusy] = useState(false);
  const [attachmentError, setAttachmentError] = useState("");
  useAutoVanish(attachmentError, () => setAttachmentError(""));
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  // Pinch zoom directly on the preview image (not only in the
  // full-screen viewer): two fingers scale, one finger pans once
  // zoomed, double-tap toggles. Vertical page scroll still works
  // at scale 1 (touch-pan-y); zoomed, touches stay on the image.
  const [zoom, setZoom] = useState(1);
  const [zoomOffset, setZoomOffset] = useState({ x: 0, y: 0 });
  const zoomPointers = useRef(new Map<number, { x: number; y: number }>());
  const zoomGesture = useRef<{
    startDistance: number; startZoom: number;
    startOffset: { x: number; y: number };
    startMid: { x: number; y: number };
  } | null>(null);
  const lastTapAt = useRef(0);
  const resetZoom = () => { setZoom(1); setZoomOffset({ x: 0, y: 0 }); };
  const fileRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const attachWrapRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLElement | null>(null);

  // Preview selection starts on the default image (else the first)
  // and resets when a different transaction opens.
  useEffect(() => {
    const start = txn.attachments.find((a) => a.isDefault) ?? txn.attachments[0];
    setSelectedId(start?.id ?? null);
    resetZoom();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [txn.id]);

  // Collapsing sticky attachment header (phone/tablet), driven
  // by the ONE scroll container (the sheet's). The wrapper
  // reserves the expanded height in the flow and sticks with a
  // negative top offset of exactly the collapse distance; the
  // picture is anchored to the wrapper's bottom and its height
  // shrinks 1:1 with scroll. So the picture's top pins to the
  // top of the scroll area, its bottom rises with the content
  // right below it, and once it reaches the compact height it
  // freezes there while everything else scrolls behind/under
  // it. Heights are written straight to the nodes (no re-render
  // per scroll frame). Desktop's two-column layout (and the
  // inline table expansion) keep a fixed tall preview instead.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let scroller: HTMLElement | null = root.parentElement;
    while (scroller && scroller !== document.body) {
      const overflowY = window.getComputedStyle(scroller).overflowY;
      if (overflowY === "auto" || overflowY === "scroll") break;
      scroller = scroller.parentElement;
    }
    scrollerRef.current = scroller;
    const target: HTMLElement | Window = scroller ?? window;
    let raf = 0;
    const apply = () => {
      raf = 0;
      const preview = previewRef.current;
      const wrap = attachWrapRef.current;
      if (!preview || !wrap) {
        if (wrap) { wrap.style.height = ""; wrap.style.top = ""; }
        return;
      }
      const vh = window.innerHeight;
      if (inline || window.innerWidth >= 1024) {
        wrap.style.height = "";
        wrap.style.top = "";
        if (preview.parentElement) preview.parentElement.style.boxShadow = "";
        preview.style.height = `${Math.round(vh * (inline ? 0.38 : 0.52))}px`;
        return;
      }
      const expanded = Math.min(340, Math.round(vh * 0.3));
      const compactH = 112;
      const distance = Math.max(1, expanded - compactH);
      // The wrapper's offset within the scrolled content. Once
      // stuck, this formula yields scrollTop - distance, which
      // keeps progress pinned at 1 — exactly the frozen state.
      const offset = scroller
        ? wrap.getBoundingClientRect().top
          - scroller.getBoundingClientRect().top + scroller.scrollTop
        : wrap.getBoundingClientRect().top + window.scrollY;
      const top = scroller ? scroller.scrollTop : window.scrollY;
      const progress = Math.min(1, Math.max(0, (top - offset) / distance));
      wrap.style.height = `${expanded}px`;
      wrap.style.top = `${compactH - expanded}px`;
      preview.style.height = `${Math.round(expanded - distance * progress)}px`;
      // Frozen: lift the picture above the content sliding
      // behind it with a soft shadow.
      if (preview.parentElement) {
        preview.parentElement.style.boxShadow = progress >= 1
          ? "0 14px 28px rgba(22,19,15,0.22)" : "";
      }
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(apply); };
    apply();
    target.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      target.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [txn.id, inline, txn.attachments.length]);

  const categories = txn.categoryIds
    .map((id) => state.categories.find((c) => c.id === id))
    .filter((c) => c !== undefined);
  const payer = userById(state.users, txn.paidById);
  const method = state.paymentMethods.find((m) => m.id === txn.paymentMethodId);
  const isDuplicate = flags.includes("duplicate");
  // Receipt footer + pay card (mockup): avatar stack of everyone in the
  // split and a pill with the real split count.
  const splitPeople = [...new Set([
    ...txn.splits.map((s) => s.userId),
    ...txn.items.flatMap((i) => i.assignments.map((a) => a.userId)),
  ])].map((id) => userById(state.users, id)).filter((u) => u !== undefined);
  const myShare = txn.splits.find((s) => s.userId === currentUser.id)?.amountCents ?? 0;
  const showPayCard = txn.type === "expense" && payer !== undefined
    && payer.id !== currentUser.id && myShare > 0;

  const pickAttachments = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setAttachmentBusy(true);
    setAttachmentError("");
    try {
      const uploads = await Promise.all(Array.from(files).map(async (file) => {
        const { dataBase64, mimeType } = await fileToBase64(file);
        return {
          name: file.name,
          mimeType: mimeType || file.type || "application/octet-stream",
          dataBase64,
        };
      }));
      await onAttach(txn, uploads, null);
    } catch (e) {
      // Server upload errors (type/size) are written for the user.
      setAttachmentError(e instanceof Error && e.message
        ? e.message : "Couldn't save those attachments — try again.");
    } finally {
      setAttachmentBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const removeAttachment = async (id: number) => {
    setAttachmentBusy(true);
    setAttachmentError("");
    try {
      await onAttach(txn, [], id);
      setConfirmRemoveId(null);
    } catch {
      setAttachmentError("Couldn't remove the attachment — try again.");
    } finally {
      setAttachmentBusy(false);
    }
  };

  const makeDefault = async (attachmentId: number) => {
    setAttachmentBusy(true);
    setAttachmentError("");
    try {
      await onSetDefaultAttachment(txn, attachmentId);
      setSelectedId(attachmentId);
    } catch {
      setAttachmentError("Couldn't set the default image — try again.");
    } finally {
      setAttachmentBusy(false);
    }
  };

  // Attachments: preview at the top of the one scroll (left column
  // on desktop). Tapping a thumbnail only switches the preview —
  // full screen opens solely from the expand icon. The star makes
  // an image the default. Names are cleaned — no raw UUIDs.
  const selected = txn.attachments.find((a) => a.id === selectedId)
    ?? txn.attachments.find((a) => a.isDefault)
    ?? txn.attachments[0];
  const selectedIndex = selected
    ? txn.attachments.findIndex((a) => a.id === selected.id) : 0;
  const selectedName = selected ? cleanAttachmentName(selected.name, selectedIndex) : "";
  const attachmentBlock = (
    <section aria-label="Attachments" className="animate-row-in" style={staggerStyle(0)}>
      <input ref={fileRef} type="file" multiple accept="image/*,application/pdf"
        className="hidden" aria-label="Add attachments"
        onChange={(e) => void pickAttachments(e.target.files)} />
      {selected ? (
        <figure className="overflow-hidden rounded-[20px] border border-[var(--border)] bg-[var(--surface)] shadow-sm transition-shadow duration-300">
          <div ref={previewRef} className="relative h-[30dvh] overflow-hidden lg:h-[52dvh]">
            {selected.mimeType.startsWith("image/") ? (
              <div
                role="img"
                aria-label={`Attachment for ${txn.merchant || "transaction"}. Pinch to zoom, double-tap to reset.`}
                className="h-full touch-none overflow-hidden select-none"
                onPointerDown={(e) => {
                  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                  zoomPointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
                  const pts = [...zoomPointers.current.values()];
                  if (pts.length === 2 && pts[0] && pts[1]) {
                    zoomGesture.current = {
                      startDistance: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1,
                      startZoom: zoom, startOffset: zoomOffset,
                      startMid: { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 },
                    };
                  } else if (pts.length === 1 && pts[0]) {
                    zoomGesture.current = {
                      startDistance: 0, startZoom: zoom, startOffset: zoomOffset,
                      startMid: { x: pts[0].x, y: pts[0].y },
                    };
                    const now = Date.now();
                    if (now - lastTapAt.current < 300) {
                      if (zoom > 1) resetZoom(); else setZoom(2.5);
                      lastTapAt.current = 0;
                    } else lastTapAt.current = now;
                  }
                }}
                onPointerMove={(e) => {
                  if (!zoomPointers.current.has(e.pointerId) || !zoomGesture.current) return;
                  const prev = zoomPointers.current.get(e.pointerId);
                  zoomPointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
                  if (zoomPointers.current.size === 1 && zoom <= 1 && prev) {
                    // One finger on the image at scale 1 = scroll the
                    // detail (forwarded by hand; touch-none above is
                    // what stops pinch from triggering sheet drag or
                    // native scroll mid-gesture).
                    if (Math.abs(e.clientY - zoomGesture.current.startMid.y) > 12) {
                      lastTapAt.current = 0;
                    }
                    const dy = e.clientY - prev.y;
                    if (dy !== 0) {
                      const scroller = scrollerRef.current;
                      if (scroller) scroller.scrollTop -= dy;
                      else window.scrollBy(0, -dy);
                    }
                    return;
                  }
                  const pts = [...zoomPointers.current.values()];
                  const g = zoomGesture.current;
                  if (pts.length === 2 && pts[0] && pts[1]) {
                    const distance = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
                    const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
                    const next = Math.min(6, Math.max(1, g.startZoom * (distance / g.startDistance)));
                    setZoom(next);
                    setZoomOffset(next === 1 ? { x: 0, y: 0 } : {
                      x: g.startOffset.x + (mid.x - g.startMid.x),
                      y: g.startOffset.y + (mid.y - g.startMid.y),
                    });
                  } else if (pts.length === 1 && pts[0] && zoom > 1) {
                    setZoomOffset({
                      x: g.startOffset.x + (pts[0].x - g.startMid.x),
                      y: g.startOffset.y + (pts[0].y - g.startMid.y),
                    });
                  }
                }}
                onPointerUp={(e) => {
                  zoomPointers.current.delete(e.pointerId);
                  if (zoomPointers.current.size === 0) zoomGesture.current = null;
                  if (zoom <= 1) resetZoom();
                }}
                onPointerCancel={(e) => {
                  zoomPointers.current.delete(e.pointerId);
                  if (zoomPointers.current.size === 0) zoomGesture.current = null;
                }}
                onWheel={(e) => {
                  if (!e.ctrlKey) return;
                  const next = Math.min(6, Math.max(1, zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12)));
                  setZoom(next);
                  if (next === 1) setZoomOffset({ x: 0, y: 0 });
                }}
              >
                <img key={selected.id} src={selected.url} draggable={false}
                  alt={`Attachment for ${txn.merchant || "transaction"}`}
                  className="animate-fade h-full w-full bg-[var(--surface-2)] object-contain"
                  style={{
                    transform: `translate(${zoomOffset.x}px, ${zoomOffset.y}px) scale(${zoom})`,
                    transition: zoomPointers.current.size > 0 ? "none" : "transform 200ms",
                  }} />
              </div>
            ) : selected.mimeType === "application/pdf" ? (
              <span className="pointer-events-none block h-full">
                <PdfViewer src={selected.url}
                  ariaLabel={selectedName}
                  className="h-full w-full" />
              </span>
            ) : (
              <p className="flex h-full items-center justify-center gap-2 p-4 font-semibold text-[var(--dim)] lg:justify-start">
                <Paperclip size={17} />
                <span className="max-lg:hidden">{selectedName}</span>
              </p>
            )}
            {selected.isDefault && (
              <span className="animate-pop-in absolute bottom-2 left-2 z-10 rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-bold text-white max-lg:hidden">
                Default
              </span>
            )}
            <span className="absolute top-2 right-2 z-10 flex gap-1.5" onPointerDown={(e) => e.stopPropagation()}>
              {selected.mimeType.startsWith("image/") && (
                <button type="button" disabled={attachmentBusy || selected.isDefault}
                  onClick={() => void makeDefault(selected.id)}
                  aria-label={selected.isDefault
                    ? "This is the default image"
                    : "Make this the default image"}
                  aria-pressed={selected.isDefault}
                  className={`grid h-9 min-h-9 w-9 place-items-center rounded-full bg-black/55 transition active:scale-90 disabled:opacity-100 ${
                    selected.isDefault ? "text-amber-300" : "text-white"
                  }`}>
                  <LiquidStar filled={selected.isDefault} size={16} />
                </button>
              )}
              <button type="button"
                onClick={() => setViewerIndex(selectedIndex)}
                aria-label={`Open ${selectedName} full screen`}
                className="grid h-9 min-h-9 w-9 place-items-center rounded-full bg-black/55 text-white transition active:scale-90">
                <Maximize2 size={16} />
              </button>
            </span>
            {/* Phone/tablet: picture only — thumbnails and the
                add/remove actions overlay the picture as icons;
                no filenames, counts or labels anywhere. */}
            <div className="absolute right-2 bottom-2 left-2 z-10 flex items-end justify-between gap-2 lg:hidden"
              onPointerDown={(e) => e.stopPropagation()}>
              {txn.attachments.length > 1 ? (
                <div className="flex max-w-[62%] gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                  {txn.attachments.map((att, i) => (
                    <button key={att.id} type="button"
                      onClick={() => { setSelectedId(att.id); resetZoom(); }}
                      aria-label={`Preview ${cleanAttachmentName(att.name, i)}${att.isDefault ? ", default image" : ""}`}
                      aria-pressed={att.id === selected.id}
                      className={`relative h-10 min-h-10 w-10 shrink-0 overflow-hidden rounded-[10px] transition active:scale-95 ${
                        att.id === selected.id ? "ring-2 ring-[var(--accent)]" : ""
                      }`}>
                      {att.mimeType.startsWith("image/") ? (
                        <img src={att.url} alt="" loading="lazy" decoding="async"
                          className="h-full w-full object-cover" />
                      ) : (
                        <span className="grid h-full w-full place-items-center bg-black/55 text-white">
                          <Paperclip size={15} />
                        </span>
                      )}
                      {att.isDefault && (
                        <span aria-hidden className="absolute right-0.5 bottom-0.5 grid h-3.5 w-3.5 place-items-center rounded-full bg-black/55 text-amber-300">
                          <Star size={9} fill="currentColor" />
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              ) : <span aria-hidden />}
              <span className="flex shrink-0 gap-1.5">
                <button type="button" disabled={attachmentBusy}
                  onClick={() => fileRef.current?.click()}
                  aria-label="Add more attachments"
                  className="grid h-9 min-h-9 w-9 place-items-center rounded-full bg-black/55 text-white transition active:scale-90 disabled:opacity-40">
                  <Plus size={16} />
                </button>
                <button type="button" disabled={attachmentBusy}
                  onClick={() => setConfirmRemoveId(selected.id)}
                  aria-label={`Remove ${selectedName}`}
                  className="grid h-9 min-h-9 w-9 place-items-center rounded-full bg-black/55 text-white transition active:scale-90 disabled:opacity-40">
                  <Trash2 size={15} />
                </button>
              </span>
            </div>
            {confirmRemoveId === selected.id && (
              <div className="animate-toast-in absolute inset-x-2 bottom-14 z-20 flex gap-2 lg:hidden"
                onPointerDown={(e) => e.stopPropagation()}>
                <HoldToConfirm disabled={attachmentBusy}
                  onConfirm={() => void removeAttachment(selected.id)}
                  ariaLabel={`Remove ${selectedName}`}
                  className="min-h-10 flex-1 rounded-full bg-[var(--danger)] text-sm font-bold text-white shadow-lg disabled:opacity-40">
                  Hold to remove
                </HoldToConfirm>
                <button type="button" disabled={attachmentBusy}
                  onClick={() => setConfirmRemoveId(null)}
                  className="min-h-10 shrink-0 rounded-full bg-black/70 px-5 text-sm font-bold text-white shadow-lg transition active:scale-95">
                  Cancel
                </button>
              </div>
            )}
          </div>
          {txn.attachments.length > 1 && (
            <div className="hidden gap-1.5 overflow-x-auto px-2.5 pt-2 [scrollbar-width:none] lg:flex [&::-webkit-scrollbar]:hidden">
              {txn.attachments.map((att, i) => (
                <button key={att.id} type="button"
                  onClick={() => { setSelectedId(att.id); resetZoom(); }}
                  aria-label={`Preview ${cleanAttachmentName(att.name, i)}${att.isDefault ? ", default image" : ""}`}
                  aria-pressed={att.id === selected.id}
                  className={`relative h-14 w-14 shrink-0 overflow-hidden rounded-[10px] transition active:scale-95 ${
                    att.id === selected.id ? "ring-2 ring-[var(--accent)]" : ""
                  }`}>
                  {att.mimeType.startsWith("image/") ? (
                    <img src={att.url} alt="" loading="lazy" decoding="async"
                          className="h-full w-full object-cover" />
                  ) : (
                    <span className="grid h-full w-full place-items-center bg-[var(--surface-2)] text-[var(--dim)]">
                      <Paperclip size={16} />
                    </span>
                  )}
                  {att.isDefault && (
                    <span aria-hidden className="absolute right-0.5 bottom-0.5 grid h-4 w-4 place-items-center rounded-full bg-black/55 text-amber-300">
                      <Star size={10} fill="currentColor" />
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}
          <figcaption className="hidden items-center gap-2 px-3.5 py-2 lg:flex">
            <Paperclip size={13} className="shrink-0 text-[var(--dim)]" />
            <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--dim)]">
              {txn.attachments.length > 1
                ? `${txn.attachments.length} attachments`
                : selectedName}
            </span>
            <button type="button" disabled={attachmentBusy}
              onClick={() => fileRef.current?.click()}
              aria-label="Add more attachments"
              className={`${btnXsClass} min-h-8`}>
              <Plus size={13} /> {attachmentBusy ? "Saving…" : "Add"}
            </button>
          </figcaption>
          <div className="hidden space-y-1 px-3.5 pb-2.5 lg:block">
            {txn.attachments.map((att, attIndex) => (
              <div key={att.id} className="flex items-center gap-2">
                <button type="button" onClick={() => { setSelectedId(att.id); resetZoom(); }}
                  aria-label={`Preview ${cleanAttachmentName(att.name, attIndex)}`}
                  className={`min-w-0 flex-1 truncate text-left text-[12.5px] ${
                    att.id === selected.id
                      ? "font-bold text-[var(--text)]" : "text-[var(--dim)]"
                  }`}>
                  {cleanAttachmentName(att.name, attIndex)}
                </button>
                {att.mimeType.startsWith("image/") && (
                  <button type="button" disabled={attachmentBusy || att.isDefault}
                    onClick={() => void makeDefault(att.id)}
                    aria-label={att.isDefault
                      ? `${cleanAttachmentName(att.name, attIndex)} is the default image`
                      : `Make ${cleanAttachmentName(att.name, attIndex)} the default image`}
                    aria-pressed={att.isDefault}
                    className={`grid h-7 min-h-7 w-7 min-w-0 shrink-0 place-items-center rounded-full bg-[var(--surface-2)] transition active:scale-95 disabled:opacity-100 ${
                      att.isDefault ? "text-amber-500" : "text-[var(--dim)]"
                    }`}>
                    <LiquidStar filled={att.isDefault} size={13} />
                  </button>
                )}
                {confirmRemoveId === att.id ? (
                  <span className="inline-flex items-center gap-2">
                    <HoldToConfirm disabled={attachmentBusy}
                      onConfirm={() => void removeAttachment(att.id)}
                      ariaLabel={`Remove ${cleanAttachmentName(att.name, attIndex)}`}
                      className="rounded-full bg-[var(--danger)] px-2.5 py-1 text-[12px] font-bold text-white disabled:opacity-40">
                      Hold to remove
                    </HoldToConfirm>
                    <button type="button" disabled={attachmentBusy}
                      onClick={() => setConfirmRemoveId(null)}
                      className="rounded-full bg-[var(--surface-2)] px-2.5 py-1 text-[12px] font-bold text-[var(--text)] transition active:scale-95">
                      Cancel
                    </button>
                  </span>
                ) : (
                  <button type="button" disabled={attachmentBusy}
                    onClick={() => setConfirmRemoveId(att.id)}
                    aria-label={`Remove ${cleanAttachmentName(att.name, attIndex)}`}
                    className="grid h-7 min-h-7 w-7 min-w-0 shrink-0 place-items-center rounded-full bg-[var(--surface-2)] text-[var(--danger)] transition active:scale-95 disabled:opacity-40">
                    <X size={13} />
                  </button>
                )}
              </div>
            ))}
          </div>
        </figure>
      ) : (
        <button type="button" disabled={attachmentBusy}
          onClick={() => fileRef.current?.click()}
          aria-label="Add attachment"
          className="flex w-full items-center gap-3 rounded-[20px] border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-left transition active:scale-[0.99] disabled:opacity-40">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[var(--surface-2)] text-[var(--dim)]">
            <Paperclip size={18} />
          </span>
          <span className="min-w-0 flex-1 text-sm font-bold text-[var(--text)]">
            {attachmentBusy ? "Saving…" : "Add attachment"}
          </span>
          <Plus size={18} className="shrink-0 text-[var(--dim)]" />
        </button>
      )}
      {attachmentError && (
        <p role="alert" className="animate-error-in mt-2 text-sm font-semibold text-[var(--danger)]">
          {attachmentError}
        </p>
      )}
    </section>
  );

  return (
    <>
      <div ref={rootRef} className={inline ? "animate-fade" : undefined}>
      {/* One scroll: attachment at the top, collapsing to a
          compact picture that then freezes while the receipt +
          split table scroll behind it. Desktop: attachment left
          (2), details right (3), sticky in its column. */}
      <div className="lg:grid lg:grid-cols-5 lg:items-start lg:gap-8">
        <div ref={attachWrapRef} className={inline
          ? "mb-4 lg:mb-0 lg:col-span-2"
          : `mb-4 lg:sticky lg:top-0 lg:mb-0 lg:col-span-2 ${
              selected
                ? "sticky z-20 flex flex-col justify-end bg-[var(--surface)] max-lg:-mx-6 max-lg:px-6 lg:block lg:bg-transparent"
                : ""
            }`}>
          {attachmentBlock}
        </div>
        <div className="min-w-0 lg:col-span-3">
      {/* Receipt card: on phone a compact row (category icon,
          merchant + meta, amount) above the split table; tablet/
          desktop keep the centred mockup header. */}
      <section aria-label="Receipt" style={staggerStyle(1)}
        className="animate-row-in rounded-[24px] border border-[var(--border)] bg-[var(--surface)] px-5 py-4 shadow-sm sm:px-6 sm:py-6">
        <div className="flex items-center gap-3 sm:block sm:text-center">
          {categories[0] && (
            <span className="flex shrink-0 justify-center">
              <CategoryIcon icon={categories[0].icon} color={categories[0].color} size={36} />
            </span>
          )}
          <span className="min-w-0 flex-1 sm:block">
            <h3 className="font-display text-lg leading-tight font-extrabold tracking-tight break-words text-[var(--text)] sm:mt-2 sm:text-2xl">
              {txn.merchant || "(no merchant)"}
            </h3>
            <span className="mt-0.5 block text-[12.5px] leading-snug font-semibold break-words text-[var(--dim)] sm:mt-1 sm:text-sm">
              {fmtDate(txn.date)}
              {payer
                ? ` · ${payer.id === currentUser.id ? "You" : payer.name} ${
                    txn.type === "transfer" ? "sent" : txn.type === "income" ? "received" : "paid"}`
                : ""}
              {method ? ` · ${method.label}${method.last4 ? ` ••${method.last4}` : ""}` : ""}
            </span>
            <span className="block text-[12.5px] leading-snug break-words text-[var(--dim)] sm:text-[13px]">
              {txn.type}
              {categories.length > 0 ? ` · ${categories.map((c) => c.name).join(", ")}` : ""}
              {txn.source !== "manual" ? ` · via ${txn.source}` : ""}
              {` · added ${addedFull(txn.createdAt)}`}
            </span>
          </span>
          <span className="font-display shrink-0 text-xl leading-[1.15] font-extrabold tracking-tight text-[var(--text)] sm:mt-2 sm:block sm:text-5xl">
            {txn.type === "income" ? "+" : ""}
            <AnimatedMoney cents={txn.amountCents} format={fmt} />
          </span>
        </div>
        {flags.length > 0 && (
          <div className="mt-2.5 flex flex-wrap gap-1.5 sm:mt-3 sm:justify-center">
            {flags.map((f) => <Chip key={f} tone="flag">{FLAG_LABELS[f]}</Chip>)}
          </div>
        )}

        <div className="my-3 border-t border-dashed border-[var(--border)] sm:my-4" aria-hidden />

        <SplitTable
          bare
          merchant={txn.merchant}
          users={state.users} currentUserId={currentUser.id}
          type={txn.type}
          amountCents={txn.amountCents} taxCents={txn.taxCents} tipCents={txn.tipCents}
          items={txn.items} splits={txn.splits}
        />

        {splitPeople.length > 0 && (
          <>
            <div className="my-4 border-t border-dashed border-[var(--border)]" aria-hidden />
            <div className="flex items-center gap-3">
              <AvatarStack users={splitPeople} size={30} />
              <span key={txn.splits.length} className="animate-pop-in rounded-2xl bg-[var(--tile-peach)] px-2.5 py-1 text-center text-xs leading-tight font-extrabold text-[var(--flag-text)]">
                {txn.splits.length > 0
                  ? <>Split {txn.splits.length}<br />ways</>
                  : "Not split"}
              </span>
            </div>
          </>
        )}
      </section>

      {/* Black pay card (mockup variant 2): only when someone else paid
          and you have a share — opens a prefilled settle transfer. When
          you paid, the receipt stands alone (mockup variant 1). */}
      {showPayCard && payer && (
        <div style={staggerStyle(2)} className="animate-row-in mt-4 flex items-center gap-4 rounded-[24px] bg-[var(--ink-card)] p-5 text-[var(--on-ink)]">
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold opacity-75">Your share to pay</span>
            <AnimatedMoney cents={myShare} format={fmt}
              className="font-display block text-3xl font-extrabold" />
          </span>
          <MagneticButton
            onClick={() => onSettle(currentUser.id, payer.id, myShare)}
            ariaLabel={`Pay ${payer.name} ${fmt(myShare)}`}
            className="shrink-0 rounded-full bg-[var(--accent)] px-6 py-3.5 font-display font-extrabold text-white transition active:scale-95">
            Pay {payer.name.split(" ")[0]}
          </MagneticButton>
        </div>
      )}

      {txn.note && (
        <p style={staggerStyle(3)} className="animate-row-in mt-4 rounded-[var(--radius)] bg-[var(--surface)] p-5 text-sm leading-relaxed text-[var(--dim)] shadow-sm">
          {txn.note}
        </p>
      )}

      {/* Duplicate review: compact rows, date added on top of the
          merchant so entries added on different dates stand apart. */}
      {isDuplicate && (
        <section aria-label="Duplicate review" style={staggerStyle(3)}
          className="animate-row-in mt-4 rounded-[var(--radius)] border-2 border-[var(--flag-border)] bg-[var(--flag-bg)] p-4">
          <p className="flex items-center gap-2 text-[13px] font-bold text-[var(--flag-text)]">
            <Copy size={14} /> Possible duplicates — same date, amount and merchant
          </p>
          <div className="mt-2 space-y-2">
            {[txn, ...duplicates].map((dup, di) => {
              const dupPayer = userById(state.users, dup.paidById);
              const dupCategory = state.categories.find(
                (c) => c.id === dup.categoryIds[0],
              );
              const dupMethod = state.paymentMethods.find((m) => m.id === dup.paymentMethodId);
              return (
                <div key={dup.id} style={staggerStyle(di)} className="animate-row-in rounded-2xl bg-[var(--surface)] px-3 py-2.5">
                  <p className="text-[11px] font-bold tracking-wide text-[var(--accent)] uppercase">
                    Added {addedFull(dup.createdAt)}
                    {dup.id === txn.id && <span className="ml-2 text-[var(--dim)] normal-case">· viewing</span>}
                  </p>
                  <div className="mt-0.5 flex items-baseline gap-2">
                    <span className="min-w-0 flex-1 truncate font-display font-bold text-[var(--text)]">
                      {dup.merchant || "(no merchant)"}
                    </span>
                    <span className="money shrink-0 font-display font-extrabold text-[var(--text)]">
                      {fmt(dup.amountCents)}
                    </span>
                  </div>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[12.5px] text-[var(--dim)]">
                    {dupPayer && <Avatar user={dupPayer} size={16} />}
                    <span>{fmtDate(dup.date)}</span>
                    {dupCategory && <span>· {dupCategory.name}</span>}
                    {dupMethod && <span>· {dupMethod.label}</span>}
                    <span>· via {dup.source}</span>
                    {dup.items.length > 0 && <span>· {dup.items.length} items</span>}
                    {dup.attachments.length > 0 && (
                      <span>· {dup.attachments.length} attachment{dup.attachments.length === 1 ? "" : "s"}</span>
                    )}
                    <span>{dup.splits.length > 0
                      ? `· split ${dup.splits.length} ways` : "· not split"}</span>
                  </p>
                  {dup.attachments.length > 0 && (
                    <div className="mt-2 flex gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                      {dup.attachments.map((att, attIndex) => (
                        att.mimeType.startsWith("image/") ? (
                          <img key={att.id} src={att.url} alt={cleanAttachmentName(att.name, attIndex)}
                            loading="lazy" decoding="async"
                            className="h-16 w-16 shrink-0 rounded-[10px] object-cover" />
                        ) : (
                          <span key={att.id}
                            className="grid h-16 w-16 shrink-0 place-items-center rounded-[10px] bg-[var(--surface-2)] text-[var(--dim)]"
                            title={cleanAttachmentName(att.name, attIndex)}>
                            <Paperclip size={16} />
                          </span>
                        )
                      ))}
                    </div>
                  )}
                  {confirmDeleteId === dup.id ? (
                    <div className="animate-toast-in mt-2 flex gap-2">
                      <HoldToConfirm onConfirm={() => onDelete(dup)}
                        ariaLabel={`Delete ${dup.merchant || "transaction"} added ${addedFull(dup.createdAt)}`}
                        className="min-h-9 flex-1 rounded-full bg-[var(--danger)] text-[13px] font-bold text-white">
                        Hold to delete this one
                      </HoldToConfirm>
                      <button type="button" onClick={() => setConfirmDeleteId(null)}
                        className="min-h-9 flex-1 rounded-full bg-[var(--surface-2)] text-[13px] font-bold text-[var(--text)] transition active:scale-95">
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <div className="mt-2 flex gap-2">
                      <button type="button" onClick={() => onKeepDuplicate(dup)}
                        aria-label={`Keep ${dup.merchant || "transaction"} added ${addedFull(dup.createdAt)}`}
                        className="flex min-h-9 flex-1 items-center justify-center gap-1.5 rounded-full bg-[var(--text)] text-[13px] font-bold text-[var(--bg)] transition active:scale-95">
                        <Check size={14} /> Keep
                      </button>
                      <button type="button" onClick={() => setConfirmDeleteId(dup.id)}
                        aria-label={`Delete ${dup.merchant || "transaction"} added ${addedFull(dup.createdAt)}`}
                        className="flex min-h-9 flex-1 items-center justify-center gap-1.5 rounded-full bg-[var(--danger)] text-[13px] font-bold text-white transition active:scale-95">
                        <Trash2 size={14} /> Delete
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      <div className="mt-5 flex gap-2.5">
        <MagneticButton onClick={() => onEdit(txn)}
          className="flex flex-1 items-center justify-center gap-2 rounded-full bg-[var(--accent)] py-3 font-display font-bold text-[var(--on-accent)] transition active:scale-95">
          <Pencil size={16} /> Edit
        </MagneticButton>
        <button type="button" onClick={() => onToggleReview(txn)}
          aria-pressed={txn.needsReview}
          className={`flex flex-1 items-center justify-center gap-2 rounded-full py-3 font-display font-bold transition active:scale-95 ${
            txn.needsReview
              ? "bg-[var(--flag-bg)] text-[var(--flag-text)]"
              : "bg-[var(--surface-2)] text-[var(--text)]"
          }`}>
          <span key={txn.needsReview ? "on" : "off"} className="animate-icon-pop grid place-items-center">
            <FlagIcon size={16} />
          </span>
          <span key={txn.needsReview ? "clear" : "flag"} className="animate-chip-in inline-block">
            {txn.needsReview ? "Clear review flag" : "Flag for review"}
          </span>
        </button>
      </div>
      {!isDuplicate && (
        confirmDeleteId === txn.id ? (
          <div className="animate-toast-in mt-3 flex gap-2">
            <HoldToConfirm onConfirm={() => onDelete(txn)}
              ariaLabel={`Delete ${txn.merchant || "transaction"}`}
              className="flex-1 rounded-full bg-[var(--danger)] py-3 font-bold text-white">
              Hold to delete
            </HoldToConfirm>
            <button type="button" onClick={() => setConfirmDeleteId(null)}
              className="flex-1 rounded-full bg-[var(--surface-2)] py-3 font-bold text-[var(--text)] transition active:scale-95">
              Cancel
            </button>
          </div>
        ) : (
          <button type="button" onClick={() => setConfirmDeleteId(txn.id)}
            className="mt-2 w-full py-2 text-sm font-bold text-[var(--danger)]">
            Delete transaction
          </button>
        )
      )}
        </div>
      </div>
      </div>
    {viewerIndex !== null && txn.attachments.length > 0 && (
      <AttachmentViewer
        attachments={txn.attachments.map((a, i) => ({
          name: cleanAttachmentName(a.name, i), mimeType: a.mimeType, url: a.url,
        }))}
        initialIndex={viewerIndex}
        onIndexChange={(i) => {
          const att = txn.attachments[i];
          if (att) setSelectedId(att.id);
        }}
        onClose={() => setViewerIndex(null)}
      />
    )}
    </>
  );
}

/** Phone/tablet: the same detail in the full-screen sheet. */
export function TxnDetail(props: TxnDetailProps) {
  return (
    <Sheet title={props.txn.merchant || "(no merchant)"} onClose={props.onClose} wide
      variant="fullscreen" dragCloseAtTopOnly>
      <TxnDetailBody {...props} />
    </Sheet>
  );
}
