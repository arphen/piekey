// The loop, or the whole song, as a WAV file: rendered with every effect as it plays live, or added up plainly in
// browsers that cannot render ahead of time.

import { type LayerTone, type LayerFx, TONE_PRESETS, defaultLayerFx } from "./presets";
import { type LayerPlaybackConfig, fxLeadSamples, hasStereoLayerFx } from "./trackRack";
import { type ArrangementBlock, totalArrangementCycles, resolveArrangementCycle } from "./arrangement";
import { normalizeStereoMix, encodeWavStereo } from "./dsp";
import { monoPanTrim, type ReverbType } from "./fxDsp";
import { buildLayerFx, layerReverbSend, layerReverbType, buildReverbBus } from "./layerFx";

export interface LoopMix {
  tracks: readonly { id: string; samples: Float32Array; volume: number; pan: number; tone: LayerTone; muted: boolean; fx: LayerFx }[];
  soloId: string | null;
  loopSamples: number;
  sampleRate: number;
  bpm: number;
}

export interface ExportPartSection {
  layers: readonly LayerPlaybackConfig[];
  loopSamples: number;
  repeats: number;
}

/** Mix all audible layers (or full arranged song blocks) into a stereo 16-bit PCM WAV byte array. */
function loopPcm(loop: LoopMix, repeats: number, blocks?: readonly ArrangementBlock[]): Uint8Array | null {
  if (loop.loopSamples <= 0 || loop.tracks.length === 0) return null;
  const useBlocks = blocks && blocks.length > 0;
  const totalCycles = useBlocks ? totalArrangementCycles(blocks) : Math.max(1, repeats);
  if (totalCycles <= 0) return null;
  const total = loop.loopSamples * totalCycles;
  const left = new Float32Array(total);
  const right = new Float32Array(total);
  const edgeFade = Math.min(Math.round(loop.sampleRate * 0.01), Math.floor(loop.loopSamples / 8));
  let anyAudible = false;

  for (let cyc = 0; cyc < totalCycles; cyc++) {
    const blk = useBlocks ? resolveArrangementCycle(blocks, cyc)?.block ?? null : null;
    const base = cyc * loop.loopSamples;

    for (const ch of loop.tracks) {
      const trackAudible = loop.soloId ? ch.id === loop.soloId : !ch.muted;
      const blockAudible = !blk || blk.activeLayerIds.includes(ch.id);
      if (!trackAudible || !blockAudible) continue;
      anyAudible = true;

      const preset = TONE_PRESETS[ch.tone];
      const gain = ch.volume * preset.gainTrim;
      const panAngle = ((ch.pan + 1) * Math.PI) / 4;
      const gL = Math.cos(panAngle) * gain;
      const gR = Math.sin(panAngle) * gain;
      const src = ch.samples;
      const len = Math.min(loop.loopSamples, src.length);

      const prevBlk = useBlocks && cyc > 0 ? resolveArrangementCycle(blocks, cyc - 1)?.block ?? null : null;
      const nextBlk = useBlocks && cyc + 1 < totalCycles ? resolveArrangementCycle(blocks, cyc + 1)?.block ?? null : null;
      const fadeIn = useBlocks && prevBlk !== null && !prevBlk.activeLayerIds.includes(ch.id);
      const fadeOut = useBlocks && nextBlk !== null && !nextBlk.activeLayerIds.includes(ch.id);

      for (let i = 0; i < len; i++) {
        let env = 1;
        if (fadeIn && i < edgeFade) env = i / edgeFade;
        else if (fadeOut && i >= len - edgeFade) env = (len - 1 - i) / edgeFade;
        const s = src[i] * env;
        left[base + i] += s * gL;
        right[base + i] += s * gR;
      }
    }
  }

  if (!anyAudible) return null;
  normalizeStereoMix(left, right);
  return encodeWavStereo(left, right, loop.sampleRate);
}

