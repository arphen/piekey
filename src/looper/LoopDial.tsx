// The dial, the two big keys under it and the small ones.

import { type RefObject, useState, useMemo } from "react";
import { type LooperApi } from "./looperApi";
import { type InputApi } from "../listen/useInput";
import { type PanelIconName, PanelIcon } from "./panel";
import { RING_R, RING_C } from "./useLooperReadouts";
import { defaultPartName } from "./parts";
import { Glyph } from "../components/Glyph";

export function LoopDial({ looper, primaryLabel, strumRingRef, arcRef, needleRef, dialReadoutRef, openTake, drumsActiveNow, listening, input }: {
  looper: LooperApi;
  primaryLabel: string;
  strumRingRef: RefObject<SVGCircleElement>;
  arcRef: RefObject<SVGCircleElement>;
  needleRef: RefObject<SVGGElement>;
  dialReadoutRef: RefObject<HTMLDivElement>;
  openTake: boolean;
  drumsActiveNow: boolean;
  listening: boolean;
  input: InputApi;
}) {
  const [micTipDismissed, setMicTipDismissed] = useState(false);
  const activePart = looper.parts.find((p) => p.id === looper.activePartId) ?? looper.parts[0];
  const drumsButtonLabel =
    looper.phase === "empty"
      ? looper.drumsPlaying ? "Stop Drums" : "Start Drums"
      : looper.grooveMuted || looper.groove === "off" ? "Drums Off" : "Drums On";
  /** The dial says what is happening; the key below shows what a press does next. */
  const dialState = looper.pendingCut
    ? "Ending"
    : { empty: looper.drumsPlaying ? "Drums" : "Ready", "armed-strum": "Armed", "count-in": "Count", recording: "Rec", playing: "Play", "armed-overdub": "Next", overdubbing: "Dub", stopped: "Paused", calibrating: "Pluck" }[looper.phase];
  const primaryWord = looper.pendingCut
    ? "Ending"
    : ({ empty: "Record", "armed-strum": "Cancel", "count-in": "Cancel", recording: openTake ? "Loop" : "Cancel", playing: "Overdub", "armed-overdub": "Cancel", overdubbing: "Keep", stopped: "Play", calibrating: "Wait" } as const)[looper.phase];
  const primaryIcon: PanelIconName = looper.pendingCut
    ? "loop"
    : ({ empty: "record", "armed-strum": "close", "count-in": "close", recording: openTake ? "loop" : "close", playing: "dub", "armed-overdub": "close", overdubbing: "check", stopped: "play", calibrating: "record" } as const)[looper.phase];
  const activeTrackSettings = listening
    ? (input.stream?.()?.getAudioTracks?.()?.[0]?.getSettings?.() as (MediaTrackSettings & { voiceIsolation?: boolean }) | undefined)
    : undefined;
  const browserDspActive = Boolean(
    activeTrackSettings?.voiceIsolation ||
    activeTrackSettings?.noiseSuppression ||
    activeTrackSettings?.echoCancellation ||
    activeTrackSettings?.autoGainControl,
  );
  const showMicAudioTip = !micTipDismissed && listening && (looper.switchInputKind === "mic" || browserDspActive);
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
    <section className="lp-bay-card lp-transport-bay lp-dial-card" data-pool="calm" aria-label="Loop transport">
      <div className="lp-bay-head">
        <div className="lp-bay-head-left">
          <span className="lp-active-part-chip">
            <strong>{activePart?.label ?? "A"}</strong>
            <input
              type="text"
              className="lp-part-rename"
              aria-label={`Name of part ${activePart?.label ?? "A"}`}
              title="Rename this part"
              maxLength={18}
              value={activePart?.name ?? "Verse"}
              onChange={(e) => looper.updatePart(looper.activePartId, { name: e.currentTarget.value })}
              onBlur={(e) => {
                if (!e.currentTarget.value.trim()) {
                  looper.updatePart(looper.activePartId, { name: defaultPartName(Math.max(0, looper.parts.findIndex((pt) => pt.id === looper.activePartId))) });
                }
              }}
              onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
            />
          </span>
        </div>
      </div>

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
          <span className="lp-dial-kicker">{dialState}</span>
          <div ref={dialReadoutRef} className="lp-dial-readout">
            {looper.barChoice === "free" ? "∞" : `${looper.barChoice}b`}
          </div>
          {looper.phase === "recording" && !openTake && !looper.pendingCut ? <span className="lp-dial-sub">/ {looper.activeBars}b</span> : null}
        </div>
      </button>

      <div className="lp-beat-leds" aria-hidden="true">
        {Array.from({ length: looper.beatsPerBar }, (_, i) => {
          const isLit = looper.beat.active && looper.beat.index === i;
          return (
            <span key={i} className={`lp-beat-led ${i === 0 ? "is-downbeat" : ""} ${isLit ? "is-lit" : ""}`} />
          );
        })}
      </div>

      <div className="lp-big-keys">
        <button
          type="button"
          className={`lp-main-key lp-drums-key ${drumsActiveNow ? "is-on" : ""}`}
          aria-pressed={drumsActiveNow}
          aria-label={drumsButtonLabel}
          disabled={looper.phase === "calibrating"}
          title={`${drumsButtonLabel} (D)`}
          onClick={looper.toggleDrums}
        >
          <PanelIcon name="drum" size={22} />
          <span>Drums</span>
        </button>
        <button
          type="button"
          className="lp-main-key lp-go-key"
          aria-label={primaryLabel}
          title={looper.phase === "empty" && looper.drumsPlaying ? "Count me in, then record (Space)" : `${primaryLabel} (Space)`}
          onClick={looper.pedalPress}
        >
          <PanelIcon name={primaryIcon} size={22} />
          <span>{primaryWord}</span>
        </button>
      </div>

      <div className="lp-turret-controls">
        <button
          type="button"
          className="lp-key"
          disabled={((looper.phase === "empty" || looper.phase === "stopped") && !looper.drumsPlaying) || looper.phase === "calibrating"}
          aria-label="Stop"
          title="Stop playback or cancel take (S)"
          onClick={looper.togglePlayStop}
        >
          <PanelIcon name="stop" size={14} />
          <span>Stop</span>
        </button>
        {looper.phase === "recording" || looper.phase === "overdubbing" ? (
          <button
            type="button"
            className={`lp-key ${looper.pendingCut ? "is-amber" : ""}`}
            aria-label="End at the next bar"
            title="End at the next bar (O)"
            onClick={looper.endTakeAtBar}
          >
            <PanelIcon name="cut" size={14} />
            <span>End</span>
          </button>
        ) : (
          <button type="button" className="lp-key" disabled={!looper.canUndo} aria-label="Undo last track" title="Undo last track on this part (U)" onClick={looper.undoLayer}>
            <PanelIcon name="undo" size={14} />
            <span>Undo</span>
          </button>
        )}
        <button
          type="button"
          className="lp-key"
          disabled={looper.phase === "calibrating" || (looper.phase === "empty" && looper.layers.length === 0)}
          aria-label={`Retake ${activePart?.name ?? "part"}`}
          title={`Restart this take on Part ${activePart?.label ?? "A"} without touching other parts`}
          onClick={looper.retake}
        >
          <PanelIcon name="loop" size={14} />
          <span>Retake</span>
        </button>
        <button
          type="button"
          className="lp-key is-quiet"
          disabled={looper.layers.length === 0 || looper.phase === "calibrating"}
          aria-label={`Clear Part ${activePart?.label ?? "A"}`}
          title={`Clear only Part ${activePart?.label ?? "A"} (${activePart?.name ?? "Verse"}) — other parts stay safe`}
          onClick={looper.clearActivePart}
        >
          <PanelIcon name="close" size={13} />
          <span>Clear {activePart?.label ?? "A"}</span>
        </button>
      </div>

      <button
        type="button"
        className="lp-key lp-restore-btn"
        disabled={looper.restorableName === null || (looper.phase !== "empty" && looper.phase !== "stopped" && looper.phase !== "playing")}
        aria-label={looper.restorableName === null ? "Bring back" : `Bring back ${looper.restorableName}`}
        title={looper.restorableName === null ? "Bring back what you removed (R)" : `Bring back ${looper.restorableName} (R)`}
        onClick={looper.restoreRemoved}
      >
        <PanelIcon name="redo" size={13} />
        <span>{looper.restorableName === null ? "Bring back removed" : `Bring back ${looper.restorableName}`}</span>
        <kbd>R</kbd>
      </button>

      {looper.error ? (
        <p className="lp-status-line is-error" role="status">{looper.error}</p>
      ) : null}

      {looper.phase === "calibrating" && looper.calibration ? (
        <div className="lp-mic-tip" role="status">
          <span>{looper.calibration.beatsPlayed}/{looper.calibration.totalBeats} · {looper.calibration.heardCount} heard</span>
          <button type="button" className="lp-mini-btn" onClick={looper.cancelCalibration}>
            Cancel
          </button>
        </div>
      ) : listening && !looper.latencyCalibrated && looper.wirelessInput && (looper.phase === "empty" || looper.phase === "stopped" || looper.phase === "playing") ? (
        <div className="lp-mic-tip" role="note">
          <span>Wireless mic (~{looper.roundTripMs}ms)</span>
          <button type="button" className="lp-pill is-on" onClick={looper.startCalibration}>
            Calibrate sync
          </button>
        </div>
      ) : showMicAudioTip ? (
        <div className="lp-mic-tip" role="note">
          <span>{browserDspActive ? "Headphones, mic mode Standard" : "Use headphones"}</span>
          {!looper.latencyCalibrated && (looper.phase === "empty" || looper.phase === "stopped") ? (
            <button type="button" className="lp-pill" title="Measure round-trip mic delay" onClick={looper.startCalibration}>
              Sync
            </button>
          ) : null}
          <button type="button" className="lp-mini-btn" aria-label="Dismiss microphone tip" onClick={() => setMicTipDismissed(true)}>
            <Glyph name="close" size={10} />
          </button>
        </div>
      ) : null}
    </section>
  );
}

function polar(cx: number, cy: number, r: number, frac: number): [number, number] {
  const angle = frac * Math.PI * 2 - Math.PI / 2;
  return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)];
}
