import { useEffect, useMemo, useRef, useState } from "react";
import { useDialogFocus } from "../nav/useDialogFocus";
import type { InputApi } from "../listen/useInput";
import { muteNav } from "../nav/useGuitarNav";
import { noteName, useNoteKeys } from "./GuitarPad";
import { Glyph } from "./Glyph";
import { claimSpace, isSpaceKey, isTextEntryTarget } from "./keyboard";
import { useEarTrainer, type EarTrainer } from "../ear/useEarTrainer";
import {
  dirSymbol,
  hookFor,
  INTERVAL_DEFS,
  INTERVAL_STAGE_WINDOW,
  INTERVAL_STAGES,
  intervalContrastTip,
  intervalMasterySummary,
  midiLabel,
  parseIntervalConfusion,
  type IntervalDir,
} from "../ear/intervals";
import {
  CHORDS,
  FAMOUS,
  chordName,
  contrastTip,
  family,
  FAMILY_LABEL,
  KEY_NAMES,
  STAGE_WINDOW,
  TRACKS,
  type Family,
  type TrackId,
} from "../ear/theory";
import { MY_SONGS, matchFamous, songsFor, spotifyUrl, type MySong } from "../ear/library";
import "../ear/ear.css";

const FAMOUS_BY_ID = Object.fromEntries(FAMOUS.map((f) => [f.id, f]));
const FAMILIES: Family[] = ["tonic", "pre", "dominant", "colour"];
const DIR_OPTIONS: { id: IntervalDir; glyph: string; label: string }[] = [
  { id: "both", glyph: "↑↓", label: "Up & down" },
  { id: "up", glyph: "↑", label: "Up" },
  { id: "down", glyph: "↓", label: "Down" },
  { id: "harmonic", glyph: "‖", label: "Together" },
];
const INSTRUMENTS = [
  { id: "piano", label: "Felt piano" },
  { id: "keys", label: "Rhodes" },
  { id: "guitar", label: "Guitar" },
] as const;