/** One track rendered as it plays live (tone strip, effects, level, pan, reverb), for `[fromS, toS)`. */
function renderTrack(
  off: OfflineAudioContext,
  bpm: number,
  layer: { samples: Float32Array; volume: number; pan: number; tone: LayerTone; fx: LayerFx },
  loopDurS: number,
  fromS: number,
  toS: number,
  master: AudioNode,
  reverbBus: (type: ReverbType) => AudioNode,
  shapeGate: (gate: AudioParam) => void,
): void {
  const buf = off.createBuffer(1, Math.max(1, layer.samples.length), off.sampleRate);
  buf.getChannelData(0).set(layer.samples);
  const src = off.createBufferSource();
  src.buffer = buf;
  src.loop = true;
  src.loopStart = 0;
  src.loopEnd = Math.min(loopDurS, buf.duration);

  const p = TONE_PRESETS[layer.tone];
  const hpf = off.createBiquadFilter();
  hpf.type = "highpass";
  hpf.frequency.value = p.hpfHz;
  hpf.Q.value = -3.01;
  const lowShelf = off.createBiquadFilter();
  lowShelf.type = "lowshelf";
  lowShelf.frequency.value = p.lowShelfHz;
  lowShelf.gain.value = p.lowShelfDb;
  const midPeak = off.createBiquadFilter();
  midPeak.type = "peaking";
  midPeak.frequency.value = p.midHz;
  midPeak.Q.value = p.midQ;
  midPeak.gain.value = p.midDb;
  const highFilter = off.createBiquadFilter();
  highFilter.type = p.highFilterType;
  highFilter.frequency.value = p.highHz;
  if (p.highFilterType === "highshelf") highFilter.gain.value = p.highDb;
  else highFilter.Q.value = -3.01;

  // The gate sits before the effects, so echoes ring on past the end of a section
  const gate = off.createGain();
  shapeGate(gate.gain);
  const fx = buildLayerFx(off, layer.fx, layer.tone, bpm, fromS);
  const vol = off.createGain();
  const panTrim = !hasStereoLayerFx(layer.fx) ? monoPanTrim(layer.pan) : 1;
  vol.gain.value = layer.volume * p.gainTrim * panTrim;
  const panner = off.createStereoPanner();
  // As playback's panner, which always works in stereo: by itself this one takes 3 dB off a mono track
  panner.channelCount = 2;
  panner.channelCountMode = "explicit";
  panner.pan.value = Math.max(-1, Math.min(1, layer.pan));

  src.connect(hpf);
  hpf.connect(lowShelf);
  lowShelf.connect(midPeak);
  midPeak.connect(highFilter);
  highFilter.connect(gate);
  gate.connect(fx.input);
  fx.output.connect(vol);
  vol.connect(panner);
  panner.connect(master);
  const send = layerReverbSend(layer.fx);
  if (send > 0) {
    const tap = off.createGain();
    tap.gain.value = send;
    panner.connect(tap);
    tap.connect(reverbBus(layerReverbType(layer.fx, layer.tone)));
  }
  src.start(fromS);
  src.stop(toS + 0.02);
}

/** Reverb buses created on first use and shared by every exported track. */
function reverbsFor(off: OfflineAudioContext, master: AudioNode): (type: ReverbType) => AudioNode {
  const buses = new Map<ReverbType, AudioNode>();
  return (type) => {
    let bus = buses.get(type);
    if (!bus) {
      const built = buildReverbBus(off, type);
      built.output.connect(master);
      bus = built.input;
      buses.set(type, bus);
    }
    return bus;
  };
}

/** Seconds of ring-out to add after the last bar: none for dry loops, so they still loop seamlessly. */
function tailOf(layers: readonly { fx: LayerFx; tone: LayerTone }[]): number {
  let tail = 0;
  for (const { fx, tone } of layers) {
    if (fx.delay > 1) tail = Math.max(tail, 3);
    if (layerReverbSend(fx) > 0) tail = Math.max(tail, layerReverbType(fx, tone) === "hall" ? 3.7 : 2.4); // as long as they ring (fxDsp.ts)
  }
  return tail;
}

