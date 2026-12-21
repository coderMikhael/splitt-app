// Intake screen. Describe / capture / attach / transcribe / statement / manual —
// every route fills the same one form. Extraction only fills fields
// (catalog-matched to IDs server-side, holds attached); the user decides.
import { useEffect, useRef, useState } from "react";
import {
ArrowUp, Camera, FileUp, List, Mic, Paperclip, PenLine, ScanLine, Sparkles, Square, X,
} from "lucide-react";
import { fileToBase64 } from "@hatch/space-sdk/client";
import { api } from "../api";
import { splitPeople, type State, type StatementLine, type TxnType, type User } from "../lib/types";
import { cleanAttachmentName } from "../lib/attachmentName";
import { parseStatement, fmtDate } from "../lib/parse";
import { fmt, userById } from "../lib/money";
import { blankDraft, type TxnDraft } from "../components/TxnForm";
import {
  CategoryIcon, Field, FormFooter, PAGE_FRAME, ResultCard, Sheet,
  btnDarkClass, inputClass, textareaClass, useAutoVanish,
} from "../components/ui";
import { AsyncButton, SkeletonBlock, staggerStyle } from "../components/motion";
import { actionFields } from "@hatch/space-sdk/fields";
import type { Actions } from "../../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();

const MAX_STATEMENT_CSV_BYTES = 5 * 1024 * 1024;

interface SpeechRecognitionLike {
  lang: string; interimResults: boolean; continuous: boolean;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  start: () => void; stop: () => void;
}