export function EarView({ input }: { input: InputApi }) {
  const ear = useEarTrainer();
  const [drawer, setDrawer] = useState<"map" | "settings" | null>(null);
  useShortcuts(ear, drawer, () => setDrawer(null), () => setDrawer((d) => (d === "map" ? null : "map")));
  const held = useEarKeys(ear, input);
  useEffect(() => () => ear.stop(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const isIntervals = ear.mode === "intervals";
  const stageIdx = isIntervals ? ear.intervalProgress.stage : ear.progress.stage;
  const stageCount = isIntervals ? INTERVAL_STAGES.length : TRACKS[ear.track].stages.length;
  const stageName = isIntervals ? INTERVAL_STAGES[stageIdx]?.label ?? "" : TRACKS[ear.track].label;
  const instLabel = INSTRUMENTS.find((i) => i.id === ear.settings.instrument)?.label ?? "Piano";

  return (
    <main className={`ear-hud mode-${ear.mode} ${ear.playing ? "is-sounding" : ""}`}>
      {/* Top whisper rail */}
      <header className="ear-rail">
        <div className="ear-rail-start">
          <div className="ear-ghost-seg" role="group" aria-label="Ear exercise">
            <button type="button" className={ear.mode === "intervals" ? "is-on" : ""} onClick={() => ear.setMode("intervals")}>
              Intervals
            </button>
            <button type="button" className={ear.mode === "chords" ? "is-on" : ""} onClick={() => ear.setMode("chords")}>
              Chords
            </button>
            <button type="button" className={ear.mode === "names" ? "is-on" : ""} onClick={() => ear.setMode("names")}>
              Songs
            </button>
          </div>
          {!isIntervals ? (
            <div className="ear-ghost-seg is-compact" role="group" aria-label="Style">
              {(Object.keys(TRACKS) as TrackId[]).map((t) => (
                <button key={t} type="button" className={ear.track === t ? "is-on" : ""} onClick={() => ear.setTrack(t)}>
                  {t === "pop" ? "Pop" : "Jazz"}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        <div className="ear-rail-end">
          <span className="ear-hud-stat" title={`Best streak: ${ear.stats.best}`}>
            <Glyph name="spark" size={13} />
            <b>{ear.stats.streak}</b>
          </span>
          <button
            type="button"
            className={`ear-ghost-pill ${drawer === "map" ? "is-on" : ""}`}
            onClick={() => setDrawer((d) => (d === "map" ? null : "map"))}
            aria-expanded={drawer === "map"}
            title="Stages & mastery (M)"
          >
            <span className="ear-pill-step">{stageIdx + 1}/{stageCount}</span>
            <span>{stageName}</span>
          </button>
          <button
            type="button"
            className={`ear-ghost-pill ${drawer === "settings" ? "is-on" : ""}`}
            onClick={() => setDrawer((d) => (d === "settings" ? null : "settings"))}
            aria-expanded={drawer === "settings"}
            aria-label="Sound and settings"
            title="Sound & settings"
          >
            <Glyph name="gear" size={14} />
            <span className="ear-hide-sm">{instLabel}</span>
          </button>
        </div>
      </header>

      <EarKeys held={held} listening={input.status === "listening"} />

      {ear.unlocked !== null ? <UnlockToast ear={ear} /> : null}

      {/* Center landscape arena */}
      {ear.q.kind === "intervals" ? (
        <IntervalArena ear={ear} onOpenMap={() => setDrawer("map")} />
      ) : ear.q.kind === "chords" ? (
        <ChordArena ear={ear} onOpenMap={() => setDrawer("map")} />
      ) : (
        <NameArena ear={ear} onOpenMap={() => setDrawer("map")} />
      )}

      {/* On-demand HUD overlays */}
      {drawer === "map" ? <HudMapOverlay ear={ear} onClose={() => setDrawer(null)} /> : null}
      {drawer === "settings" ? <HudSettingsPopover ear={ear} onClose={() => setDrawer(null)} /> : null}
    </main>
  );
}

/* ---------- keyboard ---------- */

function useShortcuts(ear: EarTrainer, drawer: string | null, closeDrawer: () => void, toggleMap: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (!drawer && isSpaceKey(e)) {
        if (!claimSpace(e)) return;
        if (ear.playing) ear.stop();
        else ear.play(true);
        return;
      }
      if (isTextEntryTarget(e.target) || e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "Escape" && drawer) {
        e.preventDefault();
        closeDrawer();
        return;
      }
      if (e.key.toLowerCase() === "m") {
        e.preventDefault();
        toggleMap();
        return;
      }
      if (drawer) return;
      const q = ear.q;
      const done = q.kind === "chords" ? q.revealed : q.picked !== null;
      if (e.key === "Enter") {
        e.preventDefault();
        if (done) ear.next();
        else if (q.kind === "chords") ear.check();
      } else if (e.key === "Backspace") {
        ear.undo();
      } else if (e.key.toLowerCase() === "b") {
        ear.playBass();
      } else if (e.key.toLowerCase() === "h") {
        if (q.kind === "intervals") ear.playIntervalHarmonic();
        else ear.playHome();
      } else if (e.key.toLowerCase() === "r" && q.kind === "intervals") {
        ear.playHome();
      } else if (/^[1-9]$/.test(e.key)) {
        const i = Number(e.key) - 1;
        if (q.kind === "intervals" && ear.ivVocab[i]) ear.pickInterval(ear.ivVocab[i]);
        if (q.kind === "chords" && ear.vocab[i]) ear.choose(ear.vocab[i]);
        if (q.kind === "names" && q.choices[i]) ear.pickName(q.choices[i].id);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [ear, drawer, closeDrawer, toggleMap]);
}

/* ---------- guitar keys ---------- */

const EAR_KEYS = [
  { midi: 82, label: "play" }, // A♯5
  { midi: 83, label: "next" }, // B5
  { midi: 84, label: "dyad · bass" }, // C6
];

function useEarKeys(ear: EarTrainer, input: InputApi): number | null {
  useEffect(() => {
    if (ear.playing) return muteNav();
  }, [ear.playing]);
  return useNoteKeys(
    input,
    input.status === "listening" && !ear.playing,
    EAR_KEYS.map((k) => k.midi),
    (k) => {
      const q = ear.q;
      const done = q.kind === "chords" ? q.revealed : q.picked !== null;
      if (k === 0) ear.play(true);
      else if (k === 1) (done ? ear.next : ear.check)();
      else ear.playBass();
    },
  );
}

function EarKeys({ held, listening }: { held: number | null; listening: boolean }) {
  if (!listening) return null;
  return (
    <ul className="ear-keys" aria-label="guitar keys">
      {EAR_KEYS.map((k, i) => (
        <li key={k.midi} className={held === i ? "is-held" : ""}>
          <b>{noteName(k.midi)}</b> {k.label}
        </li>
      ))}
    </ul>
  );
}

/* ---------- interval center-stage arena ---------- */

function IntervalArena({ ear, onOpenMap }: { ear: EarTrainer; onOpenMap: () => void }) {
  const q = ear.q;
  const topMix = useMemo(() => {
    const entry = Object.entries(ear.intervalProgress.confusion).sort((a, b) => b[1] - a[1])[0];
    return entry ? parseIntervalConfusion(entry[0]) : null;
  }, [ear.intervalProgress.confusion]);
  if (q.kind !== "intervals") return null;
  const done = q.picked !== null;
  const ok = done && q.picked === q.interval;
  const def = INTERVAL_DEFS[q.interval];

  const recent = ear.intervalProgress.recent.slice(-INTERVAL_STAGE_WINDOW);
  const avg = recent.length ? recent.reduce((a, b) => a + b, 0) / recent.length : 0;
  const stageDone = ear.intervalProgress.stage >= INTERVAL_STAGES.length - 1;

  const firstLit = ear.cursor === 0 || ear.cursor === 2 || ear.cursor === 10 || ear.cursor === 12;
  const secondLit = ear.cursor === 1 || ear.cursor === 2 || ear.cursor === 11 || ear.cursor === 12;

  // Pitch vector geometry inside the center resonance orb
  const y1 = q.dir === "up" ? 66 : q.dir === "down" ? 36 : 62;
  const y2 = q.dir === "up" ? 34 : q.dir === "down" ? 66 : 38;
  const x1 = q.dir === "harmonic" ? 50 : 30;
  const x2 = q.dir === "harmonic" ? 50 : 70;

  return (
    <div className="ear-arena">
      {/* Left wing: direction & listening cues */}
      <aside className="ear-wing ear-wing-left" aria-label="Listening controls">
        <div className="ear-dir-stack" role="group" aria-label="Interval direction">
          {DIR_OPTIONS.map((d) => (
            <button
              key={d.id}
              type="button"
              className={`ear-wing-btn ${ear.settings.intervalDir === d.id ? "is-on" : ""}`}
              onClick={() => ear.setIntervalDir(d.id)}
              title={d.label}
            >
              <span className="ear-wing-glyph" aria-hidden="true">{d.glyph}</span>
              <span>{d.label}</span>
            </button>
          ))}
        </div>
        <div className="ear-wing-sep" aria-hidden="true" />
        <button type="button" className="ear-wing-btn" onClick={ear.playIntervalHarmonic} title="Hear both notes stacked together (H)">
          <span className="ear-wing-glyph" aria-hidden="true">‖</span>
          <span>Dyad</span>
          <kbd>H</kbd>
        </button>
        <button type="button" className="ear-wing-btn" onClick={ear.playHome} title="Hear starting note (R)">
          <span className="ear-wing-glyph" aria-hidden="true">◉</span>
          <span>Root</span>
          <kbd>R</kbd>
        </button>
      </aside>

      {/* Dead center: luminous resonance orb */}
      <section className="ear-center" aria-live="polite">
        <button
          type="button"
          className={`ear-orb ${ear.playing ? "is-playing" : ""} ${done ? (ok ? "is-right" : "is-wrong") : ""}`}
          onClick={() => (ear.playing ? ear.stop() : ear.play(true))}
          aria-label={ear.playing ? "Stop playback" : "Play interval"}
          title="Play / replay (Space)"
        >
          <span className="ear-orb-ripple" aria-hidden="true" />
          <span className="ear-orb-ripple is-late" aria-hidden="true" />
          <svg className="ear-orb-svg" viewBox="0 0 100 100" aria-hidden="true">
            <circle className="ear-orb-ring" cx="50" cy="50" r="46" />
            <circle className="ear-orb-inner" cx="50" cy="50" r="35" />
            {!done ? (
              <>
                <line className={`ear-vec-line ${ear.playing ? "is-lit" : ""}`} x1={x1} y1={y1} x2={x2} y2={y2} />
                <circle className={`ear-vec-dot ${firstLit ? "is-lit" : ""}`} cx={x1} cy={y1} r={firstLit ? 6 : 4.2} />
                <circle className={`ear-vec-dot ${secondLit ? "is-lit" : ""}`} cx={x2} cy={y2} r={secondLit ? 6.5 : 4.2} />
              </>
            ) : null}
          </svg>
          <span className="ear-orb-core">
            {done ? (
              <>
                <strong className="ear-orb-ans">{q.interval}</strong>
                <span className="ear-orb-notes">
                  {midiLabel(q.rootMidi)} {dirSymbol(q.dir)} {midiLabel(q.targetMidi)}
                </span>
              </>
            ) : (
              <span className="ear-orb-cue">
                {ear.playing ? "■" : dirSymbol(q.dir)}
              </span>
            )}
          </span>
        </button>

        {/* Minimal reveal whisper / action bar directly under the orb */}
        <div className="ear-whisper">
          {done ? (
            <>
              <p className={`ear-whisper-line ${ok ? "is-good" : "is-warn"}`}>
                {ok ? (
                  <>
                    <b>{def.name}</b> · {def.semitones} st · {hookFor(q.interval, q.dir)}
                  </>
                ) : (
                  <>
                    <b>{q.picked}</b> → was <b>{q.interval}</b> ({def.name}) · {intervalContrastTip(q.interval, q.picked!, q.dir)}
                  </>
                )}
              </p>
              <p className="ear-whisper-sub">{def.guitar} · {def.ratio}</p>
              <div className="ear-whisper-acts">
                {!ok ? (
                  <button
                    type="button"
                    className="ear-ghost-pill is-accent"
                    onClick={() => ear.contrastIntervals(q.interval, q.picked!, q.dir)}
                  >
                    ▶ {q.interval} vs {q.picked}
                  </button>
                ) : null}
                <button type="button" className="ear-next-pill" onClick={ear.next}>
                  Next <kbd>↵</kbd>
                </button>
              </div>
            </>
          ) : (
            <p className="ear-whisper-idle">
              <kbd>space</kbd> replay · <kbd>1–{Math.min(9, ear.ivVocab.length)}</kbd> answer
            </p>
          )}
        </div>
      </section>

      {/* Right wing: stage meter & top mix-up */}
      <aside className="ear-wing ear-wing-right" aria-label="Progress">
        <button type="button" className="ear-wing-meter" onClick={onOpenMap} title="Open stages & mastery (M)">
          <span className="ear-wing-kicker">
            {INTERVAL_STAGES[ear.intervalProgress.stage]?.label}
          </span>
          <span className="ear-wing-val">
            {stageDone ? "All 12" : recent.length ? `${Math.round(avg * 100)}%` : "0/10"}
          </span>
          {!stageDone ? (
            <span className="ear-hairline">
              <i style={{ width: `${Math.round((recent.length / INTERVAL_STAGE_WINDOW) * avg * 100)}%` }} />
              <b style={{ left: "85%" }} />
            </span>
          ) : null}
          <span className="ear-wing-sub">
            {stageDone ? "Stage 7/7" : `${recent.length}/${INTERVAL_STAGE_WINDOW} → 85%`}
          </span>
        </button>

        {topMix ? (
          <button
            type="button"
            className="ear-wing-btn is-mix"
            onClick={() => ear.contrastIntervals(topMix.actual, topMix.guess, topMix.dir)}
            title="Contrast your most common mix-up"
          >
            <span className="ear-wing-glyph" aria-hidden="true">▶</span>
            <span>{topMix.actual} · {topMix.guess} {dirSymbol(topMix.dir)}</span>
          </button>
        ) : null}
      </aside>

      {/* Bottom dock: translucent interval answer tiles */}
      <section className="ear-dock" aria-label={done ? "Tap any interval to audition" : "Choose interval"}>
        <div className={`ear-iv-grid count-${ear.ivVocab.length}`}>
          {ear.ivVocab.map((id, idx) => {
            const d = INTERVAL_DEFS[id];
            const m = intervalMasterySummary(id, ear.intervalProgress.mastery);
            const pct = m ? Math.round(m.score * 100) : 0;
            const state = !done
              ? ""
              : id === q.interval
                ? "is-right"
                : id === q.picked
                  ? "is-wrong"
                  : "is-dim";
            return (
              <button
                key={id}
                type="button"
                className={`ear-iv-tile ${state}`}
                data-ivfam={d.family}
                onClick={() => ear.pickInterval(id)}
                title={done ? `Hear ${d.name}` : `${d.name} (${d.semitones} st)`}
              >
                {idx < 9 && !done ? <kbd>{idx + 1}</kbd> : null}
                <strong>{id}</strong>
                <small>{d.short}</small>
                <span className="ear-tile-bar" aria-hidden="true">
                  <i style={{ width: `${m ? pct : 0}%` }} />
                </span>
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
}

/* ---------- chords center-stage arena ---------- */

function ChordArena({ ear, onOpenMap }: { ear: EarTrainer; onOpenMap: () => void }) {
  const q = ear.q;
  const revealed = q.kind === "chords" ? q.revealed : false;
  const chordIds = q.kind === "chords" ? q.ids : null;
  const match = useMemo(() => (revealed && chordIds ? matchFamous(chordIds) : null), [revealed, chordIds]);
  const matchSongs = useMemo(() => (match ? songsFor(match.famous.id) : []), [match]);
  if (q.kind !== "chords") return null;
  const ready = q.answers.every((a) => a !== null);
  const scored = q.ids.filter((_, i) => !q.given[i]);
  const right = q.ids.filter((id, i) => !q.given[i] && q.answers[i] === id).length;
  const misses = q.ids
    .map((id, i) => ({ id, guess: q.answers[i]!, i }))
    .filter((m) => q.revealed && !q.given[m.i] && m.guess !== m.id);
  const recent = ear.progress.recent.slice(-STAGE_WINDOW);
  const avg = recent.length ? recent.reduce((a, b) => a + b, 0) / recent.length : 0;
  const stages = TRACKS[ear.track].stages;

  return (
    <div className="ear-arena">
      <aside className="ear-wing ear-wing-left" aria-label="Listening controls">
        <button type="button" className="ear-wing-btn" onClick={() => ear.play(false)} title="Skip home cadence">
          <span className="ear-wing-glyph" aria-hidden="true">▶</span>
          <span>No cadence</span>
        </button>
        <button type="button" className="ear-wing-btn" onClick={ear.playBass} title="Bass line only (B)">
          <span className="ear-wing-glyph" aria-hidden="true">♪</span>
          <span>Bass</span>
          <kbd>B</kbd>
        </button>
        <button type="button" className="ear-wing-btn" onClick={ear.playHome} title="Home chord (H)">
          <span className="ear-wing-glyph" aria-hidden="true">◉</span>
          <span>Home</span>
          <kbd>H</kbd>
        </button>
      </aside>

      <section className="ear-center is-wide" aria-live="polite">
        <div className="ear-chord-stage">
          <button
            type="button"
            className={`ear-play-orb ${ear.playing ? "is-playing" : ""}`}
            onClick={() => (ear.playing ? ear.stop() : ear.play(true))}
            aria-label={ear.playing ? "Stop" : "Play progression"}
            title="Play / Stop (Space)"
          >
            <span>{ear.playing ? "■" : "▶"}</span>
          </button>

          <ol className="ear-slots">
            {q.ids.map((id, i) => {
              const a = q.answers[i];
              const state = q.given[i] ? "given" : !q.revealed ? (a ? "filled" : "empty") : a === id ? "right" : "wrong";
              return (
                <li
                  key={i}
                  className={`ear-slot is-${state} ${ear.cursor === i ? "is-sounding" : ""} ${ear.activeSlot === i ? "is-active" : ""}`}
                  data-family={q.revealed || q.given[i] ? family(id) : a ? family(a) : undefined}
                >
                  <button type="button" onClick={() => (q.revealed ? ear.audition(id) : ear.setSlot(i))} disabled={!q.revealed && (q.given[i] || !a)}>
                    <span className="ear-slot-n">{i + 1}</span>
                    {state === "wrong" ? <s className="ear-slot-guess">{a}</s> : null}
                    <span className="ear-slot-num">{q.revealed || q.given[i] ? id : a ?? "?"}</span>
                    {q.revealed || q.given[i] ? <span className="ear-slot-name">{chordName(id, q.keyPc)}</span> : null}
                  </button>
                </li>
              );
            })}
          </ol>
        </div>

        <div className="ear-whisper">
          {q.revealed ? (
            <>
              <p className={`ear-whisper-line ${right === scored.length ? "is-good" : "is-warn"}`}>
                <b>{right === scored.length ? "Clean." : `${right}/${scored.length}`}</b>
                {" · "}Key of {KEY_NAMES[q.keyPc]}
                {match ? <> · <b>{match.famous.name}</b></> : null}
              </p>
              {misses.length ? (
                <p className="ear-whisper-sub">{contrastTip(misses[0].id, misses[0].guess)}</p>
              ) : null}
              <div className="ear-whisper-acts">
                {misses.length ? (
                  <>
                    <button type="button" className="ear-ghost-pill" onClick={ear.playAnswer}>▶ Yours</button>
                    <button type="button" className="ear-ghost-pill" onClick={ear.playCorrect}>▶ Actual</button>
                    <button type="button" className="ear-ghost-pill is-accent" onClick={() => ear.contrast(misses[0].id, misses[0].guess)}>
                      ▶ {misses[0].id} vs {misses[0].guess}
                    </button>
                  </>
                ) : null}
                {matchSongs.slice(0, 1).map((s) => (
                  <button key={s.spotify} type="button" className="ear-ghost-pill" onClick={() => ear.playSong(s)}>
                    ▶ {s.title}
                  </button>
                ))}
                <button type="button" className="ear-next-pill" onClick={ear.next}>
                  Next <kbd>↵</kbd>
                </button>
              </div>
            </>
          ) : (
            <div className="ear-whisper-acts">
              <button type="button" className="ear-ghost-pill" onClick={ear.undo}>
                Undo <kbd>⌫</kbd>
              </button>
              <button type="button" className="ear-next-pill" onClick={ear.check} disabled={!ready}>
                Check <kbd>↵</kbd>
              </button>
            </div>
          )}
        </div>
      </section>

      <aside className="ear-wing ear-wing-right" aria-label="Progress">
        <button type="button" className="ear-wing-meter" onClick={onOpenMap} title="Open stages & mastery (M)">
          <span className="ear-wing-kicker">{TRACKS[ear.track].label}</span>
          <span className="ear-wing-val">
            {ear.progress.stage >= stages.length - 1 ? "Full" : recent.length ? `${Math.round(avg * 100)}%` : "0/10"}
          </span>
          {ear.progress.stage < stages.length - 1 ? (
            <span className="ear-hairline">
              <i style={{ width: `${Math.round((recent.length / STAGE_WINDOW) * avg * 100)}%` }} />
              <b style={{ left: "85%" }} />
            </span>
          ) : null}
          <span className="ear-wing-sub">Stage {ear.progress.stage + 1}/{stages.length}</span>
        </button>
      </aside>

      <section className="ear-dock" aria-label={q.revealed ? "Tap chord to audition" : "Choose chord"}>
        <Pad ear={ear} audition={q.revealed} />
      </section>
    </div>
  );
}

function Pad({ ear, audition = false }: { ear: EarTrainer; audition?: boolean }) {
  const byFamily = useMemo(() => {
    const groups = new Map<Family, { id: string; n: number }[]>();
    ear.vocab.forEach((id, n) => {
      const f = family(id);
      groups.set(f, [...(groups.get(f) ?? []), { id, n }]);
    });
    return FAMILIES.filter((f) => groups.has(f)).map((f) => ({ f, chords: groups.get(f)! }));
  }, [ear.vocab]);

  return (
    <div className={`ear-pad ${audition ? "is-audition" : ""}`}>
      {byFamily.map(({ f, chords }) => (
        <div key={f} className="ear-pad-group" data-family={f}>
          <span className="ear-pad-label">{FAMILY_LABEL[f]}</span>
          <div className="ear-pad-row">
            {chords.map(({ id, n }) => {
              const m = ear.progress.mastery[id];
              const pct = m ? Math.round(m.score * 100) : 0;
              return (
                <button key={id} type="button" className="ear-chord" data-family={f} onClick={() => ear.choose(id)} title={CHORDS[id].hear}>
                  <span>{id}</span>
                  {n < 9 && !audition ? <kbd>{n + 1}</kbd> : null}
                  <span className="ear-tile-bar" aria-hidden="true">
                    <i style={{ width: `${m ? pct : 0}%` }} />
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

/* ---------- named progressions center-stage arena ---------- */

function NameArena({ ear, onOpenMap }: { ear: EarTrainer; onOpenMap: () => void }) {
  const q = ear.q;
  const answerId = q.kind === "names" ? q.answer.id : null;
  const mySongs = useMemo(() => (answerId ? songsFor(answerId) : []), [answerId]);
  if (q.kind !== "names") return null;
  const done = q.picked !== null;
  const ok = q.picked === q.answer.id;

  return (
    <div className="ear-arena">
      <aside className="ear-wing ear-wing-left" aria-label="Listening controls">
        <button type="button" className="ear-wing-btn" onClick={() => ear.play(false)}>
          <span className="ear-wing-glyph" aria-hidden="true">▶</span>
          <span>No cadence</span>
        </button>
        <button type="button" className="ear-wing-btn" onClick={ear.playBass}>
          <span className="ear-wing-glyph" aria-hidden="true">♪</span>
          <span>Bass</span>
          <kbd>B</kbd>
        </button>
        <button type="button" className="ear-wing-btn" onClick={ear.playHome}>
          <span className="ear-wing-glyph" aria-hidden="true">◉</span>
          <span>Home</span>
          <kbd>H</kbd>
        </button>
      </aside>

      <section className="ear-center is-wide" aria-live="polite">
        <div className="ear-chord-stage">
          <button
            type="button"
            className={`ear-play-orb ${ear.playing ? "is-playing" : ""}`}
            onClick={() => (ear.playing ? ear.stop() : ear.play(true))}
            aria-label={ear.playing ? "Stop" : "Play progression"}
          >
            <span>{ear.playing ? "■" : "▶"}</span>
          </button>

          <ol className="ear-slots">
            {q.answer.numerals.map((id, i) => (
              <li key={i} className={`ear-slot ${done ? "is-given" : "is-empty"} ${ear.cursor === i ? "is-sounding" : ""}`} data-family={done ? family(id) : undefined}>
                <button type="button" disabled={!done} onClick={() => ear.audition(id)}>
                  <span className="ear-slot-n">{i + 1}</span>
                  <span className="ear-slot-num">{done ? id : "·"}</span>
                  {done ? <span className="ear-slot-name">{chordName(id, q.keyPc)}</span> : null}
                </button>
              </li>
            ))}
          </ol>
        </div>

        <div className="ear-whisper">
          {done ? (
            <>
              <p className={`ear-whisper-line ${ok ? "is-good" : "is-warn"}`}>
                <b>{ok ? q.answer.name : `Was ${q.answer.name}`}</b> · {KEY_NAMES[q.keyPc]}{q.answer.mode === "minor" ? "m" : ""}
              </p>
              <p className="ear-whisper-sub">{q.answer.why}</p>
              <div className="ear-whisper-acts">
                {mySongs.slice(0, 2).map((s) => (
                  <button key={s.spotify} type="button" className="ear-ghost-pill" onClick={() => ear.playSong(s)}>
                    ▶ {s.title} ({KEY_NAMES[s.keyPc]})
                  </button>
                ))}
                <button type="button" className="ear-next-pill" onClick={ear.next}>
                  Next <kbd>↵</kbd>
                </button>
              </div>
            </>
          ) : (
            <p className="ear-whisper-idle">
              {ear.stats.names.right}/{ear.stats.names.total} named · <kbd>space</kbd> replay · <kbd>1–{q.choices.length}</kbd> pick
            </p>
          )}
        </div>
      </section>

      <aside className="ear-wing ear-wing-right" aria-label="Progress">
        <button type="button" className="ear-wing-meter" onClick={onOpenMap}>
          <span className="ear-wing-kicker">Named</span>
          <span className="ear-wing-val">{ear.stats.names.right}/{ear.stats.names.total}</span>
          <span className="ear-wing-sub">Map & songs</span>
        </button>
      </aside>

      <section className="ear-dock" aria-label="Progression choices">
        <div className="ear-choices">
          {q.choices.map((f, n) => {
            const state = !done ? "" : f.id === q.answer.id ? "is-right" : f.id === q.picked ? "is-wrong" : "is-dim";
            return (
              <button key={f.id} type="button" className={`ear-choice ${state}`} onClick={() => ear.pickName(f.id)} disabled={done}>
                <kbd>{n + 1}</kbd>
                <span>{f.name}</span>
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
}

/* ---------- unlock toast ---------- */

function UnlockToast({ ear }: { ear: EarTrainer }) {
  const u = ear.unlocked;
  if (!u) return null;
  if (u.kind === "intervals") {
    const s = INTERVAL_STAGES[u.stage];
    return (
      <div className="ear-unlock-toast" role="status">
        <div>
          <span className="ear-unlock-tag">Stage {u.stage + 1} unlocked · {s.label}</span>
          <p>{s.add.length ? `New: ${s.add.join(" · ")} — ${s.note}` : s.note}</p>
        </div>
        <div className="ear-unlock-acts">
          {s.add.map((id) => (
            <button key={id} type="button" className="ear-ghost-pill" onClick={() => ear.auditionInterval(id, "up")}>
              ▶ {id}
            </button>
          ))}
          <button type="button" className="ear-ghost-pill is-accent" onClick={ear.dismissUnlock}>
            OK
          </button>
        </div>
      </div>
    );
  }
  const s = TRACKS[ear.track].stages[u.stage];
  return (
    <div className="ear-unlock-toast" role="status">
      <div>
        <span className="ear-unlock-tag">Stage {u.stage + 1} unlocked</span>
        <p>New: {s.add.join(" · ")} — {s.note}</p>
      </div>
      <div className="ear-unlock-acts">
        {s.add.map((id) => (
          <button key={id} type="button" className="ear-ghost-pill" onClick={() => ear.audition(id)}>
            ▶ {id}
          </button>
        ))}
        <button type="button" className="ear-ghost-pill is-accent" onClick={ear.dismissUnlock}>
          OK
        </button>
      </div>
    </div>
  );
}

/* ---------- ghostly HUD Map / Stages / Mastery overlay ---------- */

function HudMapOverlay({ ear, onClose }: { ear: EarTrainer; onClose: () => void }) {
  const panel = useRef<HTMLDivElement>(null);
  useDialogFocus(panel, true, onClose);
  const isIntervals = ear.mode === "intervals";
  const myGroups = useMemo(() => {
    const byProg = new Map<string, MySong[]>();
    for (const s of MY_SONGS) byProg.set(s.progression, [...(byProg.get(s.progression) ?? []), s]);
    return [...byProg.entries()].map(([id, songs]) => ({ f: FAMOUS_BY_ID[id], songs })).filter((g) => g.f);
  }, []);

  const intervalMixups = useMemo(
    () =>
      Object.entries(ear.intervalProgress.confusion)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4)
        .map(([k, n]) => ({ parsed: parseIntervalConfusion(k), n }))
        .filter((x): x is { parsed: NonNullable<ReturnType<typeof parseIntervalConfusion>>; n: number } => Boolean(x.parsed)),
    [ear.intervalProgress.confusion],
  );

  const chordMixups = useMemo(
    () =>
      Object.entries(ear.progress.confusion)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4)
        .map(([k, n]) => {
          const [actual, guess] = k.split(">");
          return { actual, guess, n };
        })
        .filter((c) => CHORDS[c.actual] && CHORDS[c.guess]),
    [ear.progress.confusion],
  );

  return (
    <div className="ear-overlay" ref={panel} tabIndex={-1} role="dialog" aria-label="Ear path and mastery" onClick={onClose}>
      <div className="ear-hud-sheet" onClick={(e) => e.stopPropagation()}>
        <header className="ear-sheet-head">
          <h3>{isIntervals ? "Interval path" : `Path · ${TRACKS[ear.track].label}`}</h3>
          <button type="button" className="ear-ghost-pill" onClick={onClose} aria-label="Close">
            <Glyph name="close" size={14} />
          </button>
        </header>

        {/* Stages tile grid */}
        <section className="ear-sheet-block">
          <p className="ear-sheet-kicker">Stages</p>
          <div className="ear-stage-grid">
            {isIntervals
              ? INTERVAL_STAGES.map((s, i) => {
                  const cur = ear.intervalProgress.stage;
                  return (
                    <button
                      key={s.label}
                      type="button"
                      className={`ear-stage-tile ${i < cur ? "is-done" : i === cur ? "is-current" : ""}`}
                      onClick={() => { ear.setStage(i); onClose(); }}
                      title={s.note}
                    >
                      <span className="ear-stage-num">{i + 1}</span>
                      <strong>{s.label}</strong>
                      <small>{s.add.length ? s.add.join(" ") : "All · ‖"}</small>
                    </button>
                  );
                })
              : TRACKS[ear.track].stages.map((s, i) => {
                  const cur = ear.progress.stage;
                  return (
                    <button
                      key={i}
                      type="button"
                      className={`ear-stage-tile ${i < cur ? "is-done" : i === cur ? "is-current" : ""}`}
                      onClick={() => { ear.setStage(i); onClose(); }}
                      title={s.note}
                    >
                      <span className="ear-stage-num">{i + 1}</span>
                      <strong>{i === 0 ? s.add.join(" ") : `+ ${s.add.join(" ")}`}</strong>
                    </button>
                  );
                })}
          </div>
        </section>

        {/* Mastery / Audition tile grid */}
        <section className="ear-sheet-block">
          <p className="ear-sheet-kicker">Audition &amp; mastery</p>
          <div className="ear-mastery-grid">
            {isIntervals
              ? ear.ivVocab.map((id) => {
                  const d = INTERVAL_DEFS[id];
                  const m = intervalMasterySummary(id, ear.intervalProgress.mastery);
                  const pct = m ? Math.round(m.score * 100) : 0;
                  return (
                    <button
                      key={id}
                      type="button"
                      className="ear-m-tile"
                      data-ivfam={d.family}
                      onClick={() => ear.auditionInterval(id)}
                      title={`${d.name} · ${d.upHook} / ${d.downHook}`}
                    >
                      <strong>{id}</strong>
                      <small>{m ? `${pct}%` : "new"}</small>
                      <span className="ear-tile-bar"><i style={{ width: `${m ? pct : 0}%` }} /></span>
                    </button>
                  );
                })
              : ear.vocab.map((id) => {
                  const m = ear.progress.mastery[id];
                  const pct = m ? Math.round(m.score * 100) : 0;
                  return (
                    <button
                      key={id}
                      type="button"
                      className="ear-m-tile"
                      data-family={family(id)}
                      onClick={() => ear.audition(id)}
                      title={CHORDS[id].hear}
                    >
                      <strong>{id}</strong>
                      <small>{m ? `${pct}%` : "new"}</small>
                      <span className="ear-tile-bar"><i style={{ width: `${m ? pct : 0}%` }} /></span>
                    </button>
                  );
                })}
          </div>
        </section>

        {/* Mix-ups */}
        {isIntervals && intervalMixups.length ? (
          <section className="ear-sheet-block">
            <p className="ear-sheet-kicker">Mix-ups</p>
            <div className="ear-mix-row">
              {intervalMixups.map(({ parsed, n }) => (
                <button
                  key={`${parsed.actual}:${parsed.dir}>${parsed.guess}`}
                  type="button"
                  className="ear-ghost-pill"
                  onClick={() => ear.contrastIntervals(parsed.actual, parsed.guess, parsed.dir)}
                >
                  ▶ {parsed.actual} vs {parsed.guess} {dirSymbol(parsed.dir)} <small>×{n}</small>
                </button>
              ))}
            </div>
          </section>
        ) : null}

        {!isIntervals && chordMixups.length ? (
          <section className="ear-sheet-block">
            <p className="ear-sheet-kicker">Mix-ups</p>
            <div className="ear-mix-row">
              {chordMixups.map((c) => (
                <button
                  key={`${c.actual}>${c.guess}`}
                  type="button"
                  className="ear-ghost-pill"
                  onClick={() => ear.contrast(c.actual, c.guess)}
                >
                  ▶ {c.actual} vs {c.guess} <small>×{c.n}</small>
                </button>
              ))}
            </div>
          </section>
        ) : null}

        {/* Your music in chords/songs mode */}
        {!isIntervals && myGroups.length ? (
          <section className="ear-sheet-block">
            <p className="ear-sheet-kicker">Your songs</p>
            <div className="ear-song-grid">
              {myGroups.flatMap(({ f, songs }) =>
                songs.slice(0, 2).map((s) => (
                  <div key={s.spotify} className="ear-song-chip">
                    <button type="button" onClick={() => ear.playSong(s)} title={`Play ${f.name} in ${KEY_NAMES[s.keyPc]}`}>
                      ▶
                    </button>
                    <a href={spotifyUrl(s.spotify)} target="_blank" rel="noreferrer">{s.title}</a>
                    <small>{f.numerals.slice(0, 4).join("–")}</small>
                  </div>
                )),
              )}
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}

/* ---------- compact ghostly Settings popover ---------- */

function HudSettingsPopover({ ear, onClose }: { ear: EarTrainer; onClose: () => void }) {
  const panel = useRef<HTMLDivElement>(null);
  useDialogFocus(panel, true, onClose);
  const s = ear.settings;
  return (
    <div className="ear-overlay is-popover" ref={panel} tabIndex={-1} role="dialog" aria-label="Ear audio settings" onClick={onClose}>
      <div className="ear-hud-sheet is-narrow" onClick={(e) => e.stopPropagation()}>
        <header className="ear-sheet-head">
          <h3>Sound &amp; pace</h3>
          <button type="button" className="ear-ghost-pill" onClick={onClose} aria-label="Close">
            <Glyph name="close" size={14} />
          </button>
        </header>

        <div className="ear-set-grid">
          <div className="ear-set-row">
            <span>Voice</span>
            <div className="ear-ghost-seg">
              {INSTRUMENTS.map((inst) => (
                <button
                  key={inst.id}
                  type="button"
                  className={s.instrument === inst.id ? "is-on" : ""}
                  onClick={() => ear.updateSettings({ instrument: inst.id })}
                >
                  {inst.label}
                </button>
              ))}
            </div>
          </div>

          <label className="ear-set-row">
            <span>Pace</span>
            <input
              type="range"
              min={0.7}
              max={2.4}
              step={0.1}
              value={s.pace}
              onChange={(e) => ear.updateSettings({ pace: Number(e.target.value) })}
            />
            <small>{s.pace.toFixed(1)}s</small>
          </label>

          {ear.mode === "chords" ? (
            <div className="ear-set-row">
              <span>Chords</span>
              <div className="ear-ghost-seg">
                {[3, 4, 5, 6].map((n) => (
                  <button key={n} type="button" className={s.length === n ? "is-on" : ""} onClick={() => ear.updateSettings({ length: n })}>
                    {n}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {ear.mode !== "intervals" ? (
            <label className="ear-set-row">
              <span>Key</span>
              <select
                value={s.randomKey ? "random" : String(s.fixedKey)}
                onChange={(e) =>
                  e.target.value === "random"
                    ? ear.updateSettings({ randomKey: true })
                    : ear.updateSettings({ randomKey: false, fixedKey: Number(e.target.value) })
                }
              >
                <option value="random">Random</option>
                {KEY_NAMES.map((k, i) => (
                  <option key={k} value={i}>{k}</option>
                ))}
              </select>
            </label>
          ) : null}
        </div>

        <div className="ear-set-foot">
          <button
            type="button"
            className="ear-ghost-pill is-danger"
            onClick={() => {
              if (window.confirm("Reset ear progress for this mode?")) {
                ear.reset();
                onClose();
              }
            }}
          >
            Reset progress
          </button>
        </div>
      </div>
    </div>
  );
}