/** Whatever still rings when the file ends goes out over the last stretch of the tail instead of being cut off. */
function fadeOut(channels: readonly Float32Array[], tailS: number, sampleRate: number): void {
  const n = Math.round(sampleRate * Math.min(0.6, tailS / 3));
  for (const ch of channels) for (let i = 0; i < n; i++) ch[ch.length - n + i] *= 0.5 * (1 + Math.cos((Math.PI * (i + 1)) / n));
}

/** WAV export with every per-track effect, reverb and Song Blocks. */
export async function renderLoopWav(loop: LoopMix, repeats = 2, blocks?: readonly ArrangementBlock[]): Promise<Uint8Array | null> {
  if (loop.loopSamples <= 0 || loop.tracks.length === 0) return null;
  if (typeof OfflineAudioContext === "undefined") {
    return loopPcm(loop, repeats, blocks);
  }
  const useBlocks = blocks && blocks.length > 0;
  const totalCycles = useBlocks ? totalArrangementCycles(blocks) : Math.max(1, repeats);
  if (totalCycles <= 0) return null;
  const audible = loop.tracks.filter((ch) => (loop.soloId ? ch.id === loop.soloId : !ch.muted));
  if (audible.length === 0) return null;

  const sr = loop.sampleRate;
  const loopDur = loop.loopSamples / sr;
  // Room before Beat 1 for driven tracks to start early in; cut off again below
  const pre = Math.max(0, ...audible.map((ch) => fxLeadSamples(ch.fx)));
  const tailS = tailOf(audible);
  try {
    const off = new OfflineAudioContext(2, pre + loop.loopSamples * totalCycles + Math.round(sr * tailS), sr);
    const master = off.createGain();
    const reverb = reverbsFor(off, master);
    for (const ch of audible) {
      const startS = (pre - fxLeadSamples(ch.fx)) / sr;
      const songEndS = startS + totalCycles * loopDur;
      renderTrack(off, loop.bpm, ch, loopDur, startS, songEndS, master, reverb, (gate) => {
        if (useBlocks) {
          for (let cyc = 0; cyc < totalCycles; cyc++) {
            const isOn = (c: number) => {
              const blk = resolveArrangementCycle(blocks, c)?.block;
              return !blk || blk.activeLayerIds.includes(ch.id) ? 1 : 0;
            };
            const t = startS + cyc * loopDur;
            if (cyc === 0) gate.setValueAtTime(isOn(0), 0);
            else if (isOn(cyc) !== isOn(cyc - 1)) {
              gate.setValueAtTime(isOn(cyc - 1), Math.max(0, t - 0.006));
              gate.linearRampToValueAtTime(isOn(cyc), t + 0.006);
            }
          }
          const last = resolveArrangementCycle(blocks, totalCycles - 1)?.block;
          if (last && !last.activeLayerIds.includes(ch.id)) return;
        }
        // Only fade the track out when a reverb/delay tail follows or blocks arrange the song;
        // dry loops stay at unity right to the end so they loop seamlessly.
        if (tailS > 0 || useBlocks) {
          gate.setValueAtTime(1, Math.max(0, songEndS - 0.012));
          gate.linearRampToValueAtTime(0, songEndS);
        }
      });
    }
    master.gain.value = audible.length > 1 ? 1 / Math.sqrt(audible.length * 0.78) : 0.96;
    master.connect(off.destination);

    const rendered = await off.startRendering();
    const outL = rendered.getChannelData(0).slice(pre);
    const outR = rendered.getChannelData(1).slice(pre);
    fadeOut([outL, outR], tailS, sr);
    normalizeStereoMix(outL, outR);
    return encodeWavStereo(outL, outR, sr);
  } catch {
    return loopPcm(loop, repeats, blocks);
  }
}

