// The recorded tracks of the part on stage.

import { type Dispatch, type SetStateAction } from "react";
import { type LooperApi } from "./looperApi";
import { MAX_LOOP_BARS } from "./presets";
import { TrackLane } from "./TrackLane";

export function LoopTracks({ looper, setLibraryOpen, registerCursor }: {
  looper: LooperApi;
  setLibraryOpen: Dispatch<SetStateAction<boolean>>;
  registerCursor: (id: string, el: HTMLDivElement | null) => void;
}) {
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
