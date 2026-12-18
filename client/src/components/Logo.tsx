// Splitt logo — one component, used everywhere the brand shows
// (login, desktop sidebar) so the mark never drifts between
// screens. Warm orange, never black, never violet: the wordmark
// in deep burnt orange with the signature small orange square at
// the leg of the last "t" on the baseline — like a full stop,
// but square. The square is sized in em so it scales with the
// type at any size. Clean system sans, not the rounded display
// face, so the mark reads refined rather than cartoonish.
// SplittMark is the compact tile version for tight spots.
//
// SplittScene is the login brand scene: a puppy and a kitten at
// a café table, each holding one torn half of the receipt —
// splitting, shared. It reacts to the form like the mascots in
// popular auth screens: idle (watching), cover (paws over eyes
// while a password/code is typed), peek (one eye out when the
// password is shown). The three frames share one composition,
// so Login crossfades between them in place.
import sceneIdle from "../assets/login-scene-idle.ts";
import sceneCover from "../assets/login-scene-cover.ts";
import scenePeek from "../assets/login-scene-peek.ts";

export function SplittLogo({
  className = "", tone = "ink",
}: {
  className?: string;
  /** "scene" pins the burnt-orange ink for type set over the
   *  login scene's cream arch, where the dark-mode ink token
   *  (pale peach) would wash out. */
  tone?: "ink" | "scene";
}) {
  return (
    <span
      role="img"
      aria-label="Splitt"
      className={`splitt-wordmark inline-flex items-baseline font-extrabold tracking-[-0.04em] select-none ${
        tone === "scene" ? "text-[#7a3410]" : "text-[var(--logo-ink)]"
      } ${className}`}
    >
      <span aria-hidden>Splitt</span>
      <span
        aria-hidden
        className="ml-[0.07em] inline-block h-[0.17em] w-[0.17em] shrink-0 rounded-[0.035em] bg-[var(--accent)]"
      />
    </span>
  );
}

export function SplittMark({ className = "h-11 w-11" }: { className?: string }) {
  return (
    <span
      role="img"
      aria-label="Splitt"
      className={`splitt-wordmark splitt-mark relative inline-grid shrink-0 place-items-center rounded-[28%] font-extrabold text-white select-none ${className}`}
    >
      <span aria-hidden className="text-[0.58em] leading-none tracking-[-0.04em]">
        S
      </span>
      <span
        aria-hidden
        className="absolute right-[16%] bottom-[16%] h-[0.16em] w-[0.16em] rounded-[0.03em] bg-[var(--logo-ink)]"
      />
    </span>
  );
}

export type MascotState = "idle" | "cover" | "peek";

const SCENE_FRAMES: Array<{ state: MascotState; src: string }> = [
  { state: "idle", src: sceneIdle },
  { state: "cover", src: sceneCover },
  { state: "peek", src: scenePeek },
];

/** The login scene, full-bleed: the caller sizes the box
 *  (desktop side panel, phone/tablet card header) and the art
 *  fills it edge to edge — never a picture inside a frame.
 *  Decorative; the wordmark over it carries the name. Frame
 *  crossfade + settle live in theme.css (.scene-frame). */
export function SplittScene({
  state = "idle", watching = false, className = "",
}: {
  state?: MascotState;
  /** Email field focused: the pair leans in a touch. */
  watching?: boolean;
  className?: string;
}) {
  return (
    <span aria-hidden
      className={`scene-art relative block overflow-hidden select-none ${className}`}>
      <span className="scene-lean absolute inset-0 block"
        data-watching={watching}>
        {SCENE_FRAMES.map((frame) => (
          <img key={frame.state} src={frame.src} alt="" draggable={false}
            data-active={frame.state === state}
            className="scene-frame absolute inset-0 h-full w-full object-cover object-[50%_68%]" />
        ))}
      </span>
    </span>
  );
}
