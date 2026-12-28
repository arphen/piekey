// The recorded tracks of the part on stage, with a horizontal Song Strip overview when multiple parts exist.

import { type Dispatch, type SetStateAction, useMemo } from "react";
import { type WaveformBucket } from "./dsp";
import { type LooperApi } from "./looperApi";
import { clampPartRepeats, type SongPartSummary } from "./parts";
import { MAX_LOOP_BARS } from "./presets";
import { TrackLane } from "./TrackLane";

function miniWavePath(peaks: readonly WaveformBucket[] | undefined): string {
  if (!peaks || peaks.length === 0) return "";
  const mid = 22;
  const amp = 18;
  const step = 400 / peaks.length;
  const upper: string[] = [];
  const lower: string[] = [];
  for (let i = 0; i < peaks.length; i++) {
    const x = (i + 0.5) * step;
    const hi = Math.max(0.04, Math.min(1, peaks[i].max));
    const lo = Math.max(0.04, Math.min(1, Math.abs(peaks[i].min)));
    upper.push(`${x.toFixed(1)},${(mid - hi * amp).toFixed(1)}`);
    lower.push(`${x.toFixed(1)},${(mid + lo * amp).toFixed(1)}`);
  }
  return `M ${upper.join(" L ")} L ${lower.reverse().join(" L ")} Z`;
}

interface StripSlot {
  key: string;
  part: SongPartSummary;
  repeatIndex: number;
  repeatTotal: number;
}

