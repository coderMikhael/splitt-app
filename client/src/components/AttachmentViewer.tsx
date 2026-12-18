// Full-screen attachment viewer, opened only from the expand icon
// in a preview — never a raw file/base64 page. Images pinch to zoom
// and pan
// inside the frame (double-tap toggles, buttons too); PDFs render with
// PdfViewer. Everything stays inside the app.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, Minus, Paperclip, Plus, RotateCcw, X } from "lucide-react";
import { PdfViewer } from "@hatch/space-sdk/pdf";
import { cleanAttachmentName } from "../lib/attachmentName";
import { staggerStyle } from "./motion";

export interface ViewableAttachment {
  name: string;
  mimeType: string;
  /** Blob URL for a saved attachment, or a data URL for a fresh pick. */
  url: string;
}

const clampScale = (s: number) => Math.min(6, Math.max(1, s));

export function AttachmentViewer({
  attachment, attachments, initialIndex = 0, onClose, onIndexChange,
}: {
  attachment?: ViewableAttachment;
  attachments?: ViewableAttachment[];
  initialIndex?: number;
  onClose: () => void;
  /** Fires when paging inside the viewer, so the preview follows. */
  onIndexChange?: (index: number) => void;
}) {
  const list = attachments && attachments.length > 0
    ? attachments
    : attachment ? [attachment] : [];
  const [index, setIndex] = useState(
    Math.min(Math.max(0, initialIndex), Math.max(0, list.length - 1)),
  );
  const current = list[index] ?? list[0] ?? {
    name: "", mimeType: "", url: "",
  };
  // Never show a raw UUID filename — clean display name only.
  const currentName = cleanAttachmentName(current.name, index);
  const [dir, setDir] = useState(1);
  const [closing, setClosing] = useState(false);
  const requestClose = () => {
    if (closing) return;
    setClosing(true);
    window.setTimeout(onClose, 240);
  };
  const goTo = (next: number) => {
    const clamped = Math.min(Math.max(0, next), list.length - 1);
    setDir(Math.sign(clamped - index) || 1);
    setIndex(clamped);
    onIndexChange?.(clamped);
    setScale(1);
    setOffset({ x: 0, y: 0 });
  };
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{
    startDistance: number; startScale: number;
    startOffset: { x: number; y: number };
    startMid: { x: number; y: number };
  } | null>(null);
  const lastTap = useRef(0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") requestClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const reset = () => { setScale(1); setOffset({ x: 0, y: 0 }); };
  const zoomBy = (factor: number) => {
    setScale((s) => {
      const next = clampScale(s * factor);
      if (next === 1) setOffset({ x: 0, y: 0 });
      return next;
    });
  };

  const isImage = current.mimeType.startsWith("image/");
  const isPdf = current.mimeType === "application/pdf";

  const onPointerDown = (e: React.PointerEvent) => {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pts = [...pointers.current.values()];
    if (pts.length === 2 && pts[0] && pts[1]) {
      gesture.current = {
        startDistance: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1,
        startScale: scale,
        startOffset: offset,
        startMid: { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 },
      };
    } else if (pts.length === 1 && pts[0]) {
      gesture.current = {
        startDistance: 0, startScale: scale, startOffset: offset,
        startMid: { x: pts[0].x, y: pts[0].y },
      };
      const now = Date.now();
      if (now - lastTap.current < 300) {
        if (scale > 1) reset();
        else setScale(2.5);
        lastTap.current = 0;
      } else {
        lastTap.current = now;
      }
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId) || !gesture.current) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pts = [...pointers.current.values()];
    const g = gesture.current;
    if (pts.length === 2 && pts[0] && pts[1]) {
      const distance = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
      const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
      const next = clampScale(g.startScale * (distance / g.startDistance));
      setScale(next);
      setOffset(next === 1
        ? { x: 0, y: 0 }
        : {
            x: g.startOffset.x + (mid.x - g.startMid.x),
            y: g.startOffset.y + (mid.y - g.startMid.y),
          });
    } else if (pts.length === 1 && pts[0] && scale > 1) {
      setOffset({
        x: g.startOffset.x + (pts[0].x - g.startMid.x),
        y: g.startOffset.y + (pts[0].y - g.startMid.y),
      });
    }
  };

  const endPointer = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size === 0) gesture.current = null;
    if (scale <= 1) reset();
  };

  // Portal to body so the sheet panel's transform never offsets it.
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={currentName}
      className={`${closing ? "animate-fade-out" : "animate-fade"} fixed inset-0 z-50 flex flex-col bg-black text-white`}>
      <div className="animate-toast-in flex items-center gap-2 px-4 pt-safe">
        {/* Picture only: no filename or count text over it. */}
        <span className="flex-1" aria-hidden />
        {isImage && (
          <>
            <button type="button" aria-label="Zoom out" onClick={() => zoomBy(1 / 1.4)}
              className="mt-3 grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white/15 transition active:scale-95">
              <Minus size={17} />
            </button>
            <button type="button" aria-label="Zoom in" onClick={() => zoomBy(1.4)}
              className="mt-3 grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white/15 transition active:scale-95">
              <Plus size={17} />
            </button>
            <button type="button" aria-label="Reset zoom" onClick={reset}
              className="mt-3 grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white/15 transition active:scale-95">
              <RotateCcw size={16} />
            </button>
          </>
        )}
        <button type="button" aria-label="Close attachment" onClick={requestClose}
          className="mt-3 grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white/15 transition active:scale-95">
          <X size={18} />
        </button>
      </div>

      {isImage ? (
        <div
          className="relative min-h-0 flex-1 touch-none overflow-hidden"
          role="img"
          aria-label={`${currentName}. Pinch or double-tap to zoom, drag to pan.`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endPointer}
          onPointerCancel={endPointer}
          onWheel={(e) => zoomBy(e.deltaY < 0 ? 1.12 : 1 / 1.12)}
        >
          <img key={index}
            src={current.url}
            alt={currentName}
            draggable={false}
            className="animate-screen-in absolute inset-0 m-auto max-h-full max-w-full object-contain select-none"
            style={{
              "--screen-x": `${dir * 44}px`,
              transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
              transition: pointers.current.size > 0 ? "none" : "transform 0.2s ease-out",
            } as React.CSSProperties}
          />
        </div>
      ) : isPdf ? (
        <div className="min-h-0 flex-1 overflow-hidden bg-white">
          <PdfViewer src={current.url}
            ariaLabel={currentName}
            className="h-full w-full" />
        </div>
      ) : (
        <div className="grid flex-1 place-items-center px-6 text-center">
          <div>
            <Paperclip size={28} className="mx-auto opacity-70" />
            <p className="mt-3 text-sm font-semibold">
              No preview for this file type.
            </p>
            <a href={current.url} download={current.name}
              className="mt-4 inline-block rounded-full bg-white px-5 py-2.5 text-sm font-bold text-black">
              Download {currentName}
            </a>
          </div>
        </div>
      )}
      {list.length > 1 && (
        <div className="flex items-center justify-center gap-2 px-4 pt-2">
          <button type="button" aria-label="Previous attachment"
            disabled={index === 0} onClick={() => goTo(index - 1)}
            className="grid h-10 w-10 place-items-center rounded-full bg-white/15 transition active:scale-95 disabled:opacity-30">
            <ChevronLeft size={18} />
          </button>
          <div className="flex gap-1.5 overflow-x-auto">
            {list.map((att, i) => (
              <button key={`${att.name}-${i}`} type="button"
                aria-label={`${cleanAttachmentName(att.name, i)} of ${list.length}`}
                aria-current={i === index}
                onClick={() => goTo(i)} style={staggerStyle(i)}
                className={`animate-pop-in h-12 w-12 shrink-0 overflow-hidden rounded-[10px] transition active:scale-95 ${
                  i === index ? "scale-105 ring-2 ring-white" : "opacity-55"
                }`}>
                {att.mimeType.startsWith("image/") ? (
                  <img src={att.url} alt="" loading="lazy" decoding="async"
                          className="h-full w-full object-cover" />
                ) : (
                  <span className="grid h-full w-full place-items-center bg-white/15">
                    <Paperclip size={16} />
                  </span>
                )}
              </button>
            ))}
          </div>
          <button type="button" aria-label="Next attachment"
            disabled={index === list.length - 1} onClick={() => goTo(index + 1)}
            className="grid h-10 w-10 place-items-center rounded-full bg-white/15 transition active:scale-95 disabled:opacity-30">
            <ChevronRight size={18} />
          </button>
        </div>
      )}
      <div className="pb-safe pt-2" aria-hidden />
    </div>,
    document.body,
  );
}
