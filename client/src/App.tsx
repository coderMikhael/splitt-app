// Splitt shell: Login gate, then three screens (Intake / Ledger / Config),
// Admin inside Config for admins only. Identity comes from the auth seam
// (lib/auth.ts) — screens receive `currentUser`, never storage details.
// All state comes from one getState query; mutations invalidate it.
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { ChevronDown, ChevronLeft, LayoutGrid, LogOut, Settings, Sparkles } from "lucide-react";
import { api } from "./api";
import type { RowIconMode, State, Transaction } from "./lib/types";
import { duplicatePartners, flagMap, visibleFlags } from "./lib/flags";
import { baselineView, inPeriod, parseView, type LedgerView } from "./lib/ledgerView";
import { saveDraft } from "./lib/save";
import { signIn, signOut, useSession } from "./lib/auth";
import {
  biometricAvailability, biometricEnrolledUserId, biometricLabel,
  biometricLockMinutes, deviceSignInOffer, enrolBiometric,
  refreshDeviceCredential,
} from "./lib/biometric";
import { blankDraft, draftFromTransaction, TxnForm, type TxnDraft } from "./components/TxnForm";
import {
  Avatar, PAGE_FRAME, ResultCard, Sheet, btnDarkClass, btnSoftClass,
  useAutoVanish,
} from "./components/ui";
import { SkeletonBlock, screenVars, staggerStyle, useGlidePill } from "./components/motion";
import { Intake } from "./screens/Intake";
import { Ledger } from "./screens/Ledger";
import { Config } from "./screens/Config";
import { Admin } from "./screens/Admin";
import { TxnDetail } from "./screens/TxnDetail";
import { Login } from "./screens/Login";
import { SplittLogo } from "./components/Logo";

type Screen = "intake" | "ledger" | "config" | "admin";