export function LoopTracks({ looper, setLibraryOpen, registerCursor }: {
  looper: LooperApi;
  setLibraryOpen: Dispatch<SetStateAction<boolean>>;
  registerCursor: (id: string, el: HTMLDivElement | null) => void;
}) {
  const activePart = looper.parts.find((p) => p.id === looper.activePartId) ?? looper.parts[0];
  const busyRecording =
    looper.phase === "recording" ||
    looper.phase === "overdubbing" ||
    looper.phase === "count-in" ||
    looper.phase === "armed-overdub" ||
    looper.phase === "calibrating";
  const showSongStrip = looper.parts.length >= 2 && looper.hasAnyLayers;

  const stripSlots = useMemo<StripSlot[]>(() => {
    if (!showSongStrip) return [];
    const slots: StripSlot[] = [];
    if (looper.partPlayMode === "chain") {
      for (const part of looper.parts) {
        if (!part.hasAudio) {
          // Keep an active or queued empty part visible at the end so the player sees where it records.
          if (part.id === looper.activePartId || part.id === looper.queuedPartId) {
            slots.push({ key: `${part.id}-0`, part, repeatIndex: 0, repeatTotal: 1 });
          }
          continue;
        }
        const reps = clampPartRepeats(part.repeats);
        for (let r = 0; r < reps; r++) {
          slots.push({ key: `${part.id}-${r}`, part, repeatIndex: r, repeatTotal: reps });
        }
      }
    } else {
      for (const part of looper.parts) {
        slots.push({ key: `${part.id}-0`, part, repeatIndex: 0, repeatTotal: 1 });
      }
    }
    return slots;
  }, [showSongStrip, looper.partPlayMode, looper.parts, looper.activePartId, looper.queuedPartId]);

  return (
    <section className="lp-layers" aria-label="Loop layers">
      <div className="lp-layers-bar">
        <div className="lp-layers-bar-left">
          {looper.sessionName ? (
            <button
              type="button"
              className="lp-pill lp-session-chip"
              title="Open Loop Library"
              onClick={() => setLibraryOpen(true)}
            >
              <span className={`lp-lib-save-dot is-${looper.sessionSaveState}`} aria-hidden="true" />
              <span>{looper.sessionName}</span>
            </button>
          ) : null}
          {activePart && looper.parts.length > 1 ? (
            <span className="lp-part-context-badge" title={`Showing tracks for Part ${activePart.label} (${activePart.name})`}>
              <span className="lp-part-context-letter">{activePart.label}</span>
              <span>{activePart.name}</span>
              {looper.partPlayMode === "chain" && activePart.repeats > 1 ? (
                <span className="lp-part-context-rep">
                  {Math.min(looper.chainRepeatIndex + 1, activePart.repeats)}/{activePart.repeats}
                </span>
              ) : null}
            </span>
          ) : null}
          <span className="lp-layer-meta">
            {looper.activeBars}b
          </span>
        </div>
        <div className="lp-layers-bar-right">
          {looper.canShrinkBars ? (
            <button
              type="button"
              className="lp-key is-amber"
              aria-label={`Back to ${looper.baseLoopBars} bars`}
              title={`Back to ${looper.baseLoopBars} bars`}
              onClick={looper.shrinkLoopLength}
            >
              ←{looper.baseLoopBars}b
            </button>
          ) : null}
          {looper.activeBars * 2 <= MAX_LOOP_BARS ? (
            <button type="button" className="lp-key" aria-label="Double the loop length" title="Double the loop length" onClick={looper.doubleLoopLength}>
              ×2
            </button>
          ) : null}
        </div>
      </div>

      {showSongStrip ? (
        <div
          className={`lp-song-strip ${looper.partPlayMode === "chain" ? "is-chain" : ""}`}
          role="group"
          aria-label={looper.partPlayMode === "chain" ? "Chained song timeline" : "Song sections overview"}
        >
          {stripSlots.map((slot) => {
            const isPartActive = slot.part.id === looper.activePartId;
            const isCurrentBlock =
              isPartActive &&
              (looper.partPlayMode !== "chain" || slot.repeatIndex === Math.min(looper.chainRepeatIndex, slot.repeatTotal - 1));
            const isQueued = slot.part.id === looper.queuedPartId && slot.repeatIndex === 0;
            const path = miniWavePath(slot.part.peaks);
            return (
              <button
                key={slot.key}
                type="button"
                className={`lp-strip-block ${isCurrentBlock ? "is-current" : isPartActive ? "is-active-part" : ""} ${isQueued ? "is-queued" : ""} ${!slot.part.hasAudio ? "is-empty" : ""}`}
                style={{ flex: `${Math.max(1, slot.part.bars)} 1 0%` }}
                disabled={busyRecording}
                aria-pressed={isPartActive}
                title={`Part ${slot.part.label} · ${slot.part.name} (${slot.part.bars}b)${slot.repeatTotal > 1 ? ` · repeat ${slot.repeatIndex + 1}/${slot.repeatTotal}` : ""}`}
                onClick={() => looper.selectPart(slot.part.id)}
              >
                {path ? (
                  <svg className="lp-strip-wave" viewBox="0 0 400 44" preserveAspectRatio="none" aria-hidden="true">
                    <path d={path} />
                  </svg>
                ) : null}
                <span className="lp-strip-label">
                  <span className="lp-strip-letter">{slot.part.label}</span>
                  <span className="lp-strip-name">{slot.part.name}</span>
                  {slot.repeatTotal > 1 ? <span className="lp-strip-rep">{slot.repeatIndex + 1}/{slot.repeatTotal}</span> : null}
                  {isQueued ? <span className="lp-strip-next">Next</span> : <span className="lp-strip-bars">{slot.part.bars}b</span>}
                </span>
                {isCurrentBlock ? (
                  <div
                    className="lp-strip-cursor"
                    ref={(el) => registerCursor(`song-strip-${slot.key}`, el)}
                    aria-hidden="true"
                  />
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}

      {looper.layers.map((layer, idx) => (
        <TrackLane
          key={layer.id}
          layer={layer}
          index={idx}
          bars={looper.activeBars}
          beatsPerBar={looper.beatsPerBar}
          soloed={looper.soloId === layer.id}
          registerCursor={registerCursor}
          onUpdate={looper.updateLayer}
          onAutoAlign={looper.autoAlignLayer}
          onSolo={looper.toggleSolo}
          onRemove={looper.removeLayer}
        />
      ))}
    </section>
  );
}
