import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Glyph } from "../components/Glyph";
import { GuitarPad, SummonVisual, useSummon, type PadRow } from "../components/GuitarPad";
import { InputBar } from "../components/InputBar";
import { claimSpace, isSpaceKey } from "../components/keyboard";
import { PracticeAtmosphere } from "../components/PracticeAtmosphere";
import type { InputApi } from "../listen/useInput";
import { PracticeWindowBoundary } from "../platform/PracticeWindowBoundary";
import { PoolRoom } from "../pool/PoolRoom";
import { useRoomRender } from "../pool/mode";
import { clampToolBpm, MAX_TOOL_BPM, MIN_TOOL_BPM, tapTempo } from "../tools/timing";
import {
  BAR_CHOICES,
  GROOVE_STYLES,
  TONE_ORDER,
  TONE_PRESETS,
  type BarChoice,
  type LayerTone,
} from "./presets";
import { useLooper, type LooperLayer } from "./useLooper";
import "../song/song.css";
import "../tools/tools.css";
import "./looper.css";

const METERS = [2, 3, 4, 5, 6, 7] as const;
const RING_R = 108;
const RING_C = 2 * Math.PI * RING_R;

interface LooperRoomProps {
  input: InputApi;
  onClose(): void;
  initialBpm?: number;
}

/** Standalone Looper wrapped in Piekey's exclusive practice window & pool boundary. */
export function LooperView(props: LooperRoomProps) {
  return (
    <PracticeWindowBoundary onExit={props.onClose}>
      <PoolRoom input={props.input}>
        <LooperRoom {...props} />
      </PoolRoom>
    </PracticeWindowBoundary>
  );
}

function polar(cx: number, cy: number, r: number, frac: number): [number, number] {
  const angle = frac * Math.PI * 2 - Math.PI / 2;
  return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)];
}

function formatPan(pan: number): string {
  if (Math.abs(pan) < 0.04) return "C";
  const pct = Math.round(Math.abs(pan) * 100);
  return pan < 0 ? `${pct}L` : `${pct}R`;
}

