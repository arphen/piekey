import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Glyph } from "../components/Glyph";
import { InputBar } from "../components/InputBar";
import { claimSpace, isSpaceKey, isTextEntryTarget } from "../components/keyboard";
import { PracticeAtmosphere } from "../components/PracticeAtmosphere";
import type { InputApi } from "../listen/useInput";
import { PracticeWindowBoundary } from "../platform/PracticeWindowBoundary";
import { PoolRoom } from "../pool/PoolRoom";
import { useRoomRender } from "../pool/mode";
import { PitchHighway } from "./PitchHighway";
import { TOLERANCE_PRESETS, type SingTolerance } from "./scoring";
import { useSing } from "./useSing";
import type { VocalChannel, VocalGate } from "./vocalPitch";
import "../song/song.css";
import "../tools/tools.css";
import "./sing.css";

interface SingRoomProps {
  input: InputApi;
  onClose(): void;
  initialTuneId?: string | null;
}

/** Standalone SingStar-style Vocal Mode wrapped in Piekey's exclusive practice window & pool boundary. */
export function SingView(props: SingRoomProps) {
  return (
    <PracticeWindowBoundary onExit={props.onClose}>
      <PoolRoom input={props.input}>
        <SingRoom {...props} />
      </PoolRoom>
    </PracticeWindowBoundary>
  );
}

const CHANNELS: { id: VocalChannel; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "ch1", label: "Ch 1" },
  { id: "ch2", label: "Ch 2" },
];

const GATES: { id: VocalGate; label: string }[] = [
  { id: "low", label: "Sensitive" },
  { id: "normal", label: "Normal" },
  { id: "high", label: "Tight" },
];

const TOLERANCES: SingTolerance[] = ["relaxed", "standard", "strict"];

function formatBias(avgCents: number | null, stabilityCents: number | null): string {
  if (avgCents === null) return "Not enough pitched singing measured yet.";
  const stab = stabilityCents !== null ? ` (±${stabilityCents}¢ spread)` : "";
  if (Math.abs(avgCents) <= 7) return `Centered within ${avgCents >= 0 ? "+" : ""}${avgCents}¢${stab}`;
  if (avgCents < 0) return `Tended ${Math.abs(avgCents)}¢ flat${stab}`;
  return `Tended +${avgCents}¢ sharp${stab}`;
}

