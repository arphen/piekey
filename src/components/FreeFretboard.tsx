import { memo, useMemo } from "react";
import type { Scale } from "../song/harmony";
import {
  buildLiveFretNotes,
  FREE_FRET_COUNT,
  type LiveBoardState,
} from "../song/liveFretboard";
import type { BeatSignal } from "../song/pulse";
import type { MicroReward } from "../song/reward";
import { cagedShapes } from "../song/scaleShapes";

// Mind-hand-brain-heart fretboard visualization for Free Play.
// Shows the active scale constellation, the hand's exact string/fret window (breathing with the
// beat), a luminous wind-ribbon connecting the player's recent hand motion across strings, an
// instant active-note bloom, and a ghostly floating whisper echo above the landing fret when
// Kokoro softly speaks the note name.

export type FreeLabelMode = "names" | "degrees" | "both";

const STRING_NAMES = ["e", "B", "G", "D", "A", "E"];
const INLAYS = new Set([3, 5, 7, 9, 15]);
const DOUBLE_INLAYS = new Set([12]);

const WIDTH = 1000;
const NUT_X = 68;
const RIGHT_PAD = 16;
const BOARD_W = WIDTH - NUT_X - RIGHT_PAD;
const SPACING = 36;
const BOARD_TOP = 38;
const BOARD_BOTTOM = BOARD_TOP + SPACING * 5;
const HEIGHT = BOARD_BOTTOM + 44;
const RADIUS = 13;

const SCALE_FACTOR = 1 - Math.pow(2, -FREE_FRET_COUNT / 12);
const wireX = (fret: number) => NUT_X + ((1 - Math.pow(2, -fret / 12)) / SCALE_FACTOR) * BOARD_W;
const noteX = (fret: number) => (fret === 0 ? NUT_X - 24 : (wireX(fret - 1) + wireX(fret)) / 2);
const stringY = (s: number) => BOARD_TOP + s * SPACING;

export interface FreeFretboardProps {
  board: LiveBoardState;
  scale: Scale | null;
  beat: BeatSignal;
  reward: MicroReward | null;
  labelMode: FreeLabelMode;
  onLabelMode(mode: FreeLabelMode): void;
  onPinWindow(fret: number | null): void;
}

