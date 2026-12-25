import { useEffect, useMemo, useRef, useState, type CSSProperties, type MutableRefObject } from "react";
import type { NoteResult } from "../core/contract";
import type { InputApi } from "../listen/useInput";
import { usePoolEmit } from "../pool/PoolRoom";
import type { Deck } from "../song/deck";
import { buildFreePlayInsights } from "../song/freeAnalysis";
import { DIVISION_LABEL, PATTERN_LABEL, type Division } from "../song/freeplay";
import { makeScale, parseChord, pretty, type Chord } from "../song/harmony";
import { today } from "../song/leitner";
import { initialLiveBoard } from "../song/liveFretboard";
import { playedSheet } from "../song/notation";
import { cardForLoop } from "../song/progression";
import { useFreePlay, type ClickMode, type FreeView } from "../song/useFreePlay";
import { GuitarToolsRoom } from "../tools/GuitarTools";
import { Ear } from "./Ear";
import { FreeFretboard, type FreeLabelMode } from "./FreeFretboard";
import { Glyph } from "./Glyph";
import { GuitarPad, SUMMON_HINT, useSummon, type PadRow } from "./GuitarPad";
import { isTextEntryTarget } from "./keyboard";
import { BeatPulse, PracticeAtmosphere } from "./PracticeAtmosphere";
import { Score } from "./Score";
import { type FreeEpisode } from "../song/freeSession";
import "../song/freeplay-room.css";

// Free play ("Drift"): pick up the guitar and play your own routine. The app catches the wind
// you're already riding — recognizing scales, patterns, foundations (spiders, string-skipping,
// shifts, enclosures), chord loops and custom exercises, visualizing your motion on the exact
// strings of the fretboard, running a toggleable metronome, recording every chapter to your
// skill tree & Practice Mode planner, and weaving subtle Kokoro whispers into natural phrase
// landings.

const C_MAJOR = makeScale(0, "major");
const NONE: NoteResult[] = [];
const MODE_LABEL: Record<ClickMode, string> = { follows: "follows me", steady: "steady", off: "off" };
const TIGHT = 0.12;
const NO_EPISODES: FreeEpisode[] = [];
const FALLBACK_BOARD = initialLiveBoard(5);
const pace = (p: { bpm: number; division: Division }) => `♩ ${p.bpm} · ${DIVISION_LABEL[p.division]}`;

/** What the click is doing, said as a state, not an order. */
function clickLine(v: FreeView): string {
  if (v.mode === "off") return "Click off";
  if (!v.on)
    return v.change === "off"
      ? "Waiting for steady notes"
      : v.change === "rest"
        ? "Click resting"
        : "Waiting for steady notes";
  if (v.change === "moved") return "Tempo matched";
  switch (v.mood) {
    case "locked":
      return v.change === "up" ? "Tempo up" : v.held && v.mode === "follows" ? `Holding ♩ ${v.bpm}` : "In the pocket";
    case "ahead":
      return "Leaning ahead";
    case "behind":
      return v.change === "down" ? `Tempo eased · ♩ ${v.bpm}` : "Leaning behind";
    case "loose":
      return "Finding the beat";
    default:
      return v.change === "on" ? "Click on" : v.change === "down" && v.held ? `Holding ♩ ${v.bpm}` : "";
  }
}

/** Where each of the last notes sat against the grid: a trail, the newest at the bottom. */
function Lane({ timing, alignment }: { timing: number[]; alignment: number }) {
  const w = 300;
  const h = 88;
  const row = (h - 24) / 28;
  return (
    <svg className="fp-lane" viewBox={`0 0 ${w} ${h}`} role="img" aria-label="where the last notes sat against the click">
      <rect className="fp-lane-zone" x={w / 2 - TIGHT * w} y="2" width={2 * TIGHT * w} height={h - 16} rx="6" />
      <line className="fp-lane-mid" x1={w / 2} x2={w / 2} y1="0" y2={h - 12} />
      {timing.map((d, i) => {
        const age = timing.length - 1 - i;
        return (
          <circle
            key={i}
            className={Math.abs(d - alignment) <= TIGHT ? "is-on" : "is-off"}
            cx={w / 2 + Math.max(-0.5, Math.min(0.5, d)) * w}
            cy={h - 18 - age * row}
            r={age === 0 ? 4.2 : 2.5}
            opacity={Math.max(0.12, 1 - age / 28)}
          />
        );
      })}
      <text x="6" y={h - 2}>earlier</text>
      <text x={w - 6} y={h - 2} textAnchor="end">later</text>
    </svg>
  );
}