function LayerLane({
  layer,
  index,
  bars,
  beatsPerBar,
  soloed,
  registerCursor,
  onUpdate,
  onAutoAlign,
  onSolo,
  onRemove,
}: {
  layer: LooperLayer;
  index: number;
  bars: number;
  beatsPerBar: number;
  soloed: boolean;
  registerCursor(id: string, el: HTMLDivElement | null): void;
  onUpdate(patch: { volume?: number; pan?: number; tone?: LayerTone; muted?: boolean; pocketShiftMs?: number; tighten?: number }): void;
  onAutoAlign(): void;
  onSolo(): void;
  onRemove(): void;
}) {
  const totalBeats = bars * beatsPerBar;
  const wavePath = useMemo(() => {
    const peaks = layer.peaks;
    if (peaks.length === 0) return "";
    const w = 1000;
    const mid = 34;
    const amp = 30;
    const step = w / peaks.length;
    const upper: string[] = [];
    const lower: string[] = [];
    for (let i = 0; i < peaks.length; i++) {
      const x = (i + 0.5) * step;
      const hi = Math.max(0.03, Math.min(1, peaks[i].max));
      const lo = Math.max(0.03, Math.min(1, Math.abs(peaks[i].min)));
      upper.push(`${i === 0 ? "M" : "L"}${x.toFixed(1)},${(mid - hi * amp).toFixed(1)}`);
      lower.unshift(`L${x.toFixed(1)},${(mid + lo * amp).toFixed(1)}`);
    }
    return `${upper.join(" ")} ${lower.join(" ")} Z`;
  }, [layer.peaks]);

  const alignSummary = useMemo(() => {
    const parts: string[] = [];
    if (layer.pocketShiftMs !== 0) {
      parts.push(`pocket ${layer.pocketShiftMs > 0 ? "+" : ""}${layer.pocketShiftMs} ms`);
    }
    if (layer.tighten > 0 && layer.alignedCount > 0 && layer.medianErrorBeforeMs !== null && layer.medianErrorAfterMs !== null) {
      parts.push(`±${layer.medianErrorBeforeMs}→±${layer.medianErrorAfterMs} ms`);
    } else if (layer.tighten === 0) {
      parts.push("raw timing");
    }
    if (layer.tailWrapped) parts.push("tail wrap");
    return parts.join(" · ") || "aligned";
  }, [layer.pocketShiftMs, layer.tighten, layer.alignedCount, layer.medianErrorBeforeMs, layer.medianErrorAfterMs, layer.tailWrapped]);

  return (
    <article className={`lp-layer ${layer.muted ? "is-muted" : ""} ${soloed ? "is-solo" : ""}`} data-pool="calm">
      <div className="lp-layer-head">
        <div className="lp-layer-title">
          <span className="lp-layer-num">{index + 1}</span>
          <strong>{layer.name}</strong>
          <span className="lp-layer-meta">{alignSummary}</span>
        </div>
        <div className="lp-layer-tones" role="group" aria-label={`Tone for ${layer.name}`}>
          {TONE_ORDER.map((toneId) => (
            <button
              key={toneId}
              type="button"
              className={`lp-tone-btn ${layer.tone === toneId ? "is-on" : ""}`}
              aria-pressed={layer.tone === toneId}
              title={TONE_PRESETS[toneId].hint}
              onClick={() => onUpdate({ tone: toneId })}
            >
              {TONE_PRESETS[toneId].shortLabel}
            </button>
          ))}
        </div>
        <div className="lp-layer-actions">
          <button
            type="button"
            className={`lp-mini-btn ${layer.muted ? "is-mute-on" : ""}`}
            aria-pressed={layer.muted}
            title={`Mute track ${index + 1} (key ${index + 1})`}
            onClick={() => onUpdate({ muted: !layer.muted })}
          >
            M
          </button>
          <button
            type="button"
            className={`lp-mini-btn ${soloed ? "is-solo-on" : ""}`}
            aria-pressed={soloed}
            title={`Solo track ${index + 1}`}
            onClick={onSolo}
          >
            S
          </button>
          <button
            type="button"
            className="lp-mini-btn lp-mini-del"
            aria-label={`Delete ${layer.name}`}
            title={`Remove ${layer.name}`}
            onClick={onRemove}
          >
            <Glyph name="close" size={12} />
          </button>
        </div>
      </div>

      <div className="lp-wave-wrap">
        <svg className="lp-wave-svg" viewBox="0 0 1000 68" preserveAspectRatio="none" aria-hidden="true">
          <line className="lp-wave-axis" x1="0" y1="34" x2="1000" y2="34" />
          {Array.from({ length: totalBeats }, (_, b) => {
            if (b === 0) return null;
            const x = (b / totalBeats) * 1000;
            const isBar = b % beatsPerBar === 0;
            return <line key={b} className={`lp-wave-grid ${isBar ? "is-bar" : ""}`} x1={x} y1="2" x2={x} y2="66" />;
          })}
          {wavePath ? <path className="lp-wave-fill" d={wavePath} /> : null}
        </svg>
        <div
          className="lp-wave-cursor"
          ref={(el) => registerCursor(layer.id, el)}
          aria-hidden="true"
        />
      </div>

      <div className="lp-layer-controls">
        <label className="lp-slider">
          <span>Vol</span>
          <input
            type="range"
            min={0}
            max={120}
            value={Math.round(layer.volume * 100)}
            aria-label={`${layer.name} volume`}
            onChange={(e) => onUpdate({ volume: Number(e.currentTarget.value) / 100 })}
          />
          <em>{Math.round(layer.volume * 100)}%</em>
        </label>

        <label className="lp-slider">
          <span>Pan</span>
          <input
            type="range"
            min={-80}
            max={80}
            value={Math.round(layer.pan * 100)}
            aria-label={`${layer.name} stereo pan`}
            onChange={(e) => onUpdate({ pan: Number(e.currentTarget.value) / 100 })}
          />
          <em>{formatPan(layer.pan)}</em>
        </label>

        <label className="lp-slider lp-slider-tighten" title="Pulls slightly rushed or dragged strums gently into the groove while keeping pick attacks intact">
          <span>Tighten</span>
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={layer.tighten}
            aria-label={`${layer.name} groove tighten`}
            onChange={(e) => onUpdate({ tighten: Number(e.currentTarget.value) })}
          />
          <em>{layer.tighten === 0 ? "Raw" : `${layer.tighten}%`}</em>
        </label>

        <div className="lp-pocket-nudge" role="group" aria-label={`${layer.name} pocket nudge`}>
          <span>Pocket</span>
          <button
            type="button"
            title="Shift 5 ms earlier"
            onClick={() => onUpdate({ pocketShiftMs: layer.pocketShiftMs - 5 })}
          >
            −5
          </button>
          <em className={layer.pocketShiftMs !== 0 ? "is-shifted" : ""}>
            {layer.pocketShiftMs > 0 ? `+${layer.pocketShiftMs}` : layer.pocketShiftMs} ms
          </em>
          <button
            type="button"
            title="Shift 5 ms later"
            onClick={() => onUpdate({ pocketShiftMs: layer.pocketShiftMs + 5 })}
          >
            +5
          </button>
          <button
            type="button"
            className="lp-auto-btn"
            title="Re-run Auto-Pocket alignment for this track"
            onClick={onAutoAlign}
          >
            Auto
          </button>
        </div>
      </div>
    </article>
  );
}