export function App() {
  const queryClient = useQueryClient();
  const [screen, setScreen] = useState<Screen>("ledger");
  const [draft, setDraft] = useState<TxnDraft | null>(null);
  const [detail, setDetail] = useState<Transaction | null>(null);
  // Every notice auto-vanishes after 15s with the vanish
  // animation (useAutoVanish + ResultCard below).
  const [notice, setNoticeState] = useState<{
    text: string; success: boolean;
  } | null>(null);
  const setNotice = (text: string, success = false) =>
    setNoticeState(text ? { text, success } : null);
  const [noticeLeaving, setNoticeLeaving] = useState(false);
  // Biometric lock: a signed-in, enrolled device opens locked
  // until Passkey verifies (lib/biometric.ts).
  // A fresh password/code sign-in counts as unlocked, and
  // offers enrolment where this window/device supports it.
  const [unlocked, setUnlocked] = useState(false);
  // Last moment the person was active in the unlocked app; the
  // biometric app lock re-locks after the configured idle /
  // background time (Config → Sign-in, 15 min default).
  const lastActiveRef = useRef(Date.now());
  const [enrolOfferFor, setEnrolOfferFor] = useState<number | null>(null);
  const [enrolling, setEnrolling] = useState(false);
  const dismissNotice = () => {
    setNoticeLeaving(true);
    window.setTimeout(() => { setNoticeState(null); setNoticeLeaving(false); }, 230);
  };
  useAutoVanish(notice ? notice.text : "", dismissNotice);
  // Profile menu: tapping the identity pill opens Sign out below
  // it; tapping the pill again, or anywhere else, closes it.
  const [profileOpen, setProfileOpen] = useState(false);
  const profileRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!profileOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!profileRef.current?.contains(e.target as Node)) setProfileOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setProfileOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [profileOpen]);
  // Switching screens starts at the top of the new screen, never
  // wherever the previous screen happened to be scrolled to.
  useEffect(() => { window.scrollTo(0, 0); setProfileOpen(false); }, [screen]);
  // Ledger view lives here (memory only): filters/sort/grouping survive
  // switching screens, not a refresh — unless saved as the person's default.
  const [ledgerView, setLedgerView] = useState<LedgerView>(baselineView);
  const defaultLoadedFor = useRef<number | null>(null);
  // Home row icon (attachment image vs category icon): session choice
  // in memory, pinned as the person's default only on request.
  const [rowIconMode, setRowIconMode] = useState<RowIconMode>("attachment");
  // #4 Nav tab pill glide: shared hook — one pill glides and
  // stretches between Ledger/Add/Config, colour morphing with it.
  const navGlide = useGlidePill(
    screen === "admin" ? "config" : screen, "ledger|intake|config");
  // Screen-change direction from tab order (forward = from right).
  const prevScreenRef = useRef<Screen>("ledger");
  const screenOrder: Screen[] = ["ledger", "intake", "config", "admin"];
  const screenDir = Math.sign(
    screenOrder.indexOf(screen) - screenOrder.indexOf(prevScreenRef.current)) || 1;
  useEffect(() => { prevScreenRef.current = screen; }, [screen]);
  // App-wide no-jump rule: tapping a control must never scroll
  // the page/sheet (selecting a colour used to leap abruptly to
  // the Name input — card sheet, category picker, everywhere).
  // Three parts, all needed:
  // 1. Cancelling pointerdown stops the control taking tap-focus
  //    (the click still fires; keyboard focus is untouched).
  // 2. A field that is already focused is blurred: while it stays
  //    focused, iOS scrolls it back into view on the next reflow
  //    (picker closing, keyboard settling). Tapping a control
  //    ends typing, as in native apps — unless the control is
  //    part of the field itself (data-keep-focus: search clear,
  //    category suggestions), where typing continues.
  // 3. Every open sheet's scroll position is held through the
  //    tap's reflow, so even a browser-initiated scroll lands
  //    nowhere. A new touch/wheel cancels the hold at once, so
  //    the user's own scrolling is never fought.
  useEffect(() => {
    let guardFrame = 0;
    const cancelGuard = () => cancelAnimationFrame(guardFrame);
    const holdSheetScroll = () => {
      const held = Array.from(
        document.querySelectorAll<HTMLElement>("[data-sheet-scroll]"),
      )
        .map((scroller) => ({ scroller, top: scroller.scrollTop }));
      if (held.length === 0) return;
      const started = performance.now();
      const hold = () => {
        for (const { scroller, top } of held) {
          if (scroller.isConnected && Math.abs(scroller.scrollTop - top) > 1) {
            // Instant, not the scroller's smooth behaviour: the
            // content must not visibly glide back either.
            scroller.style.scrollBehavior = "auto";
            scroller.scrollTop = top;
            scroller.style.scrollBehavior = "";
          }
        }
        if (performance.now() - started < 600) {
          guardFrame = requestAnimationFrame(hold);
        }
      };
      guardFrame = requestAnimationFrame(hold);
    };
    const onPointerDown = (e: PointerEvent) => {
      cancelGuard();
      const target = e.target as HTMLElement | null;
      if (!target?.closest) return;
      if (target.closest("input, textarea, select, [contenteditable]")) return;
      const control = target.closest(
        'button, [role="button"], [role="tab"], [role="switch"], a',
      );
      if (!control) return;
      e.preventDefault();
      if (!control.closest("[data-keep-focus]")) {
        const active = document.activeElement as HTMLElement | null;
        if (active?.closest("input, textarea, select, [contenteditable]")) {
          active.blur();
        }
      }
      holdSheetScroll();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("touchmove", cancelGuard, { passive: true });
    document.addEventListener("wheel", cancelGuard, { passive: true });
    return () => {
      cancelGuard();
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("touchmove", cancelGuard);
      document.removeEventListener("wheel", cancelGuard);
    };
  }, []);
  const session = useSession();
  const stateQuery = useQuery({
    queryKey: ["state", session?.userId ?? null, session?.sessionId ?? null],
    queryFn: () => api.getState({
      actorId: session?.userId ?? null,
      sessionId: session?.sessionId ?? null,
    }),
  });
  const state = stateQuery.data;
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ["state"] });

  const flags = useMemo(
    () => (state ? flagMap(state.transactions) : new Map()),
    [state],
  );
  // Keep the open detail in sync with fresh data after edits.
  const liveDetail = detail && state
    ? state.transactions.find((t) => t.id === detail.id) ?? null
    : null;

  useEffect(() => {
    if (state?.sessionRevoked) signOut();
  }, [state?.sessionRevoked]);

  const currentUser = session && state
    ? state.users.find((u) => u.id === session.userId && u.active && u.hasAccount) ?? null
    : null;
  // Badge = the Review tab's count exactly (same period, same
  // visibility), so the two numbers can never disagree.
  const currentUserId = currentUser?.id ?? null;
  const currentUserIsDeveloper = currentUser?.role === "developer";
  const flaggedCount = useMemo(() => {
    if (currentUserId === null || !state) return 0;
    let count = 0;
    for (const t of state.transactions) {
      if (inPeriod(t, ledgerView.period)
        && visibleFlags(t, flags.get(t.id) ?? [], currentUserId,
          currentUserIsDeveloper).length > 0) {
        count += 1;
      }
    }
    return count;
  }, [state, flags, ledgerView.period, currentUserId, currentUserIsDeveloper]);

  // Load the saved default view once per signed-in person.
  useEffect(() => {
    if (!currentUser || !state) return;
    if (defaultLoadedFor.current === currentUser.id) return;
    defaultLoadedFor.current = currentUser.id;
    setLedgerView(parseView(state.ledgerDefault) ?? baselineView());
    setRowIconMode(state.rowIconMode);
  }, [currentUser, state]);

  // Biometric app lock: enrolled + unlocked, then idle or
  // backgrounded past the timeout → locked again, Passkey (or password/code) to get back in. Activity
  // (tap, key, scroll) pushes the deadline out; coming back
  // to the foreground checks it at once. An open entry form
  // defers the lock until it closes, so typed work is never
  // thrown away — the check then locks immediately.
  const enrolledHere = currentUser !== null
    && biometricEnrolledUserId() === currentUser.id;
  const draftOpen = draft !== null;
  useEffect(() => {
    if (!enrolledHere || !unlocked) return;
    let lastTouch = 0;
    const touch = () => {
      const now = Date.now();
      if (now - lastTouch < 5_000) return;
      lastTouch = now;
      lastActiveRef.current = now;
    };
    const check = () => {
      if (draftOpen) return;
      const limit = biometricLockMinutes() * 60_000;
      if (Date.now() - lastActiveRef.current >= limit) {
        setUnlocked(false);
        setProfileOpen(false);
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") check();
    };
    const timer = window.setInterval(check, 15_000);
    document.addEventListener("pointerdown", touch, { passive: true });
    document.addEventListener("keydown", touch);
    document.addEventListener("wheel", touch, { passive: true });
    document.addEventListener("touchmove", touch, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", check);
    check();
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("pointerdown", touch);
      document.removeEventListener("keydown", touch);
      document.removeEventListener("wheel", touch);
      document.removeEventListener("touchmove", touch);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", check);
    };
  }, [enrolledHere, unlocked, draftOpen]);

  const makeDefault = async (value: string) => {
    if (!currentUser) return;
    try {
      await api.saveLedgerDefault({ actorId: currentUser.id, value });
      refresh();
      setNotice(value ? "Saved as your default view." : "Default view cleared.", true);
    } catch {
      setNotice("Couldn't save the default view — try again.");
    }
  };

  const keepRowIconDefault = async () => {
    if (!currentUser) return;
    // Optimistic: the pin springs out the moment it's tapped, not
    // after the round-trip. A failed save puts it back.
    const previous = state?.rowIconMode;
    queryClient.setQueriesData<State>({ queryKey: ["state"] },
      (old) => (old ? { ...old, rowIconMode } : old));
    try {
      await api.saveRowIconMode({ actorId: currentUser.id, mode: rowIconMode });
      refresh();
    } catch {
      if (previous) {
        queryClient.setQueriesData<State>({ queryKey: ["state"] },
          (old) => (old ? { ...old, rowIconMode: previous } : old));
      }
      setNotice("Couldn't save — try again.");
    }
  };

  const setDefaultAttachment = async (txn: Transaction, attachmentId: number) => {
    if (!currentUser) throw new Error("Sign in first.");
    await api.setDefaultAttachment({
      actorId: currentUser.id, transactionId: txn.id, attachmentId,
    });
    refresh();
  };

  const save = useMutation({
    mutationFn: (draftToSave: TxnDraft) => {
      if (!currentUser) throw new Error("Sign in first.");
      return saveDraft(draftToSave, currentUser.id);
    },
    onSuccess: () => {
      setDraft(null);
      setScreen("ledger");
      refresh();
    },
    onError: (error) => setNotice(
      error instanceof Error && error.message
        ? error.message
        : "Couldn't save — check the form and try again.",
    ),
  });

  // Delete one line or many in ONE mutation. The lines leave
  // the list the moment delete is confirmed (optimistic cache
  // update), and the refresh runs only after every delete has
  // finished — firing one mutation per selected line meant
  // only the last one's refresh ran, and it could refetch
  // before the other deletes landed, leaving deleted lines
  // on screen until something else was clicked.
  const remove = useMutation({
    mutationFn: async (ids: number[]) => {
      if (!currentUser) throw new Error("Sign in first.");
      await Promise.all(ids.map((id) =>
        api.deleteTransaction({ actorId: currentUser.id, id })));
    },
    onMutate: async (ids) => {
      await queryClient.cancelQueries({ queryKey: ["state"] });
      const previous = queryClient.getQueriesData<State>({
        queryKey: ["state"],
      });
      queryClient.setQueriesData<State>({ queryKey: ["state"] },
        (old) => (old ? {
          ...old,
          transactions: old.transactions.filter((t) => !ids.includes(t.id)),
        } : old));
      if (detail && ids.includes(detail.id)) setDetail(null);
      if (draft?.id !== null && draft?.id !== undefined
        && ids.includes(draft.id)) setDraft(null);
      return { previous };
    },
    onSuccess: () => refresh(),
    onError: (_error, _ids, context) => {
      for (const [key, data] of context?.previous ?? []) {
        queryClient.setQueryData(key, data);
      }
      setNotice("Couldn't delete — try again.");
    },
  });

  const patchTxn = async (txn: Transaction, patch: Partial<TxnDraft>) => {
    if (!currentUser) return;
    try {
      await saveDraft({ ...draftFromTransaction(txn), ...patch }, currentUser.id);
      refresh();
    } catch (error) {
      setNotice(
        error instanceof Error && error.message
          ? error.message
          : "Couldn't update — open Edit and check the split.",
      );
    }
  };

  const attachToTxn = async (
    txn: Transaction,
    add: Array<{ name: string; mimeType: string; dataBase64: string }>,
    removeId: number | null,
  ) => {
    if (!currentUser) throw new Error("Sign in first.");
    await saveDraft({
      ...draftFromTransaction(txn),
      newAttachments: add,
      removeAttachmentIds: removeId !== null ? [removeId] : [],
    }, currentUser.id);
    refresh();
  };

  // Desktop table inline split edit: exact shares from the cells,
  // saved as a custom split. Errors propagate to the table.
  const saveSplit = async (
    txn: Transaction,
    splits: Array<{ userId: number; amountCents: number }>,
  ) => {
    if (!currentUser) throw new Error("Sign in first.");
    await saveDraft({
      ...draftFromTransaction(txn),
      splitMode: "custom",
      splitUserIds: splits.map((sp) => sp.userId),
      customSplits: Object.fromEntries(
        splits.map((sp) => [sp.userId, sp.amountCents])),
      lockedSplitIds: [],
    }, currentUser.id);
    refresh();
  };

  if (stateQuery.isPending) {
    // Skeleton handoff: placeholders in the Ledger's own shapes;
    // real content reveals through them, no hard swap, no fake delay.
    return (
      <div className="min-h-dvh bg-[var(--bg)]" role="status" aria-label="Loading Splitt">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        <div className={`${PAGE_FRAME} pt-10`} aria-hidden>
          <span className="animate-row-in block" style={staggerStyle(0)}><SkeletonBlock className="h-12 w-full rounded-full" /></span>
          <div className="mt-4 grid grid-cols-2 gap-3.5 lg:grid-cols-3">
            <SkeletonBlock className="col-span-2 h-40 lg:col-span-1" />
            <SkeletonBlock className="hidden h-40 lg:block" />
            <SkeletonBlock className="hidden h-40 lg:block" />
          </div>
          <span className="animate-row-in mt-4 block" style={staggerStyle(2)}><SkeletonBlock className="h-11 w-full rounded-full" /></span>
          <div className="mt-5 space-y-3">
            <SkeletonBlock className="h-24 w-full" />
            <SkeletonBlock className="h-24 w-full" />
            <SkeletonBlock className="h-24 w-full" />
          </div>
        </div>
      </div>
    );
  }
  if (stateQuery.error || !state) {
    return (
      <div className="grid min-h-dvh place-items-center bg-[var(--bg)] px-6 text-center">
        <div>
          <p className="font-display text-lg font-bold text-[var(--text)]">Couldn't load Splitt</p>
          <button type="button" onClick={() => void stateQuery.refetch()}
            className="mt-4 rounded-full bg-[var(--accent)] px-6 py-3 font-display font-bold text-[var(--on-accent)]">
            Retry
          </button>
        </div>
      </div>
    );
  }

  const handleSignIn = (userId: number, sessionId: string) => {
    lastActiveRef.current = Date.now();
    setUnlocked(true);
    signIn(userId, sessionId);
    // Offer Passkey setup after every sign-in
    // until this device is enrolled ("Not now" dismisses it
    // for that sign-in only — sign-ins are rare, and a
    // permanent decline left no way back except a Config
    // section that was itself hidden where setup is blocked).
    // Where this window blocks enrolment there is no offer to
    // make; Config → Sign-in says why instead.
    // A password/code sign-in restarts the 30-day passkey
    // window on an already-enrolled device; otherwise offer
    // enrolment where this window/device supports it.
    void refreshDeviceCredential(
      userId, state?.users.find((u) => u.id === userId)?.name ?? "",
    ).then((refreshed) => {
      if (refreshed) return;
      if (biometricEnrolledUserId() !== userId
        || !deviceSignInOffer()) {
        void biometricAvailability().then((availability) => {
          if (availability === "available") setEnrolOfferFor(userId);
        });
      }
    });
  };

  const locked = currentUser !== null && !unlocked
    && biometricEnrolledUserId() === currentUser.id;

  if (!currentUser || locked) {
    return (
      // Exact viewport height so Login centres on the visible page
      // instead of sitting low in a taller-than-screen box.
      <div className="flex h-dvh flex-col overflow-hidden bg-[var(--bg)]">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        <Login onSignIn={handleSignIn}
          lockedUser={locked && currentUser
            ? { id: currentUser.id, name: currentUser.name } : null}
          onUnlock={() => { lastActiveRef.current = Date.now(); setUnlocked(true); }}
          onUsePassword={() => {
            // Drop the stored session; password/code sign-in
            // creates a fresh one. Enrolment stays for next open.
            if (session) {
              void api.signOut({
                actorId: session.userId, sessionId: session.sessionId,
              }).catch(() => undefined);
            }
            signOut();
          }} />
      </div>
    );
  }

  // Bottom tab bar: Ledger · Add (AI) · Config, each tab in its
  // own colour (peach / lavender / mint, the tile pastels).
  const nav: Array<{
    screen: Screen; label: string; icon: typeof Sparkles;
    badge?: number; bg: string; blob: string; ink: string;
  }> = [
    {
      screen: "ledger", label: "Ledger", icon: LayoutGrid, badge: flaggedCount,
      bg: "var(--tile-peach)", blob: "var(--blob-peach)",
      ink: "var(--nav-ledger-ink)",
    },
    {
      screen: "intake", label: "Add", icon: Sparkles,
      bg: "var(--tile-lavender)", blob: "var(--blob-lavender)",
      ink: "var(--nav-add-ink)",
    },
    {
      screen: "config", label: "Config", icon: Settings,
      bg: "var(--tile-mint)", blob: "var(--blob-mint)",
      ink: "var(--nav-config-ink)",
    },
  ];
  const activeNav = nav.find(
    (item) => item.screen === (screen === "admin" ? "config" : screen),
  ) ?? nav[0];
  // Header title per screen; main tabs have no back pill (the
  // tab bar is the navigation). Admin is a Config sub-screen, so
  // it keeps its ‹ Config back pill above the title row.
  const screenTitle = screen === "ledger" ? "Ledger"
    : screen === "intake" ? "Add"
    : screen === "config" ? "Config" : "Admin";
  // Header and every screen share PAGE_FRAME, so the title,
  // identity pill and content edges never move between pages.

  const settleDraft = (fromId: number, toId: number, amountCents: number) => {
    const from = state.users.find((u) => u.id === fromId);
    const to = state.users.find((u) => u.id === toId);
    setDraft({
      ...blankDraft("transfer"),
      splitMode: "even",
      date: new Date().toISOString().slice(0, 10),
      merchant: `${from?.name ?? ""} → ${to?.name ?? ""}`,
      amountCents, paidById: fromId, splitUserIds: [toId],
    });
  };

  const handleSignOut = () => {
    setScreen("ledger"); setDetail(null); setDraft(null);
    setUnlocked(false); setEnrolOfferFor(null);
    defaultLoadedFor.current = null;
    setLedgerView(baselineView());
    setRowIconMode("attachment");
    if (session) {
      void api.signOut({
        actorId: session.userId, sessionId: session.sessionId,
      }).catch(() => undefined);
    }
    signOut();
  };

  return (
    // Add screen on phone: exact viewport height, no page scroll —
    // header fixed at top, Intake fills the rest and pins its text
    // box at the bottom above the tab bar. Other screens scroll.
    <div className={`relative isolate overflow-x-clip bg-[var(--bg)] lg:pl-52 ${
      screen === "intake"
        ? "min-h-dvh max-sm:flex max-sm:h-dvh max-sm:flex-col max-sm:overflow-hidden max-sm:overscroll-none"
        : "min-h-dvh"
    }`}>
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      {/* Pastel shapes morph with the screen (peach Ledger,
          lavender Add, mint Config) — caused by the tab switch. */}
      <span aria-hidden className="morph-blob -z-10 h-96 w-96 opacity-95 lg:h-[30rem] lg:w-[30rem]"
        style={{
          top: -190, left: -170,
          backgroundColor: activeNav?.blob,
          borderRadius: screen === "intake"
            ? "44% 56% 62% 38% / 55% 44% 56% 45%"
            : screen === "ledger"
              ? "58% 42% 45% 55% / 48% 58% 42% 52%"
              : "50% 50% 38% 62% / 62% 40% 60% 38%",
          transform: `rotate(${screen === "intake" ? 24 : screen === "config" ? -18 : 0}deg) scale(${screen === "intake" ? 1.12 : 1})`,
        }} />
      <span aria-hidden className="morph-blob -z-10 h-56 w-56 opacity-75"
        style={{
          top: 320, right: -110,
          backgroundColor: screen === "ledger" ? "var(--blob-lavender)"
            : screen === "intake" ? "var(--blob-butter)" : "var(--blob-peach)",
          borderRadius: screen === "config"
            ? "62% 38% 52% 48% / 44% 58% 42% 56%"
            : "46% 54% 58% 42% / 56% 46% 54% 44%",
          transform: `rotate(${screen === "config" ? 30 : -12}deg)`,
        }} />
      {/* One header pattern on every screen, from the shell so no
          screen repeats it: the screen title left, the black
          identity pill right on the same line — tapping it opens
          the Sign out menu below. No back pill on main tabs. */}
      <div className={`relative z-40 shrink-0 pt-4 ${PAGE_FRAME}`}>
        {screen === "admin" && (
          /* Sub-screens keep their back pill; main tabs don't. */
          <button type="button" onClick={() => setScreen("config")}
            aria-label="Back to Config"
            className="animate-pop-in mb-3 flex items-center gap-1 rounded-full bg-[var(--surface)] py-2 pr-5 pl-3 font-display text-[15px] font-extrabold text-[var(--text)] shadow-sm transition active:scale-95">
            <ChevronLeft size={18} strokeWidth={2.8} />
            Config
          </button>
        )}
        <div className="flex items-center justify-between gap-3">
        <h1 key={screen}
          className="animate-pop-in font-display truncate text-[32px] leading-[1.18] font-extrabold tracking-tight text-[var(--text)]">
          {screenTitle}
        </h1>
        <div ref={profileRef} className="relative">
          <button type="button" onClick={() => setProfileOpen((open) => !open)}
            aria-label={`Signed in as ${currentUser.name}`}
            aria-haspopup="menu" aria-expanded={profileOpen}
            className="flex items-center gap-2.5 rounded-full bg-[var(--ink-card)] py-2 pr-4 pl-2.5 font-display text-[15px] font-extrabold text-[var(--on-ink)] transition active:scale-95">
            <Avatar user={currentUser} size={28} />
            {currentUser.name}
            <ChevronDown size={16} strokeWidth={2.8} aria-hidden
              className={`transition-transform duration-300 ${profileOpen ? "rotate-180" : ""}`} />
          </button>
          {profileOpen && (
            <div role="menu" aria-label="Profile"
              className="animate-origin absolute top-full right-0 mt-2 rounded-2xl bg-[var(--surface)] p-1.5 shadow-lg">
              <button type="button" role="menuitem"
                onClick={() => { setProfileOpen(false); handleSignOut(); }}
                className="flex items-center gap-2.5 rounded-xl px-4 py-3 font-display text-[15px] font-extrabold whitespace-nowrap text-[var(--danger)] transition active:scale-95 active:bg-[var(--surface-2)]">
                <LogOut size={18} strokeWidth={2.6} />
                Sign out
              </button>
            </div>
          )}
        </div>
        </div>
      </div>
      {notice && (
        <div key={notice.text} className={`${PAGE_FRAME} mt-4 shrink-0 ${noticeLeaving ? "animate-toast-out" : ""}`}>
          <ResultCard tone={notice.success ? "success" : "warning"}
            onClose={dismissNotice}>
            {notice.text}
          </ResultCard>
        </div>
      )}

      <div key={screen} className={`animate-screen-in ${
        screen === "intake" ? "flex min-h-0 flex-1 flex-col" : ""}`}
        style={screenVars(screenDir)}>
      {screen === "intake" && (
        <Intake state={state} currentUser={currentUser} onDraft={setDraft}
          onImported={() => { refresh(); setScreen("ledger"); }}
          onOpenInLedger={(date) => {
            // Recent saves: show the entry in the Ledger at its
            // month, filters cleared — never a popup.
            setLedgerView((view) => ({
              ...view,
              period: date
                ? { kind: "month", month: date.slice(0, 7) }
                : { kind: "all" },
              pill: "all", flag: null, search: "",
              filters: baselineView().filters,
            }));
            setScreen("ledger");
          }} />
      )}
      {screen === "ledger" && (
        <Ledger state={state} currentUser={currentUser} flagsById={flags}
          onOpen={setDetail}
          view={ledgerView} onViewChange={setLedgerView}
          savedDefault={state.ledgerDefault}
          onMakeDefault={(value) => void makeDefault(value)}
          onSettle={settleDraft}
          onEdit={(txn) => setDraft(draftFromTransaction(txn))}
          onDelete={(txn) => remove.mutate([txn.id])}
          onDeleteMany={(txns) => remove.mutate(txns.map((t) => t.id))}
          onBulkCategory={async (txns, categoryId) => {
            try {
              await api.bulkSetCategory({
                actorId: currentUser.id,
                ids: txns.map((t) => t.id), categoryId,
              });
              refresh();
            } catch (error) {
              setNotice(error instanceof Error && error.message
                ? error.message : "Couldn't update — try again.");
            }
          }}
          onToggleReview={(txn) => void patchTxn(txn, { needsReview: !txn.needsReview })}
          onKeepDuplicate={(txn) => void patchTxn(txn, { duplicateOk: true })}
          onAttach={attachToTxn}
          onSetDefaultAttachment={setDefaultAttachment}
          rowIconMode={rowIconMode}
          savedRowIconMode={state.rowIconMode}
          onRowIconModeChange={setRowIconMode}
          onKeepRowIconDefault={() => void keepRowIconDefault()}
          onSaveSplit={saveSplit} />
      )}
      {screen === "config" && (
        <Config state={state} currentUser={currentUser} onChanged={refresh}
          onOpenAdmin={() => setScreen("admin")} />
      )}
      {screen === "admin" && (
        <Admin state={state} currentUser={currentUser} onChanged={refresh} />
      )}
      </div>

      {liveDetail && !draft && (
        <TxnDetail
          state={state} txn={liveDetail} currentUser={currentUser}
          flags={visibleFlags(liveDetail, flags.get(liveDetail.id) ?? [],
            currentUser.id, currentUser.role === "developer")}
          duplicates={duplicatePartners(state.transactions, liveDetail)}
          onClose={() => setDetail(null)}
          onEdit={(txn) => setDraft(draftFromTransaction(txn))}
          onDelete={(txn) => remove.mutate([txn.id])}
          onToggleReview={(txn) => void patchTxn(txn, { needsReview: !txn.needsReview })}
          onSettle={settleDraft}
          onKeepDuplicate={(txn) => void patchTxn(txn, { duplicateOk: true })}
          onAttach={attachToTxn}
          onSetDefaultAttachment={setDefaultAttachment}
        />
      )}

      {enrolOfferFor === currentUser.id && (
        <Sheet fit title={`Use ${biometricLabel()}?`}
          onClose={() => setEnrolOfferFor(null)}>
          <p className="pb-4 text-sm leading-snug font-semibold text-[var(--dim)]">
            Next time Splitt opens on this device, {biometricLabel()} unlocks
            it — no password. You can also set this up any time in
            Config → Sign-in.
          </p>
          <div className="flex items-center justify-end gap-2.5 pb-2">
            <button type="button" className={btnSoftClass}
              onClick={() => setEnrolOfferFor(null)}>
              Not now
            </button>
            <button type="button" className={btnDarkClass} disabled={enrolling}
              onClick={() => {
                setEnrolling(true);
                void enrolBiometric(currentUser.id, currentUser.name)
                  .then(() => {
                    setEnrolOfferFor(null);
                    setNotice(`${biometricLabel()} is on for this device.`, true);
                  })
                  .catch((error: unknown) => {
                    setEnrolOfferFor(null);
                    setNotice(error instanceof Error && error.message
                      ? error.message
                      : `${biometricLabel()} enrolment didn't finish.`);
                  })
                  .finally(() => setEnrolling(false));
              }}>
              Use {biometricLabel()}
            </button>
          </div>
        </Sheet>
      )}

      {draft && (
        <Sheet wide variant="fullscreen"
          title={draft.id === null
            ? `New ${draft.type}`
            : `Edit ${draft.merchant || draft.type}`}
          onClose={() => setDraft(null)}
        >
          <TxnForm
            state={state} initial={draft} saving={save.isPending}
            currentUserId={currentUser.id}
            onSave={(d) => save.mutate(d)}
            onCancel={() => setDraft(null)}
            onDelete={draft.id !== null ? () => remove.mutate([draft.id as number]) : undefined}
          />
        </Sheet>
      )}

      {/* Name Pill nav: on phone/tablet the selected tab expands
          into a glass pill (icon + name) while the others contract
          to icon only (theme.css .nav-tab). Desktop keeps the
          sidebar — every label visible, glide pill behind. */}
      <nav aria-label="Main"
        className="nav-bar fixed inset-x-0 bottom-0 z-30 border-t border-[var(--border)] bg-[var(--surface)] pb-safe lg:inset-y-0 lg:right-auto lg:left-0 lg:w-52 lg:border-t-0 lg:border-r lg:pb-0">
        <div ref={navGlide.wrapRef as React.RefObject<HTMLDivElement>} className="relative mx-auto flex h-[60px] w-full max-w-2xl items-center justify-center gap-1.5 px-3 lg:h-full lg:flex-col lg:items-stretch lg:justify-start lg:gap-2 lg:px-4 lg:pt-8">
          {navGlide.pill && (
            <span aria-hidden className="absolute rounded-2xl max-lg:hidden"
              style={navGlide.pillStyle({ backgroundColor: activeNav?.bg })} />
          )}
          <p className="hidden px-3 pb-7 lg:block">
            <SplittLogo className="text-[26px] leading-none" />
          </p>
          {nav.map(({ screen: target, label, icon: Icon, badge, bg, ink }) => {
            const active = screen === target || (target === "config" && screen === "admin");
            return (
              <button key={target} type="button" aria-label={label} aria-current={active}
                data-active={active}
                ref={navGlide.register(target)}
                onClick={() => setScreen(target)}
                style={{
                  color: active ? ink : "var(--dim)",
                  "--nav-bg": bg, "--nav-ink": ink,
                } as React.CSSProperties}
                className={`nav-tab relative z-10 flex h-11 shrink-0 items-center justify-center rounded-full px-4 font-display text-[15px] transition active:scale-95 lg:h-auto lg:flex-none lg:justify-start lg:gap-3.5 lg:rounded-2xl lg:px-4 lg:py-3.5 ${
                  active ? "font-extrabold" : "font-semibold"
                }`}>
                <span className="nav-tab-icon relative shrink-0" style={{ color: ink }}>
                  <span key={active ? "on" : "off"}
                    className={active ? "animate-icon-pop block" : "block"}>
                    <Icon size={22} strokeWidth={active ? 2.8 : 2.2} />
                  </span>
                  {badge !== undefined && badge > 0 && (
                    <span key={badge} className="animate-pop-in absolute -top-1.5 -right-3 grid h-5 min-w-5 place-items-center rounded-full bg-[var(--flag-border)] px-1 text-[11px] font-extrabold text-[#451a03]">
                      {badge}
                    </span>
                  )}
                </span>
                <span aria-hidden className="nav-tab-label">
                  <span>{label}</span>
                </span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
