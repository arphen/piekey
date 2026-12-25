// The strip on top: drums, tempo, meter, length, the library and export.

import { type Dispatch, type SetStateAction, useState, useRef } from "react";
import { type LooperApi } from "./looperApi";
import { MIN_TOOL_BPM, MAX_TOOL_BPM, clampToolBpm, tapTempo } from "../tools/timing";
import { Glyph } from "../components/Glyph";
import { Lcd, Knob } from "./panel";
import { GROOVE_STYLES, BAR_CHOICES, type BarChoice } from "./presets";

const METERS = [2, 3, 4, 5, 6, 7].map((id) => ({ id, label: `${id}/4` }));

export function LoopSettingsBar({ syncOpen, looper, setSyncOpen, drumsActiveNow, barsLocked, libraryOpen, setLibraryOpen }: {
  syncOpen: boolean;
  looper: LooperApi;
  setSyncOpen: Dispatch<SetStateAction<boolean>>;
  drumsActiveNow: boolean;
  barsLocked: boolean;
  libraryOpen: boolean;
  setLibraryOpen: Dispatch<SetStateAction<boolean>>;
}) {
  const [tempoDraft, setTempoDraft] = useState<string | null>(null);
  const taps = useRef<number[]>([]);
  const tempoLocked = looper.hasAnyLayers || looper.phase === "recording" || looper.phase === "count-in";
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
  return (
    <section className="lp-setup-rail lp-top-bar" data-pool="calm" aria-label="Loop settings">
      <div className="lp-bay lp-top-left">
        <button
          type="button"
          className={`lp-key lp-sync-pill ${syncOpen ? "is-on" : ""}`}
          aria-expanded={syncOpen}
          aria-label="Setup, I/O and sync calibration"
          title={`Setup (${looper.roundTripMs}ms)`}
          onClick={() => setSyncOpen((v) => !v)}
        >
          <Glyph name="gear" size={15} />
        </button>

        <div className={`lp-top-drums ${drumsActiveNow ? "is-active" : ""}`} role="group" aria-label="Drums and groove">
          <Lcd value={looper.groove} options={GROOVE_STYLES} ariaLabel="Groove style" className={looper.grooveMuted ? "is-dim" : ""} onChange={looper.setGroove} />
          <Knob
            ariaLabel="Drum groove volume"
            title="Drum volume"
            min={0}
            max={100}
            value={Math.round(looper.grooveGain * 100)}
            readout={`${Math.round(looper.grooveGain * 100)}%`}
            onChange={(v) => looper.setGrooveGain(v / 100)}
          />
        </div>
      </div>

      <div className="lp-bay lp-tempo-group">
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
        <button type="button" className="lp-pill" disabled={tempoLocked} title="Tap the tempo" onClick={tap}>Tap</button>
        <Lcd value={looper.beatsPerBar} options={METERS} ariaLabel="Beats per bar" title="Time signature" disabled={tempoLocked} onChange={looper.setBeatsPerBar} />
      </div>

      <div className="lp-bay lp-bars-rail" role="group" aria-label="Loop length in bars">
        <div className="lp-seg-group">
          {BAR_CHOICES.map((choice: BarChoice) => (
            <button
              key={String(choice)}
              type="button"
              className={`lp-seg-btn ${looper.barChoice === choice ? "is-on" : ""}`}
              disabled={barsLocked}
              aria-pressed={looper.barChoice === choice}
              aria-label={choice === "free" ? "Open length" : `${choice} ${choice === 1 ? "bar" : "bars"}`}
              title={choice === "free" ? "Open length: the loop is as long as you play" : `${choice} ${choice === 1 ? "bar" : "bars"}`}
              onClick={() => looper.setBarChoice(choice)}
            >
              {choice === "free" ? "∞" : choice}
            </button>
          ))}
        </div>
      </div>

      <div className="lp-bay lp-tools-group">
        <button
          type="button"
          className={`lp-key lp-library-pill ${libraryOpen ? "is-on" : ""}`}
          aria-expanded={libraryOpen}
          aria-label={`Loop library, ${looper.librarySessions.length} saved`}
          title="Loop library (L)"
          onClick={() => setLibraryOpen((v) => !v)}
        >
          <Glyph name="library" size={15} />
          {looper.librarySessions.length > 0 ? <em className="lp-count">{looper.librarySessions.length}</em> : null}
          {looper.hasAnyLayers ? <span className={`lp-lib-save-dot is-${looper.sessionSaveState}`} aria-hidden="true" /> : null}
        </button>
        <button
          type="button"
          className="lp-key"
          disabled={!looper.hasAnyLayers}
          onClick={looper.exportWav}
          aria-label="Export WAV"
          title={looper.partPlayMode === "chain" ? "Export the song as WAV" : "Export the loop as WAV"}
        >
          <Glyph name="download" size={15} />
        </button>
      </div>
    </section>
  );
}