/** Looper instrument room — can mount standalone (`LooperView`) or inside `SongCoach`. */
export function LooperRoom({ input, onClose, initialBpm = 92 }: LooperRoomProps) {
  const looper = useLooper(input, initialBpm, true);
  const render = useRoomRender();
  const [pad, setPad] = useState<0 | null>(null);
  const [syncOpen, setSyncOpen] = useState(false);
  const [tempoDraft, setTempoDraft] = useState<string | null>(null);
  const taps = useRef<number[]>([]);
  const roomRef = useRef<HTMLElement>(null);

  // Direct DOM refs for 60 fps ring sweep & waveform playhead cursors (zero React re-renders per frame).
  const arcRef = useRef<SVGCircleElement>(null);
  const needleRef = useRef<SVGGElement>(null);
  const dialReadoutRef = useRef<HTMLDivElement>(null);
  const strumRingRef = useRef<SVGCircleElement>(null);
  const cursorsRef = useRef<Map<string, HTMLDivElement>>(new Map());

  const registerCursor = useCallback((id: string, el: HTMLDivElement | null) => {
    if (el) cursorsRef.current.set(id, el);
    else cursorsRef.current.delete(id);
  }, []);

  const ring = useSummon(input, pad === null && looper.phase !== "recording" && looper.phase !== "overdubbing", () => setPad(0));

  // Smooth 60 fps playhead animation loop.
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const p = looper.getPhase();
      const frac = p.playing && !p.countingIn ? p.phase : 0;
      if (arcRef.current) {
        arcRef.current.style.strokeDashoffset = `${(RING_C * (1 - frac)).toFixed(2)}`;
      }
      if (needleRef.current) {
        needleRef.current.style.transform = `rotate(${(frac * 360).toFixed(2)}deg)`;
      }
      if (dialReadoutRef.current) {
        if (looper.phase === "count-in" || p.countingIn) {
          dialReadoutRef.current.textContent = `${p.countInBeat + 1}`;
        } else if (looper.phase === "armed-overdub" && p.playing) {
          const rem = Math.max(1, looper.totalBeats - p.beatInLoop);
          dialReadoutRef.current.textContent = `in ${rem}`;
        } else if (p.playing) {
          dialReadoutRef.current.textContent = `Bar ${p.barIndex + 1} · ${p.beatInBar + 1}`;
        } else if (looper.phase === "armed-strum") {
          dialReadoutRef.current.textContent = "Play…";
        } else if (looper.phase === "calibrating" && looper.calibration) {
          dialReadoutRef.current.textContent = `${looper.calibration.beatsPlayed}/${looper.calibration.totalBeats}`;
        } else if (looper.layers.length > 0) {
          dialReadoutRef.current.textContent = `${looper.activeBars} bars`;
        } else {
          dialReadoutRef.current.textContent = looper.barChoice === "free" ? "Free" : `${looper.barChoice} bars`;
        }
      }
      if (strumRingRef.current) {
        const lvl = looper.phase === "armed-strum" ? looper.getInputLevel() : 0;
        strumRingRef.current.style.opacity = looper.phase === "armed-strum" ? `${0.2 + lvl * 0.7}` : "0";
        strumRingRef.current.setAttribute("r", `${(RING_R - 14 + lvl * 12).toFixed(1)}`);
      }
      for (const el of cursorsRef.current.values()) {
        el.style.left = `${(frac * 100).toFixed(2)}%`;
        el.style.opacity = p.playing && !p.countingIn ? "1" : "0";
      }
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [looper]);

  // Keyboard & Bluetooth foot-pedal shortcuts (Space, S, U, C, 1-6, Escape).
  const keyState = useRef({ pad, syncOpen, onClose, looper });
  keyState.current = { pad, syncOpen, onClose, looper };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const inField = target && ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName);
      if (event.key === "Escape") {
        event.stopPropagation();
        event.preventDefault();
        if (keyState.current.pad !== null) setPad(null);
        else if (keyState.current.syncOpen) setSyncOpen(false);
        else if (keyState.current.looper.phase === "calibrating") keyState.current.looper.cancelCalibration();
        else keyState.current.onClose();
        return;
      }
      if (keyState.current.pad !== null) return;
      if (isSpaceKey(event)) {
        if (claimSpace(event)) keyState.current.looper.pedalPress();
        return;
      }
      if (inField || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "s" || event.key === "S") {
        event.preventDefault();
        keyState.current.looper.togglePlayStop();
      } else if (event.key === "u" || event.key === "U") {
        event.preventDefault();
        keyState.current.looper.undoLayer();
      } else if (event.key === "c" || event.key === "C") {
        event.preventDefault();
        keyState.current.looper.toggleGrooveMute();
      } else if (event.key >= "1" && event.key <= "6") {
        const idx = Number(event.key) - 1;
        const layer = keyState.current.looper.layers[idx];
        if (layer) {
          event.preventDefault();
          keyState.current.looper.updateLayer(layer.id, { muted: !layer.muted });
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const tempoLocked = looper.layers.length > 0 || looper.phase === "recording" || looper.phase === "count-in";

  const editTempo = (text: string) => {
    if (tempoLocked) return;
    setTempoDraft(text);
    const val = Number(text);
    if (text.trim() && Number.isInteger(val) && val >= MIN_TOOL_BPM && val <= MAX_TOOL_BPM) {
      looper.setBpm(val);
      taps.current = [];
    }
  };
  const commitTempo = () => {
    if (tempoDraft === null) return;
    if (tempoDraft.trim() && Number.isFinite(Number(tempoDraft))) looper.setBpm(clampToolBpm(Number(tempoDraft)));
    setTempoDraft(null);
  };
  const tap = () => {
    if (tempoLocked) return;
    const res = tapTempo(taps.current, performance.now());
    taps.current = res.taps;
    if (res.bpm !== null) looper.setBpm(res.bpm);
  };

  const primaryLabel = (() => {
    switch (looper.phase) {
      case "empty":
        return looper.startMode === "on-strum" ? "Arm on strum" : "Record loop";
      case "armed-strum":
        return "Waiting for strum…";
      case "count-in":
        return "Counting in…";
      case "recording":
        return looper.barChoice === "free" ? "Close & align loop" : "Recording…";
      case "playing":
        return "Overdub next Beat 1";
      case "armed-overdub":
        return "Cancel overdub";
      case "overdubbing":
        return "Overdubbing…";
      case "stopped":
        return "Play loop";
      case "calibrating":
        return "Calibrating…";
    }
  })();

  const dialSubLabel = (() => {
    switch (looper.phase) {
      case "empty":
        return looper.barChoice === "free" ? "Space · play freely" : `${looper.bpm} bpm · Space`;
      case "armed-strum":
        return "Play chord to start";
      case "count-in":
        return "Come in on Beat 1";
      case "recording":
        return looper.barChoice === "free" ? "Space on Beat 1" : "Auto-closes on Beat 1";
      case "playing":
        return "Space to overdub";
      case "armed-overdub":
        return "Next Beat 1";
      case "overdubbing":
        return "Auto-closes on Beat 1";
      case "stopped":
        return `${looper.bpm} bpm · Paused`;
      case "calibrating":
        return "Pluck on clicks";
    }
  })();

  const listening = input.status === "listening" && !input.paused;
  const inputText = input.status === "starting"
    ? "Opening input…"
    : input.paused
      ? "Input paused"
      : listening
        ? "Guitar listening"
        : input.status === "error"
          ? "Reconnect guitar"
          : "Input off";

  const padRows: PadRow[] = [
    { label: "Back to looper" },
    { label: primaryLabel, value: "Space" },
    { label: looper.phase === "playing" ? "Pause loop" : "Play loop", value: "S" },
    { label: "Undo last layer", value: looper.canUndo ? `${looper.layers.length}` : "none" },
    { label: "Groove", value: looper.grooveMuted ? "muted" : looper.groove },
    { label: "Return to practice" },
  ];
  const padFire = [
    () => setPad(null),
    () => { looper.pedalPress(); setPad(null); },
    () => { looper.togglePlayStop(); setPad(null); },
    () => { looper.undoLayer(); setPad(null); },
    () => { looper.toggleGrooveMute(); setPad(null); },
    onClose,
  ];

  // Build ring beat tick geometry.
  const totalTicks = Math.max(4, Math.min(32, looper.totalBeats));
  const beatTicks = useMemo(() => {
    return Array.from({ length: totalTicks }, (_, i) => {
      const frac = i / totalTicks;
      const isBar = i % looper.beatsPerBar === 0;
      const isFirst = i === 0;
      const [x1, y1] = polar(134, 134, isFirst ? RING_R - 14 : isBar ? RING_R - 10 : RING_R - 6, frac);
      const [x2, y2] = polar(134, 134, isFirst ? RING_R + 12 : isBar ? RING_R + 9 : RING_R + 6, frac);
      return { i, x1, y1, x2, y2, isBar, isFirst };
    });
  }, [totalTicks, looper.beatsPerBar]);

  return (
    <main
      ref={roomRef}
      tabIndex={-1}
      className={`ss guitar-tools instrument-room looper-room is-looper phase-${looper.phase}`}
      role="dialog"
      aria-modal="true"
      aria-label="Guitar looper"
    >
      <PracticeAtmosphere
        input={input}
        warmth={looper.phase === "playing" ? 0.9 : looper.phase === "recording" || looper.phase === "overdubbing" ? 0.72 : 0.35}
        flow={looper.phase === "playing" ? 0.85 : undefined}
        playing={listening && pad === null}
        beat={looper.beat}
        bpm={looper.bpm}
      />

      <div className="guitar-tools-flow looper-flow" aria-hidden={pad !== null || undefined} style={{ visibility: pad !== null ? "hidden" : undefined }}>
        {/* Top Setup & Groove Rail */}
        <section className="lp-setup-rail" data-pool="calm" aria-label="Loop settings">
          <div className="lp-setup-group" role="group" aria-label="Loop length in bars">
            <span className="lp-group-label">Bars</span>
            {BAR_CHOICES.map((choice: BarChoice) => (
              <button
                key={String(choice)}
                type="button"
                className={`lp-pill ${looper.barChoice === choice ? "is-on" : ""}`}
                disabled={tempoLocked}
                aria-pressed={looper.barChoice === choice}
                onClick={() => looper.setBarChoice(choice)}
              >
                {choice === "free" ? "Free" : choice}
              </button>
            ))}
          </div>

          <span className="gt-rail-sep" aria-hidden="true" />

          <div className="lp-setup-group lp-tempo-group">
            <span className="lp-group-label">Tempo</span>
            <button type="button" className="lp-step-btn" disabled={tempoLocked} aria-label="Slower" onClick={() => looper.setBpm(looper.bpm - 4)}>−</button>
            <input
              className="lp-bpm-input"
              type="number"
              aria-label="Tempo in BPM"
              min={MIN_TOOL_BPM}
              max={MAX_TOOL_BPM}
              disabled={tempoLocked}
              value={tempoDraft ?? looper.bpm}
              onChange={(e) => editTempo(e.currentTarget.value)}
              onBlur={commitTempo}
              onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
            />
            <button type="button" className="lp-step-btn" disabled={tempoLocked} aria-label="Faster" onClick={() => looper.setBpm(looper.bpm + 4)}>+</button>
            <button type="button" className="lp-pill" disabled={tempoLocked} onClick={tap}>Tap</button>
            <label className="lp-meter-select" title="Beats per bar">
              <select
                aria-label="Beats per bar"
                disabled={tempoLocked}
                value={looper.beatsPerBar}
                onChange={(e) => looper.setBeatsPerBar(Number(e.currentTarget.value))}
              >
                {METERS.map((m) => <option key={m} value={m}>{m}/4</option>)}
              </select>
            </label>
          </div>

          <span className="gt-rail-sep" aria-hidden="true" />

          <div className="lp-setup-group" role="group" aria-label="Start mode">
            <span className="lp-group-label">Start</span>
            <button
              type="button"
              className={`lp-pill ${looper.startMode === "count-in" ? "is-on" : ""}`}
              aria-pressed={looper.startMode === "count-in"}
              onClick={() => looper.setStartMode("count-in")}
            >
              Count-in
            </button>
            <button
              type="button"
              className={`lp-pill ${looper.startMode === "on-strum" ? "is-on" : ""}`}
              aria-pressed={looper.startMode === "on-strum"}
              title="Arm and begin recording automatically on your first guitar strum"
              onClick={() => looper.setStartMode("on-strum")}
            >
              On strum
            </button>
          </div>

          <span className="gt-rail-sep" aria-hidden="true" />

          <div className="lp-setup-group" role="group" aria-label="Groove companion">
            <span className="lp-group-label">Groove</span>
            {GROOVE_STYLES.map((g) => (
              <button
                key={g.id}
                type="button"
                className={`lp-pill ${looper.groove === g.id && !looper.grooveMuted ? "is-on" : ""}`}
                aria-pressed={looper.groove === g.id && !looper.grooveMuted}
                onClick={() => {
                  if (looper.groove === g.id && g.id !== "off") looper.toggleGrooveMute();
                  else looper.setGroove(g.id);
                }}
              >
                {g.label}
              </button>
            ))}
          </div>

          <span className="gt-rail-sep" aria-hidden="true" />

          <div className="lp-setup-group">
            <button
              type="button"
              className={`lp-pill lp-align-pill ${looper.autoAlign ? "is-on" : ""}`}
              aria-pressed={looper.autoAlign}
              title="Automatically shift & gently tighten recorded tracks into the pocket"
              onClick={looper.toggleAutoAlign}
            >
              <Glyph name="spark" size={13} />
              <span>Auto-Align</span>
            </button>
            <button
              type="button"
              className={`lp-pill lp-sync-pill ${syncOpen ? "is-on" : ""}`}
              aria-expanded={syncOpen}
              title="Calibrate round-trip latency & monitoring"
              onClick={() => setSyncOpen((v) => !v)}
            >
              <span>Sync · {looper.roundTripMs} ms</span>
            </button>
          </div>
        </section>

        {/* Expandable Sync Calibration & Defaults Drawer */}
        {syncOpen ? (
          <section className="lp-sync-panel" data-pool="calm" aria-label="Sync calibration and looper feel">
            <div className="lp-sync-row">
              <div>
                <strong>Round-trip sync ({looper.roundTripMs} ms)</strong>
                <p>
                  {looper.latencyCalibrated
                    ? "Calibrated for this audio setup. Overdubs are automatically shifted back so they sit dead on Beat 1."
                    : "Estimated from your audio device. Run a quick 10-click Sync Check for razor-tight overdubs."}
                </p>
              </div>
              {looper.phase === "calibrating" ? (
                <button type="button" className="lp-action-btn is-danger" onClick={looper.cancelCalibration}>
                  Cancel check
                </button>
              ) : (
                <button type="button" className="lp-action-btn is-primary" onClick={looper.startCalibration}>
                  Run 10-click Sync Check
                </button>
              )}
            </div>
            {looper.calibration ? (
              <p className="lp-calib-live" role="status">
                {looper.calibration.message} ({looper.calibration.beatsPlayed}/{looper.calibration.totalBeats} clicks · {looper.calibration.heardCount} hits heard)
              </p>
            ) : null}
            <div className="lp-sync-controls">
              <label className="lp-slider">
                <span>Sync trim</span>
                <input
                  type="range"
                  min={-120}
                  max={180}
                  step={2}
                  value={looper.offsetTrimMs}
                  onChange={(e) => looper.setOffsetTrimMs(Number(e.currentTarget.value))}
                />
                <em>{looper.offsetTrimMs > 0 ? `+${looper.offsetTrimMs}` : looper.offsetTrimMs} ms</em>
              </label>

              <label className="lp-slider">
                <span>Default tighten</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={looper.defaultTighten}
                  onChange={(e) => looper.setDefaultTighten(Number(e.currentTarget.value))}
                />
                <em>{looper.defaultTighten}%</em>
              </label>

              <button
                type="button"
                className={`lp-pill ${looper.autoFadeClick ? "is-on" : ""}`}
                aria-pressed={looper.autoFadeClick}
                title="Automatically mute plain click once Layer 1 is looping"
                onClick={looper.toggleAutoFadeClick}
              >
                Auto-fade click
              </button>

              <button
                type="button"
                className={`lp-pill ${looper.monitor ? "is-warn-on" : ""}`}
                aria-pressed={looper.monitor}
                title="Live software monitoring — use headphones only to avoid speaker feedback"
                onClick={looper.toggleMonitor}
              >
                Monitor {looper.monitor ? "ON (headphones)" : "off"}
              </button>
            </div>
          </section>
        ) : null}

        {/* Centerpiece: Engraved Circular Loop Dial + Pedal Actions */}
        <section className="lp-stage" aria-label="Loop transport">
          <div className="lp-dial-card" data-pool="calm">
            <button
              type="button"
              className="lp-dial-button"
              onClick={looper.pedalPress}
              aria-label={primaryLabel}
            >
              <svg viewBox="0 0 268 268" className="lp-dial-svg" aria-hidden="true">
                <circle className="lp-ring-bg" cx="134" cy="134" r={RING_R} />
                <circle className="lp-ring-inner" cx="134" cy="134" r={RING_R - 18} />
                <circle ref={strumRingRef} className="lp-ring-strum" cx="134" cy="134" r={RING_R - 14} />

                {beatTicks.map((t) => (
                  <line
                    key={t.i}
                    className={`lp-ring-tick ${t.isFirst ? "is-first" : t.isBar ? "is-bar" : ""}`}
                    x1={t.x1}
                    y1={t.y1}
                    x2={t.x2}
                    y2={t.y2}
                  />
                ))}

                <circle
                  ref={arcRef}
                  className="lp-ring-progress"
                  cx="134"
                  cy="134"
                  r={RING_R}
                  strokeDasharray={RING_C}
                  strokeDashoffset={RING_C}
                  transform="rotate(-90 134 134)"
                />

                <g ref={needleRef} className="lp-ring-needle" style={{ transformOrigin: "134px 134px" }}>
                  <circle cx="134" cy={134 - RING_R} r="5.5" />
                </g>
              </svg>
              <div className="lp-dial-center">
                <span className="lp-dial-kicker">{primaryLabel}</span>
                <div ref={dialReadoutRef} className="lp-dial-readout">
                  {looper.barChoice === "free" ? "Free" : `${looper.barChoice} bars`}
                </div>
                <span className="lp-dial-sub">{dialSubLabel}</span>
              </div>
            </button>

            <div className="lp-pedal-bar">
              <button type="button" className="lp-action-btn is-primary" onClick={looper.pedalPress}>
                <Glyph name={looper.phase === "playing" || looper.phase === "empty" ? "record" : "play"} size={14} />
                <span>{primaryLabel}</span>
                <kbd>Space</kbd>
              </button>

              <button
                type="button"
                className="lp-action-btn"
                disabled={looper.phase === "empty" || looper.phase === "calibrating"}
                onClick={looper.togglePlayStop}
              >
                <span>{looper.phase === "stopped" ? "Play" : "Stop"}</span>
                <kbd>S</kbd>
              </button>

              <button
                type="button"
                className="lp-action-btn"
                disabled={!looper.canUndo}
                onClick={looper.undoLayer}
              >
                <span>Undo</span>
                <kbd>U</kbd>
              </button>

              <button
                type="button"
                className="lp-action-btn"
                disabled={looper.layers.length === 0}
                onClick={looper.clearAll}
              >
                <span>Clear</span>
              </button>

              <button
                type="button"
                className="lp-action-btn"
                disabled={looper.layers.length === 0}
                onClick={looper.exportWav}
                title="Download stereo 16-bit WAV mix"
              >
                <Glyph name="download" size={14} />
                <span>WAV</span>
              </button>
            </div>

            <p className={`lp-status-line ${looper.error ? "is-error" : ""}`} role="status">
              {looper.error || looper.statusNote}
            </p>
          </div>
        </section>

        {/* Multi-Track Layers */}
        {looper.layers.length > 0 ? (
          <section className="lp-layers" aria-label="Loop layers">
            {looper.layers.map((layer, idx) => (
              <LayerLane
                key={layer.id}
                layer={layer}
                index={idx}
                bars={looper.activeBars}
                beatsPerBar={looper.beatsPerBar}
                soloed={looper.soloId === layer.id}
                registerCursor={registerCursor}
                onUpdate={(patch) => looper.updateLayer(layer.id, patch)}
                onAutoAlign={() => looper.autoAlignLayer(layer.id)}
                onSolo={() => looper.toggleSolo(layer.id)}
                onRemove={() => looper.removeLayer(layer.id)}
              />
            ))}
          </section>
        ) : (
          <section className="lp-tips" data-pool="calm" aria-label="How this looper helps you lock in">
            <div>
              <strong>Zero footwork</strong>
              <span>Fixed bar counts auto-close on Beat 1 and wrap your last chord's natural ring-out across the seam.</span>
            </div>
            <div>
              <strong>Human pocket align</strong>
              <span>Compensates round-trip latency, aligns overdubs to Layer 1, and gently tightens timing without dulling pick attacks.</span>
            </div>
            <div>
              <strong>Studio mix built in</strong>
              <span>Layers auto-pan & voice (Warm, Clean, Lead, Bass, Ambient) through Piekey's wooden room reverb.</span>
            </div>
          </section>
        )}

        {/* Shared Instrument Room Footer */}
        <footer className="guitar-tools-foot" data-pool="calm">
          <button type="button" className="guitar-tools-guitar" onClick={() => setPad(0)} aria-label="Open guitar looper controls">
            <svg viewBox="0 0 42 42" aria-hidden="true">
              <circle cx="21" cy="21" r="17" />
              <circle ref={ring} className="guitar-tools-summon" cx="21" cy="21" r="17" pathLength="1" />
              <path d="M14 16h14M14 21h14M14 26h14" />
            </svg>
            <span>Guitar controls<SummonVisual /></span>
          </button>
          <div className="guitar-tools-room-options">
            <span className={`guitar-tools-input-state ${listening ? "is-listening" : ""}`}><i />{inputText}</span>
            <button type="button" className="guitar-tools-render" aria-pressed={render.mode !== "still"} onClick={render.cycle}>
              Room<span>{render.value}</span>
            </button>
          </div>
          <div className="guitar-tools-input">
            {input.paused ? (
              <button type="button" className="guitar-tools-resume" onClick={() => void input.start()}>Resume listening</button>
            ) : (
              <InputBar input={input} prominent={!listening} />
            )}
          </div>
        </footer>
      </div>

      {pad !== null ? (
        <GuitarPad
          input={input}
          title={`Looper · ${looper.bpm} bpm`}
          rows={padRows}
          onFire={(i) => padFire[i]()}
        />
      ) : null}
    </main>
  );
}