/** Direct PCM fallback for chaining multiple Song Parts of different bar lengths into one stereo WAV. */
export function partsPcm(sections: readonly ExportPartSection[], sampleRate: number): Uint8Array | null {
  const valid = sections.filter((s) => s.loopSamples > 0 && s.repeats > 0 && s.layers.some((l) => !l.muted));
  if (valid.length === 0) return null;
  const total = valid.reduce((sum, s) => sum + s.loopSamples * s.repeats, 0);
  if (total <= 0) return null;
  const left = new Float32Array(total);
  const right = new Float32Array(total);
  const fadeLen = Math.round(sampleRate * 0.008);
  let cursor = 0;

  for (const sec of valid) {
    const secTotal = sec.loopSamples * sec.repeats;
    for (const layer of sec.layers) {
      if (layer.muted) continue;
      const preset = TONE_PRESETS[layer.tone];
      const gain = layer.volume * preset.gainTrim;
      const panAngle = ((layer.pan + 1) * Math.PI) / 4;
      const gL = Math.cos(panAngle) * gain;
      const gR = Math.sin(panAngle) * gain;
      const len = Math.min(sec.loopSamples, layer.samples.length);
      for (let r = 0; r < sec.repeats; r++) {
        const base = cursor + r * sec.loopSamples;
        const isFirst = r === 0;
        const isLast = r === sec.repeats - 1;
        for (let i = 0; i < len; i++) {
          let env = 1;
          if (isFirst && i < fadeLen) env = i / Math.max(1, fadeLen);
          else if (isLast && i >= len - fadeLen) env = (len - 1 - i) / Math.max(1, fadeLen);
          const s = layer.samples[i] * env;
          left[base + i] += s * gL;
          right[base + i] += s * gR;
        }
      }
    }
    cursor += secTotal;
  }

  normalizeStereoMix(left, right);
  return encodeWavStereo(left, right, sampleRate);
}

/**
 * High-fidelity multi-section Song Parts WAV export (e.g. Part A Verse -> Part B Chorus -> Part C Bridge)
 * supporting different chords, layers, FX chains, and bar lengths per section with continuous stereo reverb tails.
 */
export async function renderPartsWav(sections: readonly ExportPartSection[], sampleRate: number, bpm: number): Promise<Uint8Array | null> {
  const valid = sections.filter((s) => s.loopSamples > 0 && s.repeats > 0 && s.layers.some((l) => !l.muted));
  if (valid.length === 0) return null;
  if (typeof OfflineAudioContext === "undefined") {
    return partsPcm(valid, sampleRate);
  }

  const sr = sampleRate;
  const tracks = valid.map((sec) => sec.layers.filter((l) => !l.muted).map((l) => ({ ...l, fx: l.fx ?? defaultLayerFx(l.tone) })));
  const bodySamples = valid.reduce((sum, sec) => sum + sec.loopSamples * sec.repeats, 0);
  const busiest = Math.max(...tracks.map((t) => t.length));
  // Room before the first bar for driven tracks to start early in; cut off again below
  const pre = Math.max(0, ...tracks.flat().map((t) => fxLeadSamples(t.fx)));

  try {
    const off = new OfflineAudioContext(2, pre + bodySamples + Math.round(sr * tailOf(tracks.flat())), sr);
    const master = off.createGain();
    const reverb = reverbsFor(off, master);
    let fromS = 0;
    valid.forEach((sec, i) => {
      const loopDur = sec.loopSamples / sr;
      const lengthS = loopDur * sec.repeats;
      for (const layer of tracks[i]) {
        const start = fromS + (pre - fxLeadSamples(layer.fx)) / sr;
        const end = start + lengthS;
        renderTrack(off, bpm, layer, loopDur, start, end, master, reverb, (gate) => {
          gate.setValueAtTime(0, start);
          gate.linearRampToValueAtTime(1, start + 0.008);
          gate.setValueAtTime(1, Math.max(start + 0.01, end - 0.01));
          gate.linearRampToValueAtTime(0, end);
        });
      }
      fromS += lengthS;
    });
    master.gain.value = busiest > 1 ? 1 / Math.sqrt(busiest * 0.78) : 0.96;
    master.connect(off.destination);

    const rendered = await off.startRendering();
    const outL = rendered.getChannelData(0).slice(pre);
    const outR = rendered.getChannelData(1).slice(pre);
    fadeOut([outL, outR], tailOf(tracks.flat()), sr);
    normalizeStereoMix(outL, outR);
    return encodeWavStereo(outL, outR, sr);
  } catch {
    return partsPcm(valid, sampleRate);
  }
}
