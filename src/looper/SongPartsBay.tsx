// The song's parts (verse, chorus, bridge), one by one or in order.

import { memo } from "react";
import { type SongPartSummary, type PartPlayMode, formatChainLabel, totalChainBars, MAX_SONG_PARTS } from "./parts";
import { PanelIcon, Pips } from "./panel";

/** Song Parts bay — multi-section live looper (Verse / Chorus / Bridge + Chain A->B). */
export const SongPartsBay = memo(function SongPartsBay({
  parts,
  activePartId,
  queuedPartId,
  queuedRecordNew,
  partPlayMode,
  chainRepeatIndex,
  phase,
  onSelectPart,
  onStartNewPart,
  onUpdatePart,
  onRemovePart,
  onSetPlayMode,
}: {
  parts: SongPartSummary[];
  activePartId: string;
  queuedPartId: string | null;
  queuedRecordNew: boolean;
  partPlayMode: PartPlayMode;
  chainRepeatIndex: number;
  phase: string;
  onSelectPart(partId: string): void;
  onStartNewPart(): void;
  onUpdatePart(partId: string, patch: { name?: string; repeats?: number; groove?: boolean }): void;
  onRemovePart(partId: string): void;
  onSetPlayMode(mode: PartPlayMode): void;
}) {
  const recordedCount = parts.filter((p) => p.hasAudio).length;
  const chainLabel = `${formatChainLabel(parts)}, ${totalChainBars(parts)} bars`;
  const busyRecording =
    phase === "recording" || phase === "overdubbing" || phase === "count-in" || phase === "armed-overdub" || phase === "calibrating";
  const isPlaying = phase === "playing";

  return (
    <section className="lp-bay-card lp-parts-bay" data-pool="calm" aria-label="Song parts">
      <div className="lp-bay-head">
        <div className="lp-keys" role="group" aria-label="Song parts playback mode">
          <button
            type="button"
            className={`lp-key lp-part-mode-btn ${partPlayMode === "loop-part" ? "is-on" : ""}`}
            aria-pressed={partPlayMode === "loop-part"}
            aria-label="Loop one part"
            title="Loop only the selected part"
            onClick={() => onSetPlayMode("loop-part")}
          >
            <PanelIcon name="loop" size={13} />
            <span>Loop</span>
          </button>
          <button
            type="button"
            className={`lp-key lp-part-mode-btn ${partPlayMode === "chain" ? "is-amber" : ""}`}
            aria-pressed={partPlayMode === "chain"}
            aria-label={`Play parts in order: ${chainLabel}`}
            disabled={recordedCount < 2}
            title={recordedCount < 2 ? "Play parts in order (record a second part first)" : `Play parts in order: ${chainLabel} (X)`}
            onClick={() => onSetPlayMode("chain")}
          >
            <PanelIcon name="chain" size={13} />
            <span>Chain</span>
          </button>
        </div>
        <button
          type="button"
          className={`lp-key lp-new-part-btn ${isPlaying ? "is-rec" : ""}`}
          disabled={busyRecording || parts.length >= MAX_SONG_PARTS}
          aria-label={isPlaying ? "Add a part and record it on the next beat 1" : "Add a part"}
          title={isPlaying ? "Add a new section and start recording on Beat 1 (N)" : "Add a new section like Chorus or Bridge (N)"}
          onClick={onStartNewPart}
        >
          <PanelIcon name="plus" size={13} />
          <span>Part</span>
        </button>
      </div>

      <div className="lp-parts-list" role="list" aria-label="Recorded song sections">
        {parts.map((part) => {
          const isActive = part.id === activePartId;
          const isQueued = part.id === queuedPartId;
          const isQueuedRec = isQueued && (queuedRecordNew || !part.hasAudio);
          const isLiveNow = isActive && isPlaying;
          const isRec = isActive && (phase === "recording" || phase === "overdubbing");
          const state = isQueued ? (isQueuedRec ? "records next" : "plays next") : isLiveNow ? "playing" : isRec ? "recording" : "";

          return (
            <div
              key={part.id}
              role="listitem"
              className={`lp-part-pad ${isActive ? "is-active" : ""} ${isLiveNow ? "is-live" : ""} ${isRec ? "is-rec" : ""} ${isQueued ? (isQueuedRec ? "is-queued-rec" : "is-queued") : ""}`}
            >
              <button
                type="button"
                className="lp-part-select-btn"
                disabled={busyRecording}
                aria-pressed={isActive}
                aria-label={`Part ${part.label} ${part.name}`}
                title={[part.hasAudio ? `${part.layerCount} ${part.layerCount === 1 ? "track" : "tracks"}` : "Empty", state].filter(Boolean).join(", ")}
                onClick={() => onSelectPart(part.id)}
              >
                <span className="lp-part-letter">{part.label}</span>
                <span className="lp-part-name-text">{part.name}</span>
                {part.hasAudio ? (
                  <span className="lp-part-meta">
                    <Pips count={part.layerCount} />
                    {isLiveNow && partPlayMode === "chain" && part.repeats > 1 ? `${chainRepeatIndex + 1}/${part.repeats}` : `${part.bars}b`}
                  </span>
                ) : null}
              </button>

              {/* Repeats, chain drums and delete only mean something once there is a second part. */}
              {parts.length > 1 ? (
                <div className="lp-part-tools">
                  <div className="lp-part-rep-stepper" role="group" aria-label={`Part ${part.label} chain repeats`}>
                    <button type="button" className="lp-key" aria-label={`Fewer repeats for Part ${part.label}`} disabled={part.repeats <= 1} onClick={() => onUpdatePart(part.id, { repeats: part.repeats - 1 })}>−</button>
                    <span className="lp-part-rep-val" title="Times played in order">×{part.repeats}</span>
                    <button type="button" className="lp-key" aria-label={`More repeats for Part ${part.label}`} disabled={part.repeats >= 8} onClick={() => onUpdatePart(part.id, { repeats: part.repeats + 1 })}>+</button>
                  </div>
                  <button type="button" className={`lp-key ${part.groove ? "is-on" : ""}`} aria-pressed={part.groove} aria-label={`Drums in Part ${part.label}`} title="Drums in this part" onClick={() => onUpdatePart(part.id, { groove: !part.groove })}>
                    <PanelIcon name="drum" size={13} />
                  </button>
                  <button type="button" className="lp-key is-quiet" aria-label={`Delete Part ${part.label}`} title="Delete part (R brings it back)" disabled={busyRecording} onClick={() => onRemovePart(part.id)}>
                    <PanelIcon name="close" size={12} />
                  </button>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
});