/** The click's tempo over this visit, two bars a step; gaps where it stepped out. */
function Trace({ values }: { values: number[] }) {
  const on = values.filter((v) => v > 0);
  if (on.length < 3) return <span className="fp-trace" />;
  const w = 150;
  const h = 28;
  const lo = Math.min(...on) - 2;
  const hi = Math.max(...on) + 2;
  const x = (i: number) => 2 + (i * (w - 4)) / (values.length - 1);
  const y = (v: number) => h - 3 - ((v - lo) / (hi - lo)) * (h - 6);
  let pen = false;
  const d = values
    .map((v, i) => {
      if (v <= 0) {
        pen = false;
        return "";
      }
      const cmd = `${pen ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
      pen = true;
      return cmd;
    })
    .join(" ");
  const last = values.length - 1;
  return (
    <svg className="fp-trace" viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`the click's tempo so far, ${Math.min(...on)} to ${Math.max(...on)}`}>
      <path d={d} />
      {values[last] > 0 ? <circle cx={x(last)} cy={y(values[last])} r="2.6" /> : null}
    </svg>
  );
}

const fmtDuration = (secs: number) => {
  if (secs < 60) return `${Math.max(1, Math.round(secs))}s`;
  const m = Math.floor(secs / 60);
  const s = Math.round(secs % 60);
  return s >= 10 ? `${m}m ${s}s` : `${m}m`;
};

export function FreePlay({
  input,
  deck,
  onClose,
  onPractise,
  active = true,
  onChooseTune,
  onToolsChange,
  escape,
}: {
  input: InputApi;
  deck?: Deck;
  onClose(): void;
  onPractise(cardId: string): void;
  active?: boolean;
  onChooseTune?(): void;
  onToolsChange?(open: boolean): void;
  /** Escape goes to the host: this closes the guitar menu first, and says whether it did. */
  escape?: MutableRefObject<(() => boolean) | null>;
}) {
  const [pad, setPad] = useState<number | null>(null);
  const [tool, setTool] = useState<"tuner" | "metronome" | null>(null);
  const [labelMode, setLabelMode] = useState<FreeLabelMode>("both");
  const [showScore, setShowScore] = useState(false);
  const [showAnalysis, setShowAnalysis] = useState(false);

  useEffect(() => {
    onToolsChange?.(tool !== null);
    return () => onToolsChange?.(false);
  }, [tool, onToolsChange]);

  const padRef = useRef(pad);
  padRef.current = pad;
  useEffect(() => {
    if (!escape) return;
    escape.current = () => {
      if (padRef.current === null) return false;
      setPad(null);
      return true;
    };
    return () => { escape.current = null; };
  }, [escape]);

  const roomActive = active && tool === null;
  const fp = useFreePlay(input, roomActive && pad === null);
  const { view: v, nudge, cycleMode, toggleBand } = fp;
  const toggleClick = fp.toggleClick ?? cycleMode;
  const setClickMode = fp.setClickMode ?? (() => cycleMode());
  const tapTempo = fp.tapTempo;
  const toggleWhispers = fp.toggleWhispers;
  const pinWindow = fp.pinWindow;

  const ring = useSummon(input, roomActive && pad === null, () => setPad(0));
  const poolEmit = usePoolEmit();
  const lastRewardId = useRef<number>(0);

  // Forward micro-reward blooms into the Living Pool behind the glass
  useEffect(() => {
    const r = v.reward;
    if (!r || r.id === lastRewardId.current) return;
    lastRewardId.current = r.id;
    if (r.poolBloom) poolEmit({ kind: "bloom", strength: r.poolBloom, at: "focus" });
  }, [v.reward, poolEmit]);

  // Tactile keyboard shortcuts while playing (M = metronome, [ / ] = BPM, T = tap, W = whisper)
  useEffect(() => {
    if (!roomActive || pad !== null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTextEntryTarget(e.target)) return;
      if (e.key === "m" || e.key === "M") {
        e.preventDefault();
        toggleClick();
      } else if (e.key === "[") {
        e.preventDefault();
        nudge(-4);
      } else if (e.key === "]") {
        e.preventDefault();
        nudge(4);
      } else if ((e.key === "t" || e.key === "T") && tapTempo) {
        e.preventDefault();
        tapTempo();
      } else if ((e.key === "w" || e.key === "W") && toggleWhispers) {
        e.preventDefault();
        toggleWhispers();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [roomActive, pad, toggleClick, nudge, tapTempo, toggleWhispers]);

  const openTool = (next: "tuner" | "metronome") => {
    setPad(null);
    setTool(next);
  };

  const scale = v.key?.scale ?? null;
  const cls = v.classification ?? null;
  const board = v.board ?? FALLBACK_BOARD;
  const episodes = v.episodes ?? NO_EPISODES;
  const currentEpisode = v.currentEpisode ?? null;
  const whispersOn = v.whispersOn ?? true;

  // Match an attributed card in the active deck for instant one-click transition to Practice Mode
  const attributedCard = useMemo(() => {
    if (!deck) return undefined;
    if (cls?.cardId) {
      const exact = deck.cards.find((c) => c.id === cls.cardId);
      if (exact) return exact;
    }
    if (scale && v.pattern && v.pattern !== "melody") {
      const sc = deck.cards.find((c) => c.id === `scale:${scale.id}:${v.pattern}`);
      if (sc) return sc;
    }
    const loop = (v.loop ?? []).map((x) => parseChord(x)).filter((c): c is Chord => c !== null);
    return loop.length ? cardForLoop(deck, loop) ?? undefined : undefined;
  }, [deck, cls?.cardId, scale, v.pattern, v.loop]);

  const scaleId = scale?.id ?? "";
  const sheet = useMemo(() => {
    const { count, midis } = v.written;
    const perBar = 4 * v.division;
    const from = Math.max(0, Math.floor(Math.max(0, count - 1) / perBar) * perBar - perBar);
    const shown = Math.min(midis.length, count - from);
    return playedSheet(shown > 0 ? midis.slice(-shown) : [], scale ?? C_MAJOR, 1 / v.division);
  }, [v.written, v.division, scaleId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Combined live + historical analysis when the Drift Analysis drawer is open
  const sessionChapters = useMemo(() => {
    const list = [...episodes];
    if (currentEpisode && currentEpisode.notes >= 6) list.push(currentEpisode);
    return list;
  }, [episodes, currentEpisode]);

  const driftInsights = useMemo(() => {
    if (!showAnalysis) return null;
    return buildFreePlayInsights(today());
    // Reads the saved book, which grows whenever a chapter closes
  }, [showAnalysis, episodes]); // eslint-disable-line react-hooks/exhaustive-deps

  const visitZones = useMemo(() => {
    const z: [number, number, number, number] = [0, 0, 0, 0];
    for (const [k, n] of Object.entries(board.fretHits)) {
      const fret = Number(k.split(":")[1]);
      if (!Number.isFinite(fret)) continue;
      if (fret <= 3) z[0] += n;
      else if (fret <= 7) z[1] += n;
      else if (fret <= 11) z[2] += n;
      else z[3] += n;
    }
    const sum = z[0] + z[1] + z[2] + z[3] || 1;
    return [z[0] / sum, z[1] / sum, z[2] / sum, z[3] / sum] as const;
  }, [board.fretHits]);

  const pages: { rows: PadRow[]; fire: (() => void)[] }[] = [
    {
      rows: [
        { label: "Back to playing" },
        { label: "Slower, and stay there", value: v.on ? `♩ ${v.bpm}` : undefined },
        { label: "Faster" },
        { label: "Click", value: MODE_LABEL[v.mode] },
        { label: "Band", value: v.band ? "playing" : v.bandOn ? "waiting for steady playing" : "off" },
        { label: "Instruments & more" },
      ],
      fire: [() => setPad(null), () => nudge(-4), () => nudge(4), cycleMode, toggleBand, () => setPad(1)],
    },
    {
      rows: [
        { label: "Back" },
        { label: "Tuner" },
        { label: "Metronome" },
        { label: attributedCard ? `Practise ${attributedCard.title}` : "" },
        { label: onChooseTune ? "Choose tune" : "" },
        { label: "Leave free play" },
      ],
      fire: [
        () => setPad(0),
        () => openTool("tuner"),
        () => openTool("metronome"),
        () => attributedCard && onPractise(attributedCard.id),
        () => {
          setPad(null);
          onChooseTune?.();
        },
        () => setPad(2),
      ],
    },
    {
      rows: [{ label: "Keep playing" }, { label: "" }, { label: "" }, { label: "" }, { label: "" }, { label: "Confirm leave free play" }],
      fire: [() => setPad(null), () => undefined, () => undefined, () => undefined, () => undefined, onClose],
    },
  ];

  // Keep the detected Key steady as the main headline unless playing a chromatic spider, custom exercise, or chord loop
  const displayTitle =
    (cls?.kind === "technique" && !scale) || cls?.kind === "custom" || cls?.kind === "chords"
      ? cls.shortLabel
      : scale
        ? scale.name
        : cls?.shortLabel ?? "Free play";

  const facts = [
    cls?.kind === "scale" && v.pattern ? PATTERN_LABEL[v.pattern] : cls?.kind === "technique" ? "foundation" : cls?.kind === "chords" ? "chord loop" : v.pattern ? PATTERN_LABEL[v.pattern] : null,
    board.shape ? `${board.shape} shape` : null,
    v.on ? DIVISION_LABEL[v.division] : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const minutes = Math.floor(v.secs / 60);
  const arrived = v.count > 0 || v.on;
  const listening = input.status === "listening" && !input.paused;
  const flow = v.onGrid ?? (v.count > 4 ? 0.45 : undefined);
  const arc = v.on && v.mode === "follows" ? Math.min(1, v.rise.have / v.rise.need) : 0;

  if (tool !== null) {
    return (
      <div className="ss-free fp-room has-tools">
        <div className="fp-tools-overlay">
          <GuitarToolsRoom input={input} onClose={() => setTool(null)} initialTool={tool} initialBpm={v.bpm} />
        </div>
      </div>
    );
  }

  return (
    <div
      className={`ss-free fp-room ${arrived ? "has-playing" : "is-arriving"} ${pad !== null ? "has-menu" : ""} ${v.on ? "is-on" : ""} ${v.mood ? `is-${v.mood}` : ""} ${v.band ? "has-band" : ""} ${v.reward ? "has-reward" : ""}`}
    >
      <PracticeAtmosphere
        input={input}
        warmth={Math.min(1, v.secs / 160)}
        flow={flow}
        playing={roomActive && listening && pad === null && arrived}
        beat={v.beatSignal}
        bpm={v.bpm}
      />

      <header className="fp-heading" data-pool="calm">
        <div className="fp-heading-top">
          <div className="fp-title-block">
            {arrived ? (
              <p className="ss-kicker">
                Free play · Drift
                {cls?.cardId ? <span className="fp-attr-badge">attributed to tree</span> : null}
              </p>
            ) : null}
            <h1 className="ss-display">{displayTitle}</h1>
            {arrived && facts ? <p className="ss-sub">{facts}</p> : null}
          </div>

          <div className="fp-heading-actions">
            {arrived ? (
              <nav className="fp-view-tools" aria-label="Free play room panels">
                <button
                  type="button"
                  className={showScore ? "is-on" : ""}
                  onClick={() => setShowScore((x) => !x)}
                  aria-pressed={showScore}
                >
                  <Glyph name="reading" size={16} />
                  <span>Score</span>
                </button>
                <button
                  type="button"
                  className={showAnalysis ? "is-on" : ""}
                  onClick={() => setShowAnalysis((x) => !x)}
                  aria-pressed={showAnalysis}
                >
                  <Glyph name="progress" size={16} />
                  <span>Analysis{sessionChapters.length ? ` (${sessionChapters.length})` : ""}</span>
                </button>
              </nav>
            ) : null}
            <nav className="fp-instruments" aria-label="Guitar instruments">
              <button type="button" onClick={() => openTool("tuner")} aria-label="Open tuner">
                <Glyph name="tools" size={17} />
                <span>Tuner</span>
              </button>
              <button type="button" onClick={() => openTool("metronome")} aria-label="Open metronome">
                <Glyph name="free" size={17} />
                <span>Metronome</span>
              </button>
            </nav>
          </div>
        </div>

        {v.reward && v.reward.kind !== "whisper-note" ? (
          <div key={v.reward.id} className="fp-reward-toast" role="status" aria-live="polite">
            <span className="fp-reward-dot" aria-hidden="true" />
            <span>{v.reward.label}</span>
          </div>
        ) : null}
      </header>

      {arrived ? (
        <div className="fp-session">
          {/* Mind-hand-brain-heart live fretboard centerpiece */}
          <FreeFretboard
            board={board}
            scale={scale}
            beat={v.beatSignal}
            reward={v.reward ?? null}
            labelMode={labelMode}
            onLabelMode={setLabelMode}
            onPinWindow={(f) => pinWindow?.(f)}
          />

          {/* Direct, zero-friction toggleable metronome & atmosphere bar */}
          <div className="fp-metro-strip" data-pool="calm" role="group" aria-label="Free play metronome and sound controls">
            <button
              type="button"
              className={`fp-pill fp-pill-power ${v.mode !== "off" && v.on ? "is-live" : v.mode !== "off" ? "is-armed" : ""}`}
              onClick={toggleClick}
              aria-pressed={v.mode !== "off"}
              title="Toggle metronome (M)"
            >
              <i className={v.on ? "is-live" : ""} aria-hidden="true" />
              <span>{v.mode === "off" ? "Click off" : v.on ? `♩ ${v.bpm}` : `Click · ${MODE_LABEL[v.mode]}`}</span>
            </button>

            <div className="fp-seg-group" role="group" aria-label="Click mode">
              {(["follows", "steady", "off"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  className={v.mode === m ? "is-on" : ""}
                  onClick={() => setClickMode(m)}
                >
                  {m === "follows" ? "Follows" : m === "steady" ? "Steady" : "Off"}
                </button>
              ))}
            </div>

            <div className="fp-bpm-group" role="group" aria-label="Tempo nudge">
              <button type="button" onClick={() => nudge(-4)} aria-label="Slower by 4 BPM" title="Slower ([)">−4</button>
              <span className="fp-bpm-readout">♩ {v.bpm}</span>
              <button type="button" onClick={() => nudge(4)} aria-label="Faster by 4 BPM" title="Faster (])">+4</button>
              {tapTempo ? (
                <button type="button" className="fp-tap-btn" onClick={tapTempo} title="Tap tempo (T)">Tap</button>
              ) : null}
            </div>

            <button
              type="button"
              className={`fp-pill ${v.bandOn ? "is-armed" : ""} ${v.band ? "is-live" : ""}`}
              onClick={toggleBand}
              aria-pressed={v.bandOn}
            >
              <span>Band · {v.band ? "in" : v.bandOn ? "auto" : "off"}</span>
            </button>

            {toggleWhispers ? (
              <button
                type="button"
                className={`fp-pill ${whispersOn ? "is-armed" : ""}`}
                onClick={toggleWhispers}
                aria-pressed={whispersOn}
                title="Soft Kokoro whispers on landing notes (W)"
              >
                <span>Whisper · {whispersOn ? "on" : "off"}</span>
              </button>
            ) : null}
          </div>

          {/* Optional live notation strip */}
          {showScore && v.count > 2 ? (
            <div className="ss-score ss-score--free" data-pool="rock calm">
              <Score exercise={sheet} activeStep={-1} results={NONE} showFingering={false} />
            </div>
          ) : null}

          {/* Groove & Timing Deck */}
          <div className={`fp-deck ${v.onGrid === null ? "is-finding" : ""}`}>
            <div className="fp-side fp-timing" data-pool="calm">
              {v.onGrid !== null ? (
                <>
                  <p className="fp-overline">Pocket &amp; timing</p>
                  <Lane timing={v.timing} alignment={(v.alignment ?? 0) / (60000 / v.bpm / v.division)} />
                  <p className="fp-cap">
                    {Math.round(v.onGrid * 100)}% in pocket
                    {v.spread !== null ? ` · ±${Math.round(v.spread)} ms` : ""}
                    {v.alignment !== null ? ` · ${v.alignment >= 0 ? "+" : ""}${Math.round(v.alignment)} ms` : ""}
                  </p>
                </>
              ) : null}
            </div>

            <div className="fp-click">
              <BeatPulse beat={v.beatSignal} bpm={v.on ? v.bpm : undefined} onTempo={nudge} />
              <p className="fp-mood" aria-live="polite">{clickLine(v)}</p>
              {v.on && v.mode === "follows" ? (
                <div className="fp-settle" style={{ "--settle": arc } as CSSProperties} aria-label={v.held ? "tempo held" : "click follows your tempo"}>
                  <i />
                  <span>{v.held ? "tempo held" : "riding your tempo"}</span>
                </div>
              ) : null}
            </div>

            <div className="fp-side fp-session-stats" data-pool="calm">
              <p className="fp-overline">This drift</p>
              <dl className="fp-stats">
                {v.on ? <div><dd>{v.bars}</dd><dt>pocket bars</dt></div> : null}
                {v.best ? <div><dd>{v.best.bpm}</dd><dt>best · {DIVISION_LABEL[v.best.division]}</dt></div> : null}
                <div><dd>{v.count}</dd><dt>notes{minutes ? ` · ${minutes} min` : ""}</dt></div>
                {sessionChapters.length ? <div><dd>{sessionChapters.length}</dd><dt>chapters</dt></div> : null}
              </dl>
              {v.beaten || v.record ? (
                <p className="fp-cap">{v.beaten ? "a new personal best" : `record ${pace(v.record!)}`}</p>
              ) : null}
            </div>
          </div>

          {/* Captured exercise chapters strip */}
          {sessionChapters.length > 0 ? (
            <div className="fp-chapters" data-pool="calm" aria-label="Captured exercise chapters">
              <span className="fp-chapters-kicker">Recorded</span>
              <ol className="fp-chapters-list">
                {sessionChapters.map((ep, idx) => {
                  const isLive = currentEpisode && ep.uid === currentEpisode.uid;
                  return (
                    <li key={ep.uid || idx} className={isLive ? "is-live" : ""}>
                      <strong>{ep.label}</strong>
                      <span>
                        {fmtDuration(ep.secs)}
                        {ep.bpm > 0 ? ` · ♩ ${ep.bpm}` : ""}
                        {ep.onGrid !== null ? ` · ${Math.round(ep.onGrid * 100)}%` : ""}
                      </span>
                    </li>
                  );
                })}
              </ol>
            </div>
          ) : null}

          {/* Expandable Drift Analysis panel */}
          {showAnalysis ? (
            <section className="fp-analysis-panel" data-pool="rock calm" aria-label="Free play session analysis">
              <div className="fp-analysis-head">
                <div>
                  <p className="fp-overline">Session &amp; drift analysis</p>
                  <h3>Attributed to your skill tree &amp; Practice Mode</h3>
                </div>
                <button type="button" className="fp-analysis-close" onClick={() => setShowAnalysis(false)}>
                  Close
                </button>
              </div>
              <div className="fp-analysis-grid">
                <div>
                  <p className="fp-analysis-sub">This visit&apos;s neck distribution</p>
                  <div className="fp-zone-bars">
                    {(["0–3", "4–7", "8–11", "12+"] as const).map((z, i) => {
                      const pct = Math.round(visitZones[i] * 100);
                      return (
                        <div key={z} className="fp-zone-row">
                          <span>Frets {z}</span>
                          <div><i style={{ width: `${Math.max(pct > 0 ? 6 : 0, pct)}%` }} /></div>
                          <em>{pct}%</em>
                        </div>
                      );
                    })}
                  </div>
                </div>
                <div>
                  <p className="fp-analysis-sub">What this unlocks next</p>
                  {driftInsights?.recommendations.length ? (
                    <ul className="fp-rec-list">
                      {driftInsights.recommendations.slice(0, 3).map((rec, i) => (
                        <li key={i}>
                          <div>
                            <strong>{rec.title}</strong>
                            <small>{rec.reason}</small>
                          </div>
                          {rec.cardId && deck?.cards.some((c) => c.id === rec.cardId) ? (
                            <button type="button" onClick={() => onPractise(rec.cardId!)}>
                              Practise
                            </button>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="fp-cap">Keep drifting — once a few chapters settle, trouble spots and next rungs appear here and feed Practice Mode automatically.</p>
                  )}
                </div>
              </div>
            </section>
          ) : null}

          <div className="fp-under">
            <Trace values={v.trace} />
            {v.band ? (
              <ol className="fp-vamp is-in" aria-label="what the band is playing">
                {v.chords.map((c, i) => (
                  <li key={i} className={v.bar === i ? "is-now" : ""}>{c}</li>
                ))}
              </ol>
            ) : null}
            {v.loop || attributedCard ? (
              <p className="fp-offer">
                {v.loop ? v.loop.map(pretty).join(" · ") : ""}
                {attributedCard ? (
                  <>
                    {v.loop ? " · " : ""}
                    <button type="button" className="fp-inline-link" onClick={() => onPractise(attributedCard.id)}>
                      Practise {attributedCard.title} ↗
                    </button>
                  </>
                ) : null}
              </p>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="fp-invitation">
          <div className="fp-arrival-ear">
            <Ear input={input} size="big" ring={ring} />
          </div>
          <p className="fp-listening-label">
            <i className={listening ? "is-live" : ""} />
            {input.status === "starting" ? "Connecting…" : listening ? "Just play — the room catches your wind" : input.paused ? "Tap to resume" : "Connect guitar"}
          </p>
          <p className="fp-arrival-sub">
            Play any scale, spider, chord loop, or idea. Your fretboard lights on the right strings, chapters save to your tree, and Practice Mode learns from what you play.
          </p>
          <div className="fp-arrival-controls" data-nav-skip>
            <button type="button" className={`fp-pill ${v.mode !== "off" ? "is-armed" : ""}`} onClick={cycleMode}>
              <Glyph name="free" size={16} />
              <span>Click <b>{MODE_LABEL[v.mode]}</b></span>
            </button>
            <button type="button" className={`fp-pill ${v.bandOn ? "is-armed" : ""}`} onClick={toggleBand}>
              <Glyph name="harmony" size={16} />
              <span>Band <b>{v.bandOn ? "auto" : "off"}</b></span>
            </button>
            {toggleWhispers ? (
              <button type="button" className={`fp-pill ${whispersOn ? "is-armed" : ""}`} onClick={toggleWhispers}>
                <Glyph name="ear" size={16} />
                <span>Whisper <b>{whispersOn ? "on" : "off"}</b></span>
              </button>
            ) : null}
          </div>
          {input.error ? <p className="fp-input-error">{input.error}</p> : null}
        </div>
      )}

      <footer className="fp-room-foot" data-pool="calm">
        <div className="fp-input-anchor">
          {arrived ? (
            <>
              <Ear input={input} size="small" ring={ring} />
              <span>{listening ? "Listening" : "Reconnect"}</span>
            </>
          ) : null}
        </div>
        <div className="fp-menu-anchor">
          <button type="button" onClick={() => setPad(0)} aria-label="Open free play menu">
            <span className="fp-menu-note">D♯<span>5</span></span>
            Menu
            <span aria-hidden="true">↗</span>
          </button>
          <span>{SUMMON_HINT}</span>
        </div>
        <p className="fp-band-state">
          <i className={v.band ? "is-live" : ""} />
          Band {v.band ? "playing" : v.bandOn ? "listening" : "off"}
        </p>
      </footer>

      {roomActive && pad !== null ? (
        <GuitarPad
          input={input}
          title={pad === 1 ? "Instruments & more" : v.on ? `Free play · ♩ ${v.bpm}` : "Free play"}
          rows={pages[pad].rows}
          onFire={(i) => pages[pad].fire[i]()}
        />
      ) : null}
    </div>
  );
}