export function SingRoom({ input, onClose, initialTuneId }: SingRoomProps) {
  const sing = useSing(input, initialTuneId);
  const { effective: roomRender } = useRoomRender();
  const scoreInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  // Space toggles play/pause; R restarts; Esc closes
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTextEntryTarget(e.target)) return;
      if (isSpaceKey(e)) {
        claimSpace(e);
        if (sing.playing) sing.stop();
        else sing.play();
        return;
      }
      if (e.key === "r" || e.key === "R") {
        e.preventDefault();
        sing.restart();
      } else if (e.key === "Escape") {
        if (sing.summary) sing.dismissSummary();
        else onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sing, onClose]);

  const handleDropFiles = useCallback(
    (files: FileList | null) => {
      if (!files || !files.length) return;
      for (const file of [...files]) {
        if (/\.(gp|musicxml|xml|mxl)$/i.test(file.name)) {
          void sing.importScoreFile(file);
        } else if (/\.(mp3|wav|m4a|ogg|flac|aac|webm)$/i.test(file.name) || file.type.startsWith("audio/")) {
          void sing.loadBackingAudio(file);
        }
      }
    },
    [sing],
  );

  const bestRecord = sing.history[sing.selectedTuneId];
  const currentPhrase = sing.phrases[sing.hud.currentPhraseIndex] ?? null;
  const nextPhrase = sing.phrases[sing.hud.currentPhraseIndex + 1] ?? null;

  // Pitch alignment needle position (-50¢ .. +50¢ mapped to 0% .. 100%)
  const needleInfo = useMemo(() => {
    const err = sing.hud.centsError ?? (sing.hud.voiced ? sing.hud.liveCents : null);
    if (err === null) return { active: false, pct: 50, state: "idle" as const, text: "Sing a note…" };
    const clamped = Math.max(-75, Math.min(75, err));
    const pct = 50 + (clamped / 75) * 46;
    const abs = Math.abs(err);
    const state =
      sing.hud.centsError === null
        ? ("free" as const)
        : abs <= 24
          ? ("perfect" as const)
          : abs <= 48
            ? ("good" as const)
            : ("off" as const);
    const dir =
      sing.hud.centsError === null
        ? `${err >= 0 ? "+" : ""}${err}¢`
        : abs <= 24
          ? "LOCKED"
          : err < 0
            ? `${err}¢ flat`
            : `+${err}¢ sharp`;
    return { active: true, pct, state, text: dir };
  }, [sing.hud.centsError, sing.hud.liveCents, sing.hud.voiced]);

  const hasLongIntro = sing.firstVocalBeat >= 8;

  return (
    <section
      className={`ss sing-room room-${roomRender} ${sing.playing ? "is-playing" : ""} ${dragging ? "is-dragging" : ""}`}
      aria-label="Vocal Sing Mode"
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        handleDropFiles(e.dataTransfer.files);
      }}
    >
      <PracticeAtmosphere
        input={input}
        playing={sing.playing}
        warmth={sing.playing ? Math.min(1, sing.hud.accuracyPct / 100) : 0.2}
        flow={sing.playing ? Math.min(1, sing.hud.multiplier / 4) : 0}
        beat={sing.beat}
        bpm={sing.bpm}
      />

      {/* Hidden file pickers for GP/MusicXML and optional Audio Track */}
      <input
        ref={scoreInputRef}
        type="file"
        accept=".gp,.musicxml,.xml,.mxl"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void sing.importScoreFile(f);
          e.target.value = "";
        }}
      />
      <input
        ref={audioInputRef}
        type="file"
        accept="audio/*,.mp3,.wav,.m4a,.ogg,.flac"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void sing.loadBackingAudio(f);
          e.target.value = "";
        }}
      />

      <div className="sing-shell">
        {/* Top bar: Song, Part, Import, Backing Audio, Close */}
        <header className="sing-topbar" data-pool="calm">
          <div className="sing-song-controls">
            <span className="sing-badge">
              <Glyph name="mic" size={16} />
              <span>Sing</span>
            </span>

            <label className="sing-select-wrap">
              <span className="sr-only">Song</span>
              <select
                className="sing-select sing-song-select"
                aria-label="Choose song to sing"
                value={sing.selectedTuneId}
                onChange={(e) => sing.selectTune(e.target.value)}
              >
                {sing.tunes.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>

            {sing.parts.length > 1 ? (
              <label className="sing-select-wrap">
                <span className="sr-only">Track</span>
                <select
                  className="sing-select sing-part-select"
                  aria-label="Choose vocal or melody track"
                  value={sing.partId}
                  onChange={(e) => sing.selectPart(e.target.value)}
                >
                  {sing.parts.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.notes})
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            <button
              type="button"
              className="sing-btn"
              onClick={() => scoreInputRef.current?.click()}
              title="Import a Guitar Pro (.gp) or MusicXML file"
            >
              <Glyph name="plus" size={14} />
              <span>Import .gp / XML</span>
            </button>

            <button
              type="button"
              className={`sing-btn ${sing.backingAudio ? "is-accent" : ""}`}
              onClick={() => audioInputRef.current?.click()}
              title="Optional: load an MP3/WAV/M4A backing track to sing along with"
            >
              <Glyph name="volume" size={14} />
              <span>{sing.backingAudio ? "Swap audio" : "Backing audio"}</span>
            </button>
          </div>

          <div className="sing-top-right">
            {bestRecord ? (
              <span className="sing-best-pill" title={`Best accuracy ${bestRecord.bestAccuracy}% across ${bestRecord.attempts} takes`}>
                Best {bestRecord.bestScore.toLocaleString()} · {bestRecord.bestRank}
              </span>
            ) : null}
            <button type="button" className="sing-icon-btn" onClick={onClose} aria-label="Close Sing mode" title="Close (Esc)">
              <Glyph name="close" size={16} />
            </button>
          </div>
        </header>

        {sing.error ? (
          <div className="sing-error" role="alert">
            <span>{sing.error}</span>
          </div>
        ) : null}

        {/* Optional external audio sync bar */}
        {sing.backingAudio ? (
          <div className="sing-audio-bar" data-pool="calm">
            <span className="sing-audio-name" title={sing.backingAudio.name}>
              Track: <strong>{sing.backingAudio.name}</strong>
            </span>
            <div className="sing-offset-group">
              <span className="sing-mini-label">Sync</span>
              <button type="button" className="sing-chip" onClick={() => sing.setBackingOffsetMs(sing.backingOffsetMs - 100)}>-100ms</button>
              <button type="button" className="sing-chip" onClick={() => sing.setBackingOffsetMs(sing.backingOffsetMs - 25)}>-25ms</button>
              <span className="sing-mono">{sing.backingOffsetMs >= 0 ? `+${sing.backingOffsetMs}` : sing.backingOffsetMs} ms</span>
              <button type="button" className="sing-chip" onClick={() => sing.setBackingOffsetMs(sing.backingOffsetMs + 25)}>+25ms</button>
              <button type="button" className="sing-chip" onClick={() => sing.setBackingOffsetMs(sing.backingOffsetMs + 100)}>+100ms</button>
            </div>
            <label className="sing-vol-wrap">
              <span className="sing-mini-label">Vol</span>
              <input
                type="range"
                min={0}
                max={120}
                value={Math.round(sing.backingVolume * 100)}
                onChange={(e) => sing.setBackingVolume(Number(e.target.value) / 100)}
                aria-label="Backing audio volume"
              />
            </label>
            <button type="button" className="sing-chip" onClick={sing.clearBackingAudio} title="Return to built-in band">
              Remove
            </button>
          </div>
        ) : null}

        {/* Live SingStar Score, Pitch Alignment Meter & 2i2 Mic Strip */}
        <div className="sing-hud" data-pool="calm">
          <div className="sing-score-block">
            <div className="sing-score-main">
              <span className="sing-score-val">{sing.hud.score.toLocaleString()}</span>
              <span className="sing-score-max">/ 10,000</span>
            </div>
            <div className="sing-score-meta">
              <span className={`sing-mult ${sing.hud.multiplier > 1 ? "is-hot" : ""}`}>×{sing.hud.multiplier}</span>
              <span>{sing.hud.accuracyPct}% pitch</span>
              {sing.hud.streak > 0 ? <span className="sing-streak">{sing.hud.streak} streak</span> : null}
            </div>
          </div>

          <div className="sing-align-gauge" aria-label="Live pitch alignment">
            <div className="sing-align-notes">
              <span className="sing-align-you">
                <small>You</small>
                <strong>{sing.hud.liveNote ?? "—"}</strong>
              </span>
              <span className={`sing-align-status is-${needleInfo.state}`}>{needleInfo.text}</span>
              <span className="sing-align-target">
                <small>Target</small>
                <strong>{sing.hud.targetNote ?? "—"}</strong>
              </span>
            </div>
            <div className="sing-meter-track">
              <span className="sing-meter-label">♭</span>
              <div className="sing-meter-rail">
                <span className="sing-meter-zone" />
                <span className="sing-meter-center" />
                <span
                  className={`sing-meter-needle is-${needleInfo.state} ${needleInfo.active ? "is-active" : ""}`}
                  style={{ left: `${needleInfo.pct}%` }}
                />
              </div>
              <span className="sing-meter-label">♯</span>
            </div>
          </div>

          <div className="sing-mic-block">
            <div className="sing-mic-top">
              <InputBar input={input} />
            </div>
            <div className="sing-ch-row" role="group" aria-label="Audio interface input channel">
              {CHANNELS.map((ch) => (
                <button
                  key={ch.id}
                  type="button"
                  className={`sing-chip ${sing.prefs.channel === ch.id ? "is-on" : ""}`}
                  aria-pressed={sing.prefs.channel === ch.id}
                  onClick={() => sing.setChannel(ch.id)}
                  title={ch.id === "auto" ? "Listen to louder channel" : `Lock vocal mic to 2i2 ${ch.label}`}
                >
                  {ch.label}
                </button>
              ))}
              <div className="sing-dual-meters" title="Live 2i2 Channel 1 & Channel 2 levels">
                <span className="sing-ch-bar">
                  <i>1</i>
                  <b><em style={{ width: `${Math.round(sing.hud.ch1Level * 100)}%` }} /></b>
                </span>
                <span className="sing-ch-bar">
                  <i>2</i>
                  <b><em style={{ width: `${Math.round(sing.hud.ch2Level * 100)}%` }} /></b>
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Main SingStar Scrolling Pitch Highway */}
        <div className="sing-stage-card" data-pool="calm">
          <PitchHighway data={sing.highwayData} onSeekBeat={sing.seekBeat} />

          {/* Synchronized Lyric Teleprompter */}
          <div className="sing-lyrics-strip">
            <div className="sing-lyric-current">
              {currentPhrase?.text || (sing.phrases.length ? `Instrumental · Bar ${Math.floor(sing.startFromBeat / 4) + 1}` : "Drop a .gp or MusicXML file with vocals to begin")}
            </div>
            {nextPhrase?.text ? (
              <div className="sing-lyric-next">Next: {nextPhrase.text}</div>
            ) : null}
          </div>
        </div>

        {/* Interactive Section & Phrase Loop Map */}
        {sing.phrases.length > 0 ? (
          <div className="sing-map-bar" data-pool="calm">
            {sing.sections.length > 0 ? (
              <div className="sing-sections" role="group" aria-label="Jump or loop a song section">
                <span className="sing-mini-label">Sections</span>
                {sing.sections.map((sec, idx) => (
                  <button
                    key={`${sec.beat}-${idx}`}
                    type="button"
                    className={`sing-chip ${sing.loopRange?.label === sec.label ? "is-on" : ""}`}
                    onClick={() => sing.setLoopSection(idx)}
                  >
                    {sec.label}
                  </button>
                ))}
                {sing.loopRange ? (
                  <button type="button" className="sing-chip is-clear" onClick={sing.clearLoop}>
                    Clear loop
                  </button>
                ) : null}
              </div>
            ) : null}

            <div className="sing-phrase-strip" role="group" aria-label="Click any phrase to loop and practice">
              {sing.phrases.map((p) => {
                const res = sing.hud.phraseResults[p.index];
                const isCur = p.index === sing.hud.currentPhraseIndex && sing.playing;
                const isLooped = sing.loopRange?.label.startsWith(`Phrase ${p.index + 1} `);
                return (
                  <button
                    key={p.index}
                    type="button"
                    className={`sing-phrase-pip ${res ? `is-${res.verdict}` : ""} ${isCur ? "is-cur" : ""} ${isLooped ? "is-loop" : ""}`}
                    onClick={() => sing.setLoopPhrase(isLooped ? null : p.index)}
                    title={`${p.text || `Bars ${p.barStart}–${p.barEnd}`}${res ? ` · ${Math.round(res.accuracy * 100)}%` : ""} — click to loop`}
                    aria-label={`Loop phrase ${p.index + 1}: ${p.text || `bars ${p.barStart} to ${p.barEnd}`}`}
                  />
                );
              })}
            </div>
          </div>
        ) : null}

        {/* Transport & Vocal Practice Controls */}
        <footer className="sing-controls" data-pool="calm">
          <div className="sing-transport">
            <button
              type="button"
              className={`sing-play-btn ${sing.playing ? "is-playing" : ""}`}
              onClick={() => (sing.playing ? sing.stop() : sing.play())}
            >
              <Glyph name={sing.playing ? "close" : "play"} size={16} />
              <span>{sing.playing ? "Stop" : "Sing"}</span>
            </button>

            <button type="button" className="sing-btn" onClick={sing.restart} title="Restart (R)">
              Restart
            </button>

            {hasLongIntro ? (
              <button
                type="button"
                className="sing-btn"
                onClick={sing.jumpToVocals}
                title="Skip instrumental intro and start right before the first vocal phrase"
              >
                Skip intro
              </button>
            ) : null}

            {sing.loopRange ? (
              <span className="sing-loop-badge">
                <Glyph name="loop" size={13} />
                <span>{sing.loopRange.label}</span>
                <button type="button" onClick={sing.clearLoop} aria-label="Clear phrase loop">×</button>
              </span>
            ) : null}
          </div>

          <div className="sing-params">
            <div className="sing-stepper" title="Tempo (BPM)">
              <span className="sing-mini-label">BPM</span>
              <button type="button" className="sing-chip" onClick={() => sing.setBpm(sing.bpm - 5)} aria-label="Slower">−</button>
              <strong className="sing-mono">{sing.bpm}</strong>
              <button type="button" className="sing-chip" onClick={() => sing.setBpm(sing.bpm + 5)} aria-label="Faster">+</button>
            </div>

            <div className="sing-stepper" title="Transpose key / vocal range">
              <span className="sing-mini-label">Key</span>
              <button type="button" className="sing-chip" onClick={() => sing.setTranspose(sing.transpose - 12)} title="Down 1 octave">-8va</button>
              <button type="button" className="sing-chip" onClick={() => sing.setTranspose(sing.transpose - 1)} aria-label="Transpose down">−</button>
              <strong className="sing-mono">{sing.transpose === 0 ? "0 st" : `${sing.transpose > 0 ? "+" : ""}${sing.transpose} st`}</strong>
              <button type="button" className="sing-chip" onClick={() => sing.setTranspose(sing.transpose + 1)} aria-label="Transpose up">+</button>
              <button type="button" className="sing-chip" onClick={() => sing.setTranspose(sing.transpose + 12)} title="Up 1 octave">+8va</button>
            </div>

            <div className="sing-toggles">
              <button
                type="button"
                className={`sing-chip ${sing.prefs.guideVocal ? "is-on" : ""}`}
                aria-pressed={sing.prefs.guideVocal}
                onClick={() => sing.setGuideVocal(!sing.prefs.guideVocal)}
                title="Play the vocal melody as a guide while you learn"
              >
                Guide vocal
              </button>
              <button
                type="button"
                className={`sing-chip ${sing.prefs.band ? "is-on" : ""}`}
                aria-pressed={sing.prefs.band}
                onClick={() => sing.setBand(!sing.prefs.band)}
                title="Play backing chords, bass and pulse"
              >
                Band
              </button>
              <button
                type="button"
                className={`sing-chip ${sing.prefs.click ? "is-on" : ""}`}
                aria-pressed={sing.prefs.click}
                onClick={() => sing.setClick(!sing.prefs.click)}
              >
                Click
              </button>
              <button
                type="button"
                className={`sing-chip ${sing.prefs.countIn ? "is-on" : ""}`}
                aria-pressed={sing.prefs.countIn}
                onClick={() => sing.setCountIn(!sing.prefs.countIn)}
              >
                Count-in
              </button>
              <button
                type="button"
                className={`sing-chip ${sing.prefs.octaveFree ? "is-on" : ""}`}
                aria-pressed={sing.prefs.octaveFree}
                onClick={() => sing.setOctaveFree(!sing.prefs.octaveFree)}
                title="Score by pitch class even if you sing an octave higher or lower"
              >
                Octave-free
              </button>
            </div>

            <div className="sing-toggles" role="group" aria-label="Pitch scoring strictness">
              <span className="sing-mini-label">Judge</span>
              {TOLERANCES.map((tol) => (
                <button
                  key={tol}
                  type="button"
                  className={`sing-chip ${sing.prefs.tolerance === tol ? "is-on" : ""}`}
                  aria-pressed={sing.prefs.tolerance === tol}
                  onClick={() => sing.setTolerance(tol)}
                >
                  {TOLERANCE_PRESETS[tol].label}
                </button>
              ))}
            </div>

            <div className="sing-toggles" role="group" aria-label="Microphone noise gate">
              <span className="sing-mini-label">Gate</span>
              {GATES.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  className={`sing-chip ${sing.prefs.gate === g.id ? "is-on" : ""}`}
                  aria-pressed={sing.prefs.gate === g.id}
                  onClick={() => sing.setGate(g.id)}
                >
                  {g.label}
                </button>
              ))}
            </div>
          </div>
        </footer>
      </div>

      {/* Drag-and-drop overlay */}
      {dragging ? (
        <div className="sing-drop-overlay" aria-hidden="true">
          <div className="sing-drop-card">
            <Glyph name="mic" size={30} />
            <strong>Drop a .gp / MusicXML score or backing audio file</strong>
            <span>Vocal tracks and lyrics are detected automatically</span>
          </div>
        </div>
      ) : null}

      {/* Post-Song Summary Overlay */}
      {sing.summary ? (
        <div className="sing-summary-backdrop" role="dialog" aria-modal="true" aria-label="Vocal session summary">
          <div className="sing-summary-card">
            <div className="sing-summary-head">
              <div>
                <span className="sing-summary-eyebrow">{sing.sheet.title}</span>
                <h2>Performance Complete</h2>
              </div>
              <div className={`sing-rank-badge rank-${sing.summary.rank}`}>{sing.summary.rank}</div>
            </div>

            {sing.summary.isNewBest ? <div className="sing-new-best">New Personal Best!</div> : null}

            <div className="sing-summary-stats">
              <div>
                <strong>{sing.summary.score.toLocaleString()}</strong>
                <span>Score / 10,000</span>
              </div>
              <div>
                <strong>{sing.summary.accuracyPct}%</strong>
                <span>Pitch Accuracy</span>
              </div>
              <div>
                <strong>{sing.summary.perfectPct}%</strong>
                <span>Perfect Notes</span>
              </div>
              <div>
                <strong>{sing.summary.maxStreak}</strong>
                <span>Best Streak</span>
              </div>
            </div>

            <p className="sing-summary-bias">
              <strong>Intonation:</strong> {formatBias(sing.summary.avgCents, sing.summary.stabilityCents)}
            </p>

            {sing.summary.weakestPhrases.length > 0 ? (
              <div className="sing-weak-list">
                <h3>Phrases to drill</h3>
                {sing.summary.weakestPhrases.map((wp) => (
                  <div key={wp.phraseIndex} className="sing-weak-row">
                    <div>
                      <strong>{wp.text}</strong>
                      <span>
                        Bars {wp.barStart}–{wp.barEnd} · {wp.accuracyPct}% pitch
                      </span>
                    </div>
                    <button
                      type="button"
                      className="sing-btn is-accent"
                      onClick={() => sing.practiceWeakPhrase(wp.phraseIndex)}
                    >
                      Loop phrase
                    </button>
                  </div>
                ))}
              </div>
            ) : null}

            <div className="sing-summary-actions">
              <button
                type="button"
                className="sing-play-btn"
                onClick={() => {
                  sing.dismissSummary();
                  sing.restart();
                }}
              >
                Sing again
              </button>
              <button type="button" className="sing-btn" onClick={sing.dismissSummary}>
                Back to highway
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