export const FreeFretboard = memo(function FreeFretboard({
  board,
  scale,
  beat,
  reward,
  labelMode,
  onLabelMode,
  onPinWindow,
}: FreeFretboardProps) {
  const { notes, position } = useMemo(
    () => buildLiveFretNotes(scale, board.windowP, FREE_FRET_COUNT),
    [scale, board.windowP],
  );
  const shapes = useMemo(() => (scale ? cagedShapes(scale) : []), [scale]);

  const windowRect = useMemo(() => {
    const x = position.from === 0 ? noteX(0) - RADIUS - 7 : wireX(position.from - 1);
    const right = wireX(Math.min(FREE_FRET_COUNT, position.to));
    return { x, w: Math.max(36, right - x) };
  }, [position]);

  // Keep only the last 5 spots so the neck stays clean and legible — zero neon spaghetti.
  const recentSpots = useMemo(
    () =>
      board.trail
        .slice(-5)
        .filter((t) => t.fret <= FREE_FRET_COUNT)
        .map((t) => ({ ...t, x: noteX(t.fret), y: stringY(t.string) })),
    [board.trail],
  );

  // Short, straight fading step links between the last 3 physical moves; skip giant glitch/overtone leaps.
  const stepLinks = useMemo(() => {
    const segs: { key: string; x1: number; y1: number; x2: number; y2: number; opacity: number }[] = [];
    const pts = recentSpots.slice(-4);
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      if (a.string === b.string && a.fret === b.fret) continue;
      if (Math.abs(a.fret - b.fret) > 5 || Math.abs(a.string - b.string) > 2) continue;
      const ratio = i / Math.max(1, pts.length - 1);
      segs.push({
        key: `${a.at}-${b.at}-${i}`,
        x1: a.x,
        y1: a.y,
        x2: b.x,
        y2: b.y,
        opacity: 0.1 + ratio * 0.34,
      });
    }
    return segs;
  }, [recentSpots]);

  const active = board.active && board.active.fret <= FREE_FRET_COUNT ? board.active : null;
  const whisperSpot = reward?.kind === "whisper-note" && reward.spot && reward.spot.fret <= FREE_FRET_COUNT ? reward : null;
  const beatClass = beat.active ? (beat.index === 0 ? "is-beat-one" : "is-beat") : "";

  const frets: number[] = [];
  for (let f = 1; f <= FREE_FRET_COUNT; f++) frets.push(f);

  return (
    <section className="fp-board-shell" data-pool="rock calm" data-pool-anchor="focus" aria-label="Live fretboard visualization">
      <div className="fp-board-bar">
        <div className="fp-pos-pills" role="group" aria-label="Fretboard hand position">
          <button
            type="button"
            className={board.pinnedP === null ? "is-on" : ""}
            onClick={() => onPinWindow(null)}
            title="Follow your hand automatically"
          >
            Auto{board.pinnedP === null && board.shape ? ` · ${board.shape}` : ""}
          </button>
          <button
            type="button"
            className={board.pinnedP === 0 ? "is-on" : ""}
            onClick={() => onPinWindow(board.pinnedP === 0 ? null : 0)}
            title="Pin open position (frets 0–4)"
          >
            Open
          </button>
          {shapes.map((sh) => {
            if (sh.p === null) return null;
            const pinned = board.pinnedP !== null && Math.abs(board.pinnedP - sh.p) <= 1;
            const inferred = board.pinnedP === null && board.shape === sh.id;
            return (
              <button
                key={sh.id}
                type="button"
                className={pinned ? "is-on" : inferred ? "is-inferred" : ""}
                onClick={() => onPinWindow(pinned ? null : sh.p)}
                title={`Pin ${sh.label} (fret ${sh.p})`}
              >
                {sh.id}
              </button>
            );
          })}
          <span className="fp-pos-hint">
            {board.pinnedP !== null ? `pinned frets ${position.from}–${position.to}` : `frets ${position.from}–${position.to} · click any fret to shift`}
          </span>
          {active?.source === "acoustic" ? (
            <span
              className="fp-heard-string"
              title={`Acoustically detected string (${Math.round((active.confidence ?? 0) * 100)}% confidence)`}
            >
              heard {STRING_NAMES[active.string]}·{active.fret === 0 ? "open" : active.fret}
            </span>
          ) : null}
        </div>

        <div className="fp-label-pills" role="group" aria-label="Fretboard note labels">
          {(["names", "both", "degrees"] as const).map((m) => (
            <button key={m} type="button" className={labelMode === m ? "is-on" : ""} onClick={() => onLabelMode(m)}>
              {m === "names" ? "Notes" : m === "both" ? "Both" : "Degrees"}
            </button>
          ))}
        </div>
      </div>

      <svg
        className={`fp-neck ${beatClass}`}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={active ? `Active note ${active.name} on ${STRING_NAMES[active.string]} string fret ${active.fret}` : "Guitar fretboard"}
      >
        <defs>
          <radialGradient id="fp-active-glow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="rgba(155, 255, 107, 0.52)" />
            <stop offset="55%" stopColor="rgba(56, 232, 198, 0.18)" />
            <stop offset="100%" stopColor="rgba(56, 232, 198, 0)" />
          </radialGradient>
        </defs>

        {/* Fretboard glass/ebony body */}
        <rect
          className="fp-neck-wood"
          x={wireX(0)}
          y={BOARD_TOP - 12}
          width={wireX(FREE_FRET_COUNT) - wireX(0)}
          height={BOARD_BOTTOM - BOARD_TOP + 24}
          rx={8}
        />

        {/* Breathing hand-position window synchronized with beat */}
        <rect
          key={`win-${beat.serial % 2}`}
          className={`fp-neck-window ${board.pinnedP !== null ? "is-pinned" : ""} ${beatClass}`}
          x={windowRect.x}
          y={BOARD_TOP - 18}
          width={windowRect.w}
          height={BOARD_BOTTOM - BOARD_TOP + 36}
          rx={12}
        />

        {/* Fret inlays */}
        {frets
          .filter((f) => INLAYS.has(f) || DOUBLE_INLAYS.has(f))
          .map((f) => {
            const x = noteX(f);
            const mid = (BOARD_TOP + BOARD_BOTTOM) / 2;
            return DOUBLE_INLAYS.has(f) ? (
              <g key={`in-${f}`} className="fp-neck-inlay">
                <circle cx={x} cy={stringY(1) + 18} r={4.5} />
                <circle cx={x} cy={stringY(3) + 18} r={4.5} />
              </g>
            ) : (
              <circle key={`in-${f}`} className="fp-neck-inlay" cx={x} cy={mid} r={4.5} />
            );
          })}

        {/* Fret wires */}
        {frets.map((f) => (
          <line key={`w-${f}`} className="fp-neck-wire" x1={wireX(f)} x2={wireX(f)} y1={BOARD_TOP - 12} y2={BOARD_BOTTOM + 12} />
        ))}

        {/* Nut */}
        <rect className="fp-neck-nut" x={wireX(0) - 3.5} y={BOARD_TOP - 12} width={7} height={BOARD_BOTTOM - BOARD_TOP + 24} rx={2} />

        {/* Strings */}
        {STRING_NAMES.map((name, s) => {
          const isActiveString = active?.string === s;
          return (
            <g key={name + s}>
              <line
                className={`fp-neck-string ${isActiveString ? "is-lit" : ""}`}
                x1={wireX(0)}
                x2={wireX(FREE_FRET_COUNT)}
                y1={stringY(s)}
                y2={stringY(s)}
                strokeWidth={1 + s * 0.36}
              />
              <text className={`fp-neck-sname ${isActiveString ? "is-lit" : ""}`} x={13} y={stringY(s) + 4}>
                {name}
              </text>
            </g>
          );
        })}

        {/* Clickable fret numbers so the guitarist can pin the exact hand position in one click */}
        {frets.map((f) => {
          const inWin = f >= position.from && f <= position.to;
          return (
            <g
              key={`fn-${f}`}
              className={`fp-neck-fnum ${inWin ? "is-in" : ""}`}
              role="button"
              tabIndex={0}
              aria-label={`Pin fretboard window at fret ${f}`}
              onClick={() => onPinWindow(f)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onPinWindow(f);
                }
              }}
            >
              <rect x={noteX(f) - 16} y={BOARD_BOTTOM + 16} width={32} height={24} rx={6} />
              <text x={noteX(f)} y={BOARD_BOTTOM + 32}>
                {f}
              </text>
            </g>
          );
        })}

        {/* Scale constellation: roots, guide tones (3/7), 5ths, and scale tones */}
        {notes.map((n) => {
          const x = noteX(n.fret);
          const y = stringY(n.string);
          const isRoot = n.role === "root";
          const isChord = n.role === "guideTone" || n.role === "chordTone";
          const r = isRoot ? RADIUS * 0.96 : isChord ? RADIUS * 0.86 : RADIUS * 0.72;
          const label = labelMode === "degrees" ? n.degree : n.name;
          return (
            <g
              key={`sc-${n.string}-${n.fret}`}
              className={`fp-constellation role-${n.role} ${n.inWindow ? "is-in" : "is-out"}`}
            >
              <circle cx={x} cy={y} r={r} />
              {n.inWindow ? (
                <text x={x} y={y + 3.8}>
                  {label}
                </text>
              ) : null}
            </g>
          );
        })}

        {/* Crisp, minimal fading step connectors (last 3 physical moves) + calm afterglow rings */}
        {stepLinks.map((seg) => (
          <line
            key={seg.key}
            className="fp-step-link"
            x1={seg.x1}
            y1={seg.y1}
            x2={seg.x2}
            y2={seg.y2}
            opacity={seg.opacity}
          />
        ))}
        {recentSpots.slice(0, -1).map((pt, idx) => {
          const ratio = (idx + 1) / Math.max(1, recentSpots.length);
          return (
            <circle
              key={`tr-${pt.at}-${idx}`}
              className="fp-trail-dot"
              cx={pt.x}
              cy={pt.y}
              r={RADIUS - 1.5}
              opacity={0.12 + ratio * 0.36}
            />
          );
        })}

        {/* Active ringing note bloom */}
        {active ? (
          <g key={`act-${active.at}`} className={`fp-active-spot ${active.inKey ? "is-in-key" : "is-chromatic"}`}>
            <circle className="fp-active-halo" cx={noteX(active.fret)} cy={stringY(active.string)} r={RADIUS * 2.5} fill="url(#fp-active-glow)" />
            <circle className="fp-active-ring" cx={noteX(active.fret)} cy={stringY(active.string)} r={RADIUS + 5} />
            <circle className="fp-active-core" cx={noteX(active.fret)} cy={stringY(active.string)} r={RADIUS} />
            <text className="fp-active-label" x={noteX(active.fret)} y={stringY(active.string) + 4.5}>
              {labelMode === "degrees" && active.degree ? active.degree : active.name}
            </text>
            {labelMode === "both" && active.degree ? (
              <g className="fp-active-deg-badge" transform={`translate(${noteX(active.fret) + RADIUS + 2}, ${stringY(active.string) - RADIUS + 2})`}>
                <rect x={-11} y={-8} width={22} height={16} rx={8} />
                <text x={0} y={3.5}>
                  {active.degree}
                </text>
              </g>
            ) : null}
          </g>
        ) : null}

        {/* Ghostly floating whisper echo directly above the landing fret when Kokoro speaks */}
        {whisperSpot && whisperSpot.spot ? (
          <g
            key={`wh-${whisperSpot.id}`}
            className="fp-whisper-echo"
            transform={`translate(${noteX(whisperSpot.spot.fret)}, ${Math.max(20, stringY(whisperSpot.spot.string) - RADIUS - 14)})`}
          >
            <circle className="fp-whisper-pulse" cx={0} cy={RADIUS + 14} r={RADIUS + 12} />
            <text x={0} y={0}>
              {whisperSpot.label}
            </text>
          </g>
        ) : null}
      </svg>
    </section>
  );
});
