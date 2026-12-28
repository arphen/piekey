// The loop as a WAV file.

import { downloadBlob } from "../../platform/download";
import type { ExportPartSection } from "../mixdown";
import { toPlaybackConfig } from "../workspace";
import type { LooperCore } from "./core";
import { getActivePart } from "./stage";

export function renderWav(core: LooperCore): void {
  const { setStatusNote } = core.set;
  const engine = core.engine;
  const s = core.settings;
  const recordedParts = core.parts.filter((p) => p.layers.length > 0);
  if (core.partPlayMode === "chain" && recordedParts.length >= 2) {
    const sections: ExportPartSection[] = recordedParts.map((p) => ({
      loopSamples: p.layers[0].rawBuffer.length,
      repeats: p.repeats,
      layers: p.layers.map(toPlaybackConfig),
    }));
    setStatusNote(`Rendering chained ${recordedParts.length}-part song WAV…`);
    void engine.exportPartsWavWithFx(sections, s.bpm).then((bytes) => {
      if (!bytes) return;
      const blob = new Blob([bytes.buffer as ArrayBuffer], { type: "audio/wav" });
      downloadBlob(blob, `piekey-song-${s.bpm}bpm-${recordedParts.length}parts.wav`);
      setStatusNote(`Exported ${recordedParts.length}-part song WAV.`);
    });
    return;
  }
  const activeBlocks = s.arrangementMode && s.blocks.length > 0 ? s.blocks : undefined;
  setStatusNote(activeBlocks ? "Rendering arranged song WAV with FX…" : "Rendering stereo WAV with FX…");
  void (async () => {
    if (!core.engineLayersSynced) {
      await engine.init();
      const active = getActivePart(core);
      const first = active.layers[0];
      if (first) {
        engine.loadPartLayers(active.layers.map(toPlaybackConfig), {
          bpm: s.bpm,
          beatsPerBar: s.beatsPerBar,
          totalBeats: active.bars * s.beatsPerBar,
          loopSamples: first.rawBuffer.length,
          grooveAllowed: core.partPlayMode === "chain" ? active.groove : true,
        });
        core.engineLayersSynced = true;
      }
    }
    const bytes = await engine.exportMixWavWithFx(2, activeBlocks);
    if (!bytes) return;
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: "audio/wav" });
    downloadBlob(blob, activeBlocks
      ? `piekey-song-${s.bpm}bpm-${s.blocks.length}blocks.wav`
      : `piekey-loop-${s.bpm}bpm-${s.activeBars}bars.wav`);
    setStatusNote(
      activeBlocks
        ? `Exported full ${s.blocks.length}-block song WAV with per-track FX.`
        : "Exported 2-cycle stereo WAV mix with FX.",
    );
  })();
}

export function exportWav(core: LooperCore): void {
  const { setStatusNote } = core.set;
  if (core.tuning.size === 0) {
    renderWav(core);
    return;
  }
  setStatusNote("Finishing autotune, then exporting…");
  void (async () => {
    // Finishing one take can start the next step of it: effects first, then autotune
    while (core.tuning.size > 0) await Promise.allSettled([...core.tuning]);
    if (core.alive) renderWav(core);
  })();
}