export function Intake({
  state, currentUser, onDraft, onImported, onOpenInLedger,
}: {
  state: State;
  currentUser: User;
  onDraft: (draft: TxnDraft) => void;
  onImported: () => void;
  /** Recent saves jump to the entry in the Ledger — no popup. */
  onOpenInLedger: (date: string) => void;
}) {
  const [text, setText] = useState("");
  // "Got it. Reading…" state (mockup): what is being read right now.
  const [reading, setReading] = useState<{
    name: string; detail: string; previewUrl: string | null; previewText: string;
  } | null>(null);
  const busy = reading !== null;
  const [error, setError] = useState("");
  useAutoVanish(error, () => setError(""));
  // AI chat reply for unreadable/irrelevant input (or a read
  // failure): shown as a message above the composer, like a
  // regular chat — the form only opens if the user taps
  // "Add manually". The photo rides along for that manual entry.
  const [aiReply, setAiReply] = useState<{
    message: string;
    previewUrl: string | null;
    attachment: { name: string; mimeType: string; dataBase64: string } | null;
    text: string;
  } | null>(null);
  const dismissAiReply = () => {
    if (aiReply?.previewUrl) URL.revokeObjectURL(aiReply.previewUrl);
    setAiReply(null);
  };
  const [listening, setListening] = useState(false);
  const [statementOpen, setStatementOpen] = useState(false);
  const [statementInitial, setStatementInitial] = useState<StatementLine[]>([]);
  const [statementFile, setStatementFile] = useState<File | null>(null);
  const photoRef = useRef<HTMLInputElement>(null);
  const captureRef = useRef<HTMLInputElement>(null);
  const attachRef = useRef<HTMLInputElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const voiceStopRef = useRef(false);
  // Cancelling the full-screen scan: the extraction still finishes
  // server-side, but its result is dropped instead of opening a form.
  // Each extract takes a sequence number; cancelling (or starting a
  // newer one) makes every older sequence stale.
  const extractSeqRef = useRef(0);
  // Scan progress pill/bar: eases toward 94% while extraction runs
  // (the form opening is the real 100% — no fake completion).
  const [scanPct, setScanPct] = useState(0);
  const scanningImage = reading?.previewUrl ?? null;
  useEffect(() => {
    if (!scanningImage) return;
    setScanPct(0);
    const started = performance.now();
    const tick = window.setInterval(() => {
      const elapsed = (performance.now() - started) / 1000;
      setScanPct(Math.min(94, Math.round(94 * (1 - Math.exp(-elapsed / 4)))));
    }, 100);
    return () => window.clearInterval(tick);
  }, [scanningImage]);

  const extract = async (input: {
    text: string;
    image: { dataBase64: string; mimeType: string } | null;
    imageName?: string;
    previewUrl?: string;
  }) => {
    const seq = ++extractSeqRef.current;
    const stale = () => extractSeqRef.current !== seq;
    setReading(input.image
      ? {
          name: input.imageName || "receipt.jpg",
          detail: "Extracting items, tax, total",
          previewUrl: input.previewUrl ?? null,
          previewText: input.text,
        }
      : {
          name: "Your note",
          detail: "Extracting merchant, amount, split",
          previewUrl: null,
          previewText: input.text,
        });
    setError("");
    dismissAiReply();
    // The reply bubble owns the preview URL when one is shown;
    // otherwise it is revoked below as before.
    let replyOwnsPreview = false;
    try {
      // Server matches names to catalog IDs (aliases included) and
      // attaches hold checks for anything unknown or incomplete.
      const { outcome, message, draft, holds } = await api.extractIntake({
        actorId: currentUser.id,
        text: input.text,
        image: input.image,
      });
      if (stale()) return;
      const photoAttachment = input.image
        ? {
            name: input.imageName || "receipt.jpg",
            mimeType: input.image.mimeType,
            dataBase64: input.image.dataBase64,
          }
        : null;
      if (outcome !== "transaction" || !draft) {
        // Unreadable / irrelevant / read failure: the AI answers
        // in chat and the form stays closed.
        replyOwnsPreview = true;
        setAiReply({
          message: message
            || "I couldn't make a transaction out of that — try a clearer receipt photo, or describe the amount, place and who was there.",
          previewUrl: input.previewUrl ?? null,
          attachment: photoAttachment,
          text: input.text,
        });
        return;
      }
      onDraft({
        ...blankDraft(draft.type),
        source: "ai",
        date: draft.date,
        merchant: draft.merchant,
        amountCents: draft.amountCents,
        taxCents: draft.taxCents,
        tipCents: draft.tipCents,
        categoryIds: draft.categoryIds,
        paidById: draft.paidById,
        paymentMethodId: draft.paymentMethodId,
        // Canonical splits as extracted (stated amounts exact,
        // unstated equal); item-only people join with equal share.
        splits: [
          ...draft.splits.map((sp) => ({ userId: sp.userId, amountCents: sp.amountCents ?? null })),
          ...[...new Set(draft.items.flatMap((i) => i.assignments.map((a) => a.userId)))]
            .filter((id) => !draft.splits.some((sp) => sp.userId === id))
            .map((userId) => ({ userId, amountCents: null })),
        ],
        splitMode: draft.items.length > 0 ? "items"
          : draft.splits.some((sp) => sp.amountCents !== null) ? "custom" : "even",
        items: draft.items,
        note: draft.note,
        holds,
        newAttachments: photoAttachment ? [photoAttachment] : [],
      });
    } catch {
      if (stale()) return;
      replyOwnsPreview = true;
      setAiReply({
        message: "I couldn't read that just now — give it another try in a moment, or add it manually below.",
        previewUrl: input.previewUrl ?? null,
        attachment: input.image
          ? {
              name: input.imageName || "receipt.jpg",
              mimeType: input.image.mimeType,
              dataBase64: input.image.dataBase64,
            }
          : null,
        text: input.text,
      });
    } finally {
      // A cancelled scan already closed (and a new one may have
      // started) — never clear someone else's reading state.
      if (!stale()) setReading(null);
      if (input.previewUrl && !replyOwnsPreview) {
        URL.revokeObjectURL(input.previewUrl);
      }
    }
  };

  const onPhoto = async (file: File | undefined) => {
    if (!file) return;
    const previewUrl = URL.createObjectURL(file);
    const { dataBase64, mimeType } = await fileToBase64(file);
    await extract({
      text, image: { dataBase64, mimeType }, imageName: file.name, previewUrl,
    });
  };

  // Attach tile: a receipt photo goes to extraction; a CSV/TXT is a
  // statement and lands in the statement sheet already parsed.
  const onAttachFile = async (file: File | undefined) => {
    if (!file) return;
    if (/\.(csv|txt)$/i.test(file.name) || file.type === "text/csv" || file.type === "text/plain") {
      if (file.size > MAX_STATEMENT_CSV_BYTES) {
        setError("Statement is too large — the limit is 5 MB.");
        return;
      }
      setStatementFile(null);
      setStatementInitial(parseStatement(await file.text()));
      setStatementOpen(true);
      return;
    }
    if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
      // A PDF is a statement: Gemini reads it in the statement sheet.
      setStatementInitial([]);
      setStatementFile(file);
      setStatementOpen(true);
      return;
    }
    await onPhoto(file);
  };

  const toggleVoice = () => {
    if (listening) {
      voiceStopRef.current = true;
      recognitionRef.current?.stop();
      if (recorderRef.current?.state === "recording") recorderRef.current.stop();
      setListening(false);
      return;
    }
    setError("");
    voiceStopRef.current = false;
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent)
      || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    // iOS Safari's speech recognition is unreliable (silent
    // no-results) — record and transcribe with Gemini instead.
    if (isIOS || !(window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown }).SpeechRecognition
      && !(window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition) {
      void recordAndTranscribe();
      return;
    }
    const ctor = (window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    }).SpeechRecognition ?? (window as unknown as {
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    }).webkitSpeechRecognition;
    if (!ctor) { void recordAndTranscribe(); return; }
    const base = text.trim();
    let finalText = "";
    const recognition = new ctor();
    recognition.lang = "en-US";
    recognition.interimResults = true;
    recognition.continuous = true;
    recognition.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finalText += `${r[0]?.transcript ?? ""} `;
        else interim += r[0]?.transcript ?? "";
      }
      setText([base, `${finalText}${interim}`.trim()].filter(Boolean).join(" "));
    };
    recognition.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        voiceStopRef.current = true;
        setListening(false);
        setError("Microphone is blocked — allow it in your browser settings, then try again.");
      } else if (e.error !== "no-speech" && e.error !== "aborted") {
        // Recognition service failed — fall back to recording.
        voiceStopRef.current = true;
        setListening(false);
        void recordAndTranscribe();
      }
    };
    recognition.onend = () => {
      // Chrome stops on silence; restart until the user taps stop.
      if (!voiceStopRef.current) {
        try { recognition.start(); return; } catch { /* fall through */ }
      }
      setListening(false);
    };
    recognitionRef.current = recognition;
    try {
      recognition.start();
      setListening(true);
    } catch {
      void recordAndTranscribe();
    }
  };

  const recordAndTranscribe = async () => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("Voice isn't available here — type it instead.");
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setError("Microphone is blocked — allow it in your browser settings, then try again.");
      return;
    }
    const mimeType = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg"]
      .find((m) => MediaRecorder.isTypeSupported(m));
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    recorder.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      setListening(false);
      void (async () => {
        const blob = new Blob(chunks, { type: recorder.mimeType || "audio/mp4" });
        if (blob.size < 1000) { setError("Didn't catch that — try again."); return; }
        setError("Transcribing\u2026");
        try {
          const { dataBase64 } = await fileToBase64(
            new File([blob], "voice", { type: blob.type }));
          const res = await api.transcribeAudio({
            actorId: currentUser.id,
            audio: { dataBase64, mimeType: blob.type },
          });
          if (res.ok && res.transcript) {
            setError("");
            setText((prev) => [prev.trim(), res.transcript].filter(Boolean).join(" "));
          } else {
            setError(res.error || "Didn't catch that — try again.");
          }
        } catch {
          setError("Transcription failed — try again.");
        }
      })();
    };
    recorderRef.current = recorder;
    recorder.start();
    setListening(true);
  };

  // Board tiles: small icon top-left, label bottom-left, no hints.
  const tiles = [
    {
      id: "capture", label: "Capture", icon: Camera,
      bg: "var(--tile-peach)", onClick: () => captureRef.current?.click(),
    },
    {
      id: "attach", label: "Attach", icon: Paperclip,
      bg: "var(--tile-lavender)", onClick: () => attachRef.current?.click(),
    },
    {
      id: "transcribe", label: listening ? "Listening…" : "Transcribe",
      icon: listening ? Square : Mic,
      bg: "var(--tile-mint)", onClick: toggleVoice,
    },
    {
      id: "statement", label: "Upload statement", icon: List,
      bg: "var(--tile-butter)",
      onClick: () => { setStatementInitial([]); setStatementFile(null); setStatementOpen(true); },
    },
  ];

  // Recent saves (tablet/desktop only; phone Intake stays as-is):
  // the latest entries saved, newest first. Tap one to see it in
  // the Ledger — never a popup.
  const recentSaves = [...state.transactions]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 6);

  return (
    // Phone: fills exactly the space App gives it (viewport minus
    // header) — no page scroll; the text box pins to the bottom
    // above the tab bar via mt-auto + the tab-bar spacer below.
    // Tablet/desktop keep their scrolling layout with Recent saves.
    <div className={`${PAGE_FRAME} flex min-h-0 flex-1 flex-col overflow-hidden pt-5 sm:min-h-dvh sm:flex-none sm:overflow-visible sm:pb-28 lg:pb-20`}>
      {/* Header row (back + identity pills) is App's top bar. */}

      <input ref={captureRef} type="file" accept="image/*" capture="environment"
        className="hidden" aria-label="Capture receipt photo"
        onChange={(e) => void onPhoto(e.target.files?.[0])} />
      <input ref={attachRef} type="file"
        accept="image/*,.csv,.txt,.pdf,text/csv,text/plain,application/pdf"
        className="hidden" aria-label="Attach receipt image or statement file"
        onChange={(e) => void onAttachFile(e.target.files?.[0])} />

      {reading?.previewUrl ? (
        /* Full-screen scan after capture/attach: behaviour from
           the reference (framed photo, sweeping line, progress),
           graphics entirely Splitt — near-white ground with the
           Add screen's lavender/peach blobs, the photo on a white
           mat, orange corner brackets + scan line, black pill.
           The form opening is the finish; cancel drops the result. */
        <div className="animate-fade fixed inset-0 z-50 overflow-hidden bg-[var(--bg)]"
          role="dialog" aria-modal="true" aria-label="Scanning your receipt">
          <img src={reading.previewUrl} alt="" aria-hidden
            className="absolute inset-0 h-full w-full scale-110 object-cover opacity-20 blur-3xl" />
          <span aria-hidden className="morph-blob h-80 w-80 opacity-90"
            style={{
              top: -120, left: -100, backgroundColor: "var(--blob-lavender)",
              borderRadius: "44% 56% 62% 38% / 55% 44% 56% 45%",
            }} />
          <span aria-hidden className="morph-blob h-64 w-64 opacity-80"
            style={{
              bottom: -90, right: -90, backgroundColor: "var(--blob-peach)",
              borderRadius: "58% 42% 45% 55% / 48% 58% 42% 52%",
            }} />
          <div className="relative flex h-full flex-col px-5 pt-safe pb-safe">
            <div className="mt-3 flex shrink-0 items-center justify-between gap-3">
              <button type="button" aria-label="Cancel scanning"
                onClick={() => { extractSeqRef.current++; setReading(null); }}
                className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[var(--surface)] text-[var(--text)] shadow-sm transition active:scale-95">
                <X size={20} strokeWidth={2.6} />
              </button>
              <span className="min-w-0 flex-1 truncate text-center font-display text-[15px] font-extrabold text-[var(--text)]">
                {reading.name}
              </span>
              <span aria-hidden className="w-11 shrink-0" />
            </div>
            <div className="mt-5 h-2 shrink-0 overflow-hidden rounded-full bg-[var(--surface)] shadow-inner ring-1 ring-[var(--border)]" aria-hidden>
              <div className="h-full rounded-full transition-[width] duration-200 ease-out"
                style={{
                  width: `${scanPct}%`,
                  backgroundImage: "linear-gradient(90deg, var(--accent), var(--flag-border))",
                }} />
            </div>
            <p className="mt-3.5 flex shrink-0 justify-center" aria-hidden>
              <span className="flex items-center gap-1.5 rounded-full bg-[var(--ink-card)] px-4 py-1.5 font-display text-sm font-extrabold text-[var(--on-ink)] shadow-sm">
                <ScanLine size={16} strokeWidth={2.6} className="text-[var(--accent)]" />
                Scanning … {scanPct}%
              </span>
            </p>
            <div className="grid min-h-0 flex-1 place-items-center py-6">
              <div className="relative">
                {/* Corner brackets, scanner-style, in Splitt orange */}
                <span aria-hidden className="absolute -top-3 -left-3 z-10 h-10 w-10 rounded-tl-[22px] border-t-4 border-l-4 border-[var(--accent)]" />
                <span aria-hidden className="absolute -top-3 -right-3 z-10 h-10 w-10 rounded-tr-[22px] border-t-4 border-r-4 border-[var(--accent)]" />
                <span aria-hidden className="absolute -bottom-3 -left-3 z-10 h-10 w-10 rounded-bl-[22px] border-b-4 border-l-4 border-[var(--accent)]" />
                <span aria-hidden className="absolute -right-3 -bottom-3 z-10 h-10 w-10 rounded-br-[22px] border-r-4 border-b-4 border-[var(--accent)]" />
                <div className="relative overflow-hidden rounded-[28px] bg-[var(--surface)] p-2 shadow-[0_24px_60px_rgba(23,21,18,0.18)] ring-1 ring-[var(--border)]">
                  <img src={reading.previewUrl} alt="Receipt being scanned"
                    className="block max-h-[60dvh] w-auto max-w-[82vw] rounded-[21px] object-contain sm:max-h-[66dvh]" />
                  <div aria-hidden className="pointer-events-none absolute inset-2 overflow-hidden rounded-[21px]">
                    <span className="animate-scan-wash absolute inset-x-0 h-2/5"
                      style={{ backgroundImage: "linear-gradient(to bottom, color-mix(in srgb, var(--accent) 26%, transparent), transparent)" }} />
                    <span className="animate-scan-line absolute inset-x-0 h-[3px] rounded-full bg-[var(--accent)]"
                      style={{ boxShadow: "0 0 18px 5px color-mix(in srgb, var(--accent) 45%, transparent)" }} />
                  </div>
                </div>
              </div>
            </div>
            <p className="shrink-0 pb-4 text-center font-display font-bold text-[var(--dim)]">
              {reading.detail}
            </p>
          </div>
        </div>
      ) : reading ? (
        /* "Got it. Reading…" (mockup): file card, black receipt card
           with the sweeping orange bar, spinner while the form fills.
           Text-only notes land here; images get the scan above. */
        <div className="animate-fade flex min-h-0 flex-1 flex-col overflow-hidden sm:flex-none sm:overflow-visible" role="status" aria-label="Reading your receipt">
          <h1 className="font-display mt-4 shrink-0 text-4xl leading-[1.05] font-extrabold tracking-tight text-[var(--text)] sm:mt-6 sm:text-5xl">
            Got it. Reading…
          </h1>
          <div className="mt-4 flex shrink-0 items-center gap-3 rounded-[24px] bg-[var(--surface)] p-4 shadow-sm sm:mt-6">
            <span className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-[var(--accent)] font-display text-sm font-extrabold text-white uppercase">
              {reading.name.includes(".")
                ? (reading.name.split(".").pop() || "file").slice(0, 4)
                : "note"}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-display text-lg font-extrabold text-[var(--text)]">
                {reading.name}
              </span>
              <span className="block text-sm text-[var(--dim)]">{reading.detail}</span>
            </span>
            <span className="shrink-0 rounded-full bg-[var(--tile-butter)] px-3 py-1.5 text-sm font-extrabold text-[var(--flag-text)]">
              Reading
            </span>
          </div>

          <div className="mt-4 overflow-hidden rounded-[24px] bg-[var(--ink-card)] text-[var(--on-ink)]">
            {reading.previewUrl ? (
              <img src={reading.previewUrl} alt="Receipt being read"
                className="max-h-40 w-full object-cover sm:max-h-64" />
            ) : (
              <p className="min-h-36 px-5 py-5 font-mono text-[15px] leading-relaxed whitespace-pre-wrap">
                {reading.previewText}
              </p>
            )}
            <div className="mx-4 mb-4 h-1 overflow-hidden rounded-full bg-white/15" aria-hidden>
              <div className="animate-reading-bar h-full w-2/5 rounded-full bg-[var(--accent)]" />
            </div>
          </div>

          {/* Skeleton of the form being filled — same shapes the
              real fields reveal through. */}
          <div className="mt-4 space-y-2.5" aria-hidden>
            <span className="animate-row-in block" style={staggerStyle(1)}><SkeletonBlock className="h-11 w-full" /></span>
            <div className="flex gap-2.5">
              <SkeletonBlock className="h-11 flex-1" />
              <SkeletonBlock className="h-11 flex-1" />
            </div>
            <SkeletonBlock className="h-11 w-2/3" />
          </div>

          <div className="mt-auto flex shrink-0 flex-col items-center gap-3 pb-2 sm:mt-10">
            <span aria-hidden
              className="h-14 w-14 animate-spin rounded-full border-[5px] border-[var(--border)] border-t-[var(--accent)]" />
            <p className="font-display font-bold text-[var(--dim)]">Filling the form for you</p>
          </div>
        </div>
      ) : (
        <>
          {/* Board layout, no heading: pastel tiles + type pills at
              the top, chat box (unchanged) pinned at the bottom of
              the phone screen. Tablet: tiles 4 across, pills,
              composer, Recent saves. Desktop: tiles 2×2 + pills
              left, composer + Recent saves right. */}
          <div className="flex min-h-0 flex-1 flex-col sm:block lg:grid lg:grid-cols-2 lg:items-start lg:gap-8">
            <div className="flex shrink-0 flex-col sm:block lg:sticky lg:top-6">
              {/* Tile ratio from the board reference: ~167×118 at
                  390px wide with a ~30px icon. Fixed aspect, never
                  stretched to fill the screen height. */}
              <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-4 sm:gap-4 lg:grid-cols-2">
                {tiles.map(({ id, label, icon: Icon, bg, onClick }, ti) => (
                  <button key={id} type="button" onClick={onClick} style={{ backgroundColor: bg, ...staggerStyle(ti) }}
                    aria-label={label}
                    aria-pressed={id === "transcribe" ? listening : undefined}
                    className={`animate-row-in flex aspect-[10/7] w-full flex-col items-start justify-between overflow-hidden rounded-[28px] px-5 py-4 text-left transition active:scale-[0.98] ${
                      id === "transcribe" && listening
                        ? "ring-[2.5px] ring-[var(--danger)]" : ""
                    }`}
                    >
                    <span key={label} className="animate-icon-pop block">
                    <Icon size={30} strokeWidth={2} aria-hidden
                      className={`shrink-0 text-[var(--text)] lg:h-9 lg:w-9 ${id === "attach" ? "-rotate-45" : ""}`} />
                    </span>
                    <span className="font-display block max-w-[10ch] shrink-0 text-[21px] leading-[1.15] font-extrabold tracking-tight text-[var(--text)] lg:text-2xl">
                      {label}
                    </span>
                  </button>
                ))}
              </div>

              <div className="mt-4 flex shrink-0 items-center gap-3">
                {(["expense", "income", "transfer"] as TxnType[]).map((type, ti) => (
                  <button key={type} type="button" style={staggerStyle(ti + 2)}
                    onClick={() => onDraft(blankDraft(type, currentUser.id))}
                    className="animate-row-in flex flex-1 items-center justify-center gap-1.5 rounded-full bg-[var(--surface)] px-3 py-3.5 font-display text-base font-extrabold text-[var(--text)] capitalize shadow-sm transition active:scale-95">
                    <PenLine size={14} /> {type}
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-auto shrink-0 pt-4 sm:mt-0 sm:pt-0">
          {aiReply && (
            /* Chat-style AI reply: what it saw, why it cannot use
               it, what to send instead. Manual entry is the user's
               explicit choice here, never forced open. */
            <div role="status" className="animate-toast-in mb-3 flex max-h-44 gap-3 overflow-y-auto rounded-[24px] bg-[var(--tile-lavender)] p-4 sm:mt-4">
              <span aria-hidden className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[var(--surface)] text-[var(--nav-add-ink)]">
                <Sparkles size={18} strokeWidth={2.4} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[15px] leading-snug font-semibold text-[var(--text)]">
                  {aiReply.message}
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {aiReply.attachment && (
                    <button type="button"
                      onClick={() => attachRef.current?.click()}
                      className="rounded-full bg-[var(--surface)] px-4 py-2 font-display text-sm font-extrabold text-[var(--text)] shadow-sm transition active:scale-95">
                      Use another photo
                    </button>
                  )}
                  <button type="button"
                    onClick={() => {
                      const reply = aiReply;
                      dismissAiReply();
                      onDraft({
                        ...blankDraft("expense", currentUser.id),
                        note: reply.text,
                        newAttachments: reply.attachment ? [reply.attachment] : [],
                      });
                    }}
                    className="rounded-full bg-[var(--ink-card)] px-4 py-2 font-display text-sm font-extrabold text-[var(--on-ink)] transition active:scale-95">
                    Add manually
                  </button>
                </div>
              </div>
              {aiReply.previewUrl && (
                <img src={aiReply.previewUrl} alt="Photo you sent"
                  className="h-14 w-14 shrink-0 rounded-2xl object-cover ring-1 ring-[var(--border)]" />
              )}
              <button type="button" aria-label="Dismiss reply"
                onClick={dismissAiReply}
                className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-[var(--dim)] transition active:scale-95">
                <X size={16} strokeWidth={2.6} />
              </button>
            </div>
          )}
          {error && <p role="alert" className="animate-error-in mb-3 text-sm font-semibold text-[var(--danger)] sm:mt-4 sm:mb-0">{error}</p>}

          <div className="sm:mt-3 lg:mt-3">
            <div className="rounded-[24px] border border-[var(--field-border)] bg-[var(--surface)] p-3 shadow-sm transition-[border-color,box-shadow,transform] duration-300 focus-within:border-[var(--field-dark)] focus-within:shadow-[0_14px_36px_rgba(22,19,15,0.16)]">
              <textarea {...FIELDS.extractIntake.text}
                ref={composerRef}
                aria-label="Describe the transaction"
                placeholder="Describe it — amount, place, who was there"
                className="max-h-36 min-h-12 w-full resize-none bg-transparent px-2 pt-1 text-base text-[var(--text)] outline-none sm:min-h-20 lg:min-h-28"
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && text.trim()) {
                    e.preventDefault();
                    void extract({ text, image: null });
                  }
                }}
              />
              <div className="flex items-center gap-1">
                <input ref={photoRef} type="file" accept="image/*" className="hidden"
                  aria-label="Attach receipt photo"
                  onChange={(e) => void onPhoto(e.target.files?.[0])} />
                <button type="button" aria-label="Capture receipt"
                  onClick={() => captureRef.current?.click()}
                  className="grid h-10 w-10 place-items-center rounded-full text-[var(--dim)] transition hover:bg-[var(--surface-2)]">
                  <Camera size={20} />
                </button>
                <button type="button" aria-label="Attach receipt"
                  onClick={() => photoRef.current?.click()}
                  className="grid h-10 w-10 place-items-center rounded-full text-[var(--dim)] transition hover:bg-[var(--surface-2)]">
                  <Paperclip size={20} />
                </button>
                <button type="button" aria-label={listening ? "Stop voice" : "Transcribe voice"}
                  onClick={toggleVoice}
                  className={`grid h-10 w-10 place-items-center rounded-full transition ${
                    listening ? "bg-[var(--danger)] text-white" : "text-[var(--dim)] hover:bg-[var(--surface-2)]"
                  }`}>
                  {listening ? <Square size={18} /> : <Mic size={20} />}
                </button>
                <AsyncButton ariaLabel="Extract transaction"
                  disabled={!text.trim()} busy={busy}
                  onClick={() => void extract({ text, image: null })}
                  className="ml-auto grid h-11 w-11 place-items-center rounded-full bg-[var(--accent)] text-white transition disabled:opacity-30">
                  <ArrowUp size={20} strokeWidth={2.5} />
                </AsyncButton>
              </div>
            </div>
          </div>

          {/* Recent saves — tablet and desktop only, as in the
              previous version. Phone Intake is unchanged. */}
          <section aria-label="Recent saves" className="mt-8 hidden sm:block">
            <h2 className="font-display text-lg font-extrabold text-[var(--text)]">
              Recent saves
            </h2>
            {recentSaves.length === 0 ? (
              <p className="mt-2 text-sm font-semibold text-[var(--dim)]">
                No saves yet
              </p>
            ) : (
              <div className="mt-4 grid gap-3.5 sm:grid-cols-2">
                {recentSaves.map((txn, ri) => {
                  const category = state.categories.find(
                    (c) => c.id === txn.categoryIds[0],
                  );
                  const payer = userById(state.users, txn.paidById);
                  const preview = txn.attachments.find(
                      (a) => a.isDefault && a.mimeType.startsWith("image/"))
                    ?? txn.attachments.find(
                      (a) => a.mimeType.startsWith("image/"));
                  return (
                    <button key={txn.id} type="button"
                      onClick={() => onOpenInLedger(txn.date)}
                      aria-label={`Show ${txn.merchant || txn.type} ${fmt(txn.amountCents)} in Ledger`}
                      style={staggerStyle(ri)}
                      className="animate-row-in flex items-center gap-3 rounded-[20px] bg-[var(--surface)] px-4 py-4 text-left shadow-sm transition active:scale-[0.99]">
                      {preview ? (
                        <img src={preview.url} alt={cleanAttachmentName(preview.name, 0)}
                          className="h-10 w-10 shrink-0 rounded-2xl object-cover ring-1 ring-[var(--border)]" />
                      ) : (
                        <CategoryIcon icon={category?.icon ?? "tag"}
                          color={category?.color ?? "#6B7280"} size={40} />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-display text-[15px] font-extrabold text-[var(--text)]">
                          {txn.merchant || txn.type}
                        </span>
                        <span className="block truncate text-[13px] font-medium text-[var(--dim)]">
                          {[fmtDate(txn.date), payer?.name].filter(Boolean).join(" · ")}
                        </span>
                      </span>
                      <span className={`money shrink-0 font-display text-[15px] font-extrabold ${
                        txn.type === "income" ? "text-[var(--success)]" : "text-[var(--text)]"}`}>
                        {txn.type === "income" ? "+" : ""}{fmt(txn.amountCents)}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
            </div>
          </div>
        </>
      )}

      {/* Phone tab-bar clearance: tab bar height + safe area + a
          small gap, so the pinned text box sits right above it —
          always visible, never below the fold. */}
      <div aria-hidden className="shrink-0 pb-safe sm:hidden">
        <div className="h-[4.5rem]" />
      </div>

      {statementOpen && (
        <StatementSheet state={state} currentUser={currentUser}
          initialLines={statementInitial} initialFile={statementFile}
          onClose={() => setStatementOpen(false)}
          onImported={() => { setStatementOpen(false); onImported(); }} />
      )}
    </div>
  );
}

function StatementSheet({
  state, currentUser, onClose, onImported, initialLines = [], initialFile = null,
}: {
  state: State; currentUser: User; onClose: () => void; onImported: () => void;
  initialLines?: StatementLine[]; initialFile?: File | null;
}) {
  const [lines, setLines] = useState<StatementLine[]>(initialLines);
  const [paste, setPaste] = useState("");
  const [paidById, setPaidById] = useState<number | null>(currentUser.id);
  // No default payment method anywhere: starts blank, the
  // person selects it (same as every entry form).
  const [methodId, setMethodId] = useState<number | null>(null);
  const [result, setResult] = useState<{ text: string; warning: boolean }>({ text: "", warning: false });
  // Result notice auto-vanishes (15s), success or warning.
  useAutoVanish(result.text,
    () => setResult({ text: "", warning: false }));
  // Import outcome with the actual lines — stays on screen
  // until Close is clicked (never auto-dismisses).
  const [importResult, setImportResult] = useState<{
    saved: number; discarded: number; flagged: number;
    // One list, statement order, each line marked added/discarded.
    lines: Array<{
      date: string; merchant: string; amountCents: number;
      status: "added" | "discarded"; detail: string;
    }>;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const geminiRef = useRef<HTMLInputElement>(null);
  const readStarted = useRef(false);

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_STATEMENT_CSV_BYTES) {
      setResult({ text: "Statement is too large — the limit is 5 MB.", warning: true });
      return;
    }
    setLines(parseStatement(await file.text()));
    setResult({ text: "", warning: false });
  };

  // PDF/photo statement: Gemini reads the lines, same import flow.
  const onGeminiFile = async (file: File | undefined) => {
    if (!file) return;
    setReading(true);
    setResult({ text: "", warning: false });
    try {
      const { dataBase64, mimeType } = await fileToBase64(file);
      const { ok, lines: read, error } = await api.extractStatement({
        actorId: currentUser.id,
        file: { dataBase64, mimeType: mimeType || file.type },
      });
      if (ok && read.length > 0) {
        setLines(read);
        setResult({ text: `Gemini read ${read.length} lines — check, then import.`, warning: false });
      } else {
        setResult({ text: error || "Couldn't read that statement.", warning: true });
      }
    } catch {
      setResult({ text: "Couldn't read that statement — try the CSV instead.", warning: true });
    } finally {
      setReading(false);
    }
  };

  if (initialFile && !readStarted.current) {
    readStarted.current = true;
    void onGeminiFile(initialFile);
  }

  const importLines = async () => {
    setBusy(true);
    try {
      const outcome = await api.importStatement({
        actorId: currentUser.id, lines, paidById, paymentMethodId: methodId,
      });
      setResult({ text: "", warning: false });
      setImportResult(outcome);
      setLines([]);
      setPaste("");
    } catch {
      setResult({ text: "Import failed — try again.", warning: true });
    } finally {
      setBusy(false);
    }
  };

  // After an import, closing (Close button, sheet X, backdrop)
  // goes to the refreshed Ledger; before that it just closes.
  const closeSheet = () => {
    if (importResult) onImported();
    else onClose();
  };

  const lineRow = (
    key: string,
    line: {
      date: string; merchant: string; amountCents: number;
      status: "added" | "discarded"; detail: string;
    },
  ) => (
    <li key={key} className="flex items-baseline gap-2.5 py-2">
      <span className="w-[86px] shrink-0 text-[12px] font-semibold whitespace-nowrap opacity-70">
        {fmtDate(line.date)}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-semibold break-words">
          {line.merchant || "(no merchant)"}
        </span>
        {line.detail && (
          <span className="mt-0.5 block text-[12px] leading-snug break-words opacity-70">
            {line.detail}
          </span>
        )}
      </span>
      <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-extrabold whitespace-nowrap ${
        line.status === "added"
          ? "bg-[var(--tile-mint)] text-[var(--nav-config-ink)]"
          : "bg-[var(--flag-bg)] text-[var(--flag-text)]"
      }`}>
        {line.status === "added" ? "Added" : "Discarded"}
      </span>
      <span className="money w-[76px] shrink-0 text-right font-bold whitespace-nowrap">
        {line.amountCents < 0 ? "−" : "+"}{fmt(Math.abs(line.amountCents))}
      </span>
    </li>
  );

  // Parsed lines waiting to import — previewed beside the form
  // on desktop (below it on phone) so the import is never blind.
  const previewRow = (line: StatementLine, i: number) => (
    <li key={`preview-${i}`} className="flex items-baseline gap-2.5 py-2">
      <span className="w-[86px] shrink-0 text-[12px] font-semibold whitespace-nowrap text-[var(--dim)]">
        {fmtDate(line.date)}
      </span>
      <span className="min-w-0 flex-1 font-semibold break-words text-[var(--text)]">
        {line.merchant || "(no merchant)"}
      </span>
      <span className={`money w-[76px] shrink-0 text-right font-bold whitespace-nowrap ${
        line.amountCents < 0 ? "text-[var(--text)]" : "text-[var(--success)]"}`}>
        {line.amountCents < 0 ? "−" : "+"}{fmt(Math.abs(line.amountCents))}
      </span>
    </li>
  );

  return (
    // Desktop: extra-wide two-column panel — sources + fields on
    // the left, the lines preview / import result on the right,
    // so rows get full merchant names instead of truncating.
    // Phone/tablet keep the single stacked column.
    <Sheet title="Upload statement" onClose={closeSheet} xl>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:gap-7">
      <div className="space-y-[18px]">
        <input ref={fileRef} type="file" accept=".csv,.txt,text/csv,text/plain" className="hidden"
          aria-label="Statement file"
          onChange={(e) => void onFile(e.target.files?.[0])} />
        <input ref={geminiRef} type="file" accept=".pdf,image/*,application/pdf" className="hidden"
          aria-label="Statement PDF or photo"
          onChange={(e) => void onGeminiFile(e.target.files?.[0])} />
        <button type="button" onClick={() => geminiRef.current?.click()}
          disabled={reading}
          className="flex w-full items-center justify-center gap-2 rounded-full bg-[var(--field-dark)] py-3.5 font-display font-bold text-[var(--on-field-dark)] transition active:scale-[0.99] disabled:opacity-50">
          <Sparkles size={20} /> {reading ? "Gemini is reading…" : "PDF / photo statement — read with Gemini"}
        </button>
        <button type="button" onClick={() => fileRef.current?.click()}
          className="flex w-full items-center justify-center gap-2 rounded-full bg-[var(--field-subtle)] py-3.5 font-display font-bold text-[var(--field-label)] transition active:scale-[0.99]">
          <FileUp size={22} /> Choose CSV statement
        </button>
        <Field label="Or paste statement rows">
          <textarea aria-label="Paste statement rows" rows={4}
            className={`${textareaClass} resize-none font-mono`}
            value={paste}
            onChange={(e) => { setPaste(e.target.value); setLines(parseStatement(e.target.value)); }} />
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Paid by">
            <select aria-label="Statement paid by" className={inputClass} value={paidById ?? ""}
              onChange={(e) => setPaidById(e.target.value ? Number(e.target.value) : null)}>
              <option value=""></option>
              {splitPeople(state.users).filter((u) => u.active).map((u) => (
                <option key={u.id} value={u.id}>{u.name}</option>
              ))}
            </select>
          </Field>
          <Field label="Payment method">
            <select aria-label="Statement payment method" className={inputClass} value={methodId ?? ""}
              onChange={(e) => setMethodId(e.target.value ? Number(e.target.value) : null)}>
              <option value="">No method</option>
              {state.paymentMethods.filter((m) => m.active && m.reconcilable).map((m) => (
                <option key={m.id} value={m.id}>{m.label}{m.last4 ? ` ••${m.last4}` : ""}</option>
              ))}
            </select>
          </Field>
        </div>
        {result.text && (
          <ResultCard key={result.text} tone={result.warning ? "warning" : "success"}
            onClose={() => setResult({ text: "", warning: false })}>
            {result.text}
          </ResultCard>
        )}
      </div>

      <div className="min-w-0">
        {importResult ? (
          <ResultCard stay onClose={closeSheet}>
            <p className="font-display text-base font-extrabold">
              {importResult.saved} added to the Ledger
              {importResult.flagged > 0
                ? ` (${importResult.flagged} flagged for review)` : ""}
              {" · "}{importResult.discarded} discarded
            </p>
            <div className="mt-2 max-h-[46dvh] overflow-y-auto pr-1 lg:max-h-[58dvh]">
              <ul className="divide-y divide-black/5">
                {importResult.lines.map((line, i) =>
                  lineRow(`line-${i}`, line))}
              </ul>
            </div>
          </ResultCard>
        ) : lines.length > 0 ? (
          <div className="rounded-[20px] bg-[var(--surface-2)] p-4">
            <p role="status" key={lines.length}
              className="animate-pop-in font-display text-base font-extrabold text-[var(--text)]">
              {lines.length} lines found
            </p>
            <div className="mt-1 max-h-[38dvh] overflow-y-auto pr-1 lg:max-h-[52dvh]">
              <ul className="divide-y divide-[var(--border)]">
                {lines.map(previewRow)}
              </ul>
            </div>
          </div>
        ) : (
          <div aria-hidden
            className="hidden h-full min-h-64 place-items-center rounded-[20px] border-2 border-dashed border-[var(--border)] lg:grid">
            <span className="grid justify-items-center gap-2 text-[var(--dim)]">
              <List size={34} strokeWidth={1.8} />
              <span className="font-display text-sm font-bold">No lines yet</span>
            </span>
          </div>
        )}
      </div>

      <div className="lg:col-span-2">
        {importResult ? (
          <div className="flex justify-end">
            <button type="button" onClick={closeSheet}
              className={`${btnDarkClass} px-8`}>
              Close
            </button>
          </div>
        ) : (
          <FormFooter onCancel={onClose} onSubmit={() => void importLines()}
            disabled={lines.length === 0 || busy}
            submitLabel={`Import ${lines.length || ""} lines`} busy={busy} />
        )}
      </div>
      </div>
    </Sheet>
  );
}
