// Offline mixdown renderer + universal export encoders:
// - `.m4a` (AAC-LC in fast-start ISO BMFF/MP4 via browser WebCodecs AudioEncoder):
//   tiny file size (~1 MB/min), plays inline in Discord, iPhone, Android, macOS, Windows.
// - `.wav` (16-bit PCM RIFF WAVE):
//   always available, lossless, ready for Audacity / DAWs.

import { biquad, dcBlock } from "../audio/dsp";
import { roomIrBuffer } from "../audio/room";
import {
  effectiveTrimBounds,
  mixTrim,
  needsStereoExport,
  STUDIO_TONES,
  studioPanTrim,
  type StudioRecordingMeta,
} from "./model";

export interface RenderedMix {
  sampleRate: number;
  channels: 1 | 2;
  left: Float32Array;
  right: Float32Array | null;
}

export interface ExportResult {
  blob: Blob;
  format: "m4a" | "wav";
  mimeType: string;
  byteLength: number;
}

const SOFT_CEIL = 0.96;
const TARGET_PEAK = 0.89; // ~ -1 dBFS — loud & crisp on phone speakers without clipping

function softLimit(x: number): number {
  const a = Math.abs(x);
  if (a <= 0.82) return x;
  const excess = (a - 0.82) / (1 - 0.82);
  const shaped = 0.82 + (SOFT_CEIL - 0.82) * Math.tanh(excess * 1.25);
  return x < 0 ? -shaped : shaped;
}

function resampleLinear(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate || input.length === 0) return input;
  const ratio = fromRate / toRate;
  const outLen = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(input.length - 1, i0 + 1);
    const frac = pos - i0;
    out[i] = input[i0] * (1 - frac) + input[i1] * frac;
  }
  return out;
}

function applyFadesAndNormalize(channels: Float32Array[], sampleRate: number, normalize: boolean): void {
  const len = channels[0]?.length ?? 0;
  if (len === 0) return;

  // Short raised-cosine edge fades prevent clicks at trim boundaries.
  const fadeIn = Math.min(Math.round(sampleRate * 0.008), Math.floor(len * 0.1));
  const fadeOut = Math.min(Math.round(sampleRate * 0.015), Math.floor(len * 0.15));
  for (const ch of channels) {
    for (let i = 0; i < fadeIn; i++) {
      const w = 0.5 * (1 - Math.cos((Math.PI * i) / Math.max(1, fadeIn)));
      ch[i] *= w;
    }
    for (let i = 0; i < fadeOut; i++) {
      const idx = len - 1 - i;
      const w = 0.5 * (1 - Math.cos((Math.PI * i) / Math.max(1, fadeOut)));
      ch[idx] *= w;
    }
  }

  let peak = 0;
  for (const ch of channels) {
    for (let i = 0; i < len; i++) {
      const a = Math.abs(ch[i]);
      if (a > peak) peak = a;
    }
  }

  // Normalize quiet takes up to -1 dBFS (capped at +24 dB so silence never explodes into noise).
  const gain = normalize && peak > 0.002 ? Math.min(16, TARGET_PEAK / peak) : 1;
  for (const ch of channels) {
    for (let i = 0; i < len; i++) {
      ch[i] = softLimit(ch[i] * gain);
    }
  }
}

/**
 * Pure-JS fallback mixdown (used in environments without OfflineAudioContext such as jsdom
 * or if OfflineAudioContext fails). Applies trim, mute/solo, volume, pan, tone EQ, fades,
 * and optional normalization deterministically.
 */
function renderMixPureJs(
  meta: StudioRecordingMeta,
  trackAudio: Map<string, { sampleRate: number; samples: Float32Array }>,
  soloId: string | null,
): RenderedMix {
  const sr = meta.sampleRate || 48000;
  const stereo = needsStereoExport(meta, soloId);
  const { startS, spanS } = effectiveTrimBounds(meta);
  const totalSamples = Math.max(1, Math.round(spanS * sr));
  const startSample = Math.round(startS * sr);

  const left = new Float32Array(totalSamples);
  const right = stereo ? new Float32Array(totalSamples) : null;

  const active = meta.tracks.filter((t) => (soloId ? t.id === soloId : !t.muted));
  const trim = mixTrim(active.length);
  for (const track of active) {
    const audio = trackAudio.get(track.id);
    if (!audio || audio.samples.length === 0) continue;
    const resampled = resampleLinear(audio.samples, audio.sampleRate, sr);
    const preset = STUDIO_TONES[track.tone];

    // Apply tone EQ chain cleanly in JS (biquad mutates in place).
    const shaped = new Float32Array(resampled);
    dcBlock(shaped);
    biquad(shaped, "highpass", preset.hpfHz, 0.707, sr);
    if (Math.abs(preset.lowGainDb) > 0.05) biquad(shaped, "lowshelf", 180, 0.707, sr, preset.lowGainDb);
    if (Math.abs(preset.midGainDb) > 0.05) biquad(shaped, "peaking", preset.midFreqHz, 1.1, sr, preset.midGainDb);
    if (Math.abs(preset.highGainDb) > 0.05) biquad(shaped, "highshelf", preset.highFreqHz, 0.707, sr, preset.highGainDb);

    const trackStart = Math.round(Math.max(0, track.offsetS) * sr);
    const gain = Math.max(0, track.volume) * trim;
    // Mono equal-power pan law compensated by studioPanTrim: 0 dB centered (1, 1) and 0 dB hard-panned (1, 0)
    const pan = Math.max(-1, Math.min(1, track.pan));
    const angle = ((pan + 1) * Math.PI) / 4;
    const panGain = gain * studioPanTrim(pan);
    const gL = stereo ? panGain * Math.cos(angle) : gain;
    const gR = stereo ? panGain * Math.sin(angle) : 0;

    for (let i = 0; i < totalSamples; i++) {
      const srcIdx = startSample + i - trackStart;
      if (srcIdx < 0 || srcIdx >= shaped.length) continue;
      const s = shaped[srcIdx];
      left[i] += s * gL;
      if (right) right[i] += s * gR;
    }
  }

  applyFadesAndNormalize(right ? [left, right] : [left], sr, meta.normalize);
  return { sampleRate: sr, channels: stereo ? 2 : 1, left, right };
}

/**
 * Render a studio project's trimmed mixdown using OfflineAudioContext (with wooden room reverb
 * when enabled) and deterministic pure-JS fallback.
 */
export async function renderProjectMix(
  meta: StudioRecordingMeta,
  trackAudio: Map<string, { sampleRate: number; samples: Float32Array }>,
  soloId: string | null = null,
): Promise<RenderedMix> {
  const sr = meta.sampleRate || 48000;
  const stereo = needsStereoExport(meta, soloId);
  const { startS, spanS } = effectiveTrimBounds(meta);
  const totalSamples = Math.max(1, Math.round(spanS * sr));

  if (typeof OfflineAudioContext === "undefined") {
    return renderMixPureJs(meta, trackAudio, soloId);
  }

  try {
    const chCount: 1 | 2 = stereo ? 2 : 1;
    const offline = new OfflineAudioContext(chCount, totalSamples, sr);

    const active = meta.tracks.filter((t) => (soloId ? t.id === soloId : !t.muted));
    const trim = mixTrim(active.length);
    let conv: ConvolverNode | null = null;
    if (stereo && active.some((t) => STUDIO_TONES[t.tone].roomSend > 0.01)) {
      // The same room as in playback (roomSend in audio/room.ts)
      conv = offline.createConvolver();
      conv.normalize = false;
      conv.buffer = roomIrBuffer(offline);
      conv.connect(offline.destination);
    }

    for (const track of active) {
      const audio = trackAudio.get(track.id);
      if (!audio || audio.samples.length === 0) continue;
      const resampled = resampleLinear(audio.samples, audio.sampleRate, sr);
      const buf = offline.createBuffer(1, resampled.length, sr);
      buf.getChannelData(0).set(resampled);

      const src = offline.createBufferSource();
      src.buffer = buf;

      const preset = STUDIO_TONES[track.tone];
      const hpf = offline.createBiquadFilter();
      hpf.type = "highpass";
      hpf.frequency.value = preset.hpfHz;

      const low = offline.createBiquadFilter();
      low.type = "lowshelf";
      low.frequency.value = 180;
      low.gain.value = preset.lowGainDb;

      const mid = offline.createBiquadFilter();
      mid.type = "peaking";
      mid.frequency.value = preset.midFreqHz;
      mid.Q.value = 1.1;
      mid.gain.value = preset.midGainDb;

      const high = offline.createBiquadFilter();
      high.type = "highshelf";
      high.frequency.value = preset.highFreqHz;
      high.gain.value = preset.highGainDb;

      const gain = offline.createGain();
      gain.gain.value = Math.max(0, track.volume) * trim;

      src.connect(hpf);
      hpf.connect(low);
      low.connect(mid);
      mid.connect(high);
      high.connect(gain);

      if (stereo && typeof offline.createStereoPanner === "function") {
        const pan = Math.max(-1, Math.min(1, track.pan));
        const panGain = offline.createGain();
        panGain.gain.value = studioPanTrim(pan);
        const panner = offline.createStereoPanner();
        panner.pan.value = pan;
        gain.connect(panGain);
        panGain.connect(panner);
        panner.connect(offline.destination);
      } else {
        gain.connect(offline.destination);
      }

      if (conv && preset.roomSend > 0.01) {
        const tap = offline.createGain();
        tap.gain.value = preset.roomSend;
        gain.connect(tap);
        tap.connect(conv);
      }

      const relStart = Math.max(0, track.offsetS) - startS;
      if (relStart >= 0) {
        src.start(relStart, 0);
      } else {
        const offsetInTrack = -relStart;
        if (offsetInTrack < buf.duration) {
          src.start(0, offsetInTrack);
        }
      }
    }

    const rendered = await offline.startRendering();
    const left = new Float32Array(rendered.getChannelData(0));
    const right = chCount === 2 ? new Float32Array(rendered.getChannelData(1)) : null;
    applyFadesAndNormalize(right ? [left, right] : [left], sr, meta.normalize);
    return { sampleRate: sr, channels: chCount, left, right };
  } catch {
    return renderMixPureJs(meta, trackAudio, soloId);
  }
}

// ============================================================================
// WAV (16-bit PCM RIFF WAVE) encoder
// ============================================================================

export function encodeWav(mix: RenderedMix): Uint8Array {
  const { sampleRate, channels, left, right } = mix;
  const frames = right ? Math.min(left.length, right.length) : left.length;
  const bytesPerSample = 2;
  const dataSize = frames * channels * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * bytesPerSample, true);
  view.setUint16(32, channels * bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  let off = 44;
  if (channels === 2 && right) {
    for (let i = 0; i < frames; i++) {
      const l = Math.max(-1, Math.min(1, left[i]));
      const r = Math.max(-1, Math.min(1, right[i]));
      view.setInt16(off, l < 0 ? Math.round(l * 0x8000) : Math.round(l * 0x7fff), true);
      view.setInt16(off + 2, r < 0 ? Math.round(r * 0x8000) : Math.round(r * 0x7fff), true);
      off += 4;
    }
  } else {
    for (let i = 0; i < frames; i++) {
      const s = Math.max(-1, Math.min(1, left[i]));
      view.setInt16(off, s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), true);
      off += 2;
    }
  }
  return new Uint8Array(buffer);
}

// ============================================================================
// M4A (AAC-LC in fast-start ISO BMFF / MP4) muxer & WebCodecs encoder
// ============================================================================

const AAC_SAMPLE_RATES = [
  96000, 88200, 64000, 48000, 44100, 32000,
  24000, 22050, 16000, 12000, 11025, 8000, 7350,
] as const;

/** Build a standard 2-byte MPEG-4 AAC-LC AudioSpecificConfig when the encoder omits description. */
export function buildAacAudioSpecificConfig(sampleRate: number, channels: 1 | 2): Uint8Array {
  const freqIdx = AAC_SAMPLE_RATES.indexOf(sampleRate as (typeof AAC_SAMPLE_RATES)[number]);
  const idx = freqIdx >= 0 ? freqIdx : 3; // fallback 48 kHz
  const objectType = 2; // AAC-LC
  const b0 = (objectType << 3) | ((idx >> 1) & 0x07);
  const b1 = ((idx & 0x01) << 7) | ((channels & 0x0f) << 3);
  return new Uint8Array([b0, b1]);
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function u32be(v: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v >>> 0, false);
  return b;
}

function u16be(v: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, v & 0xffff, false);
  return b;
}

function fourcc(tag: string): Uint8Array {
  return new Uint8Array([tag.charCodeAt(0), tag.charCodeAt(1), tag.charCodeAt(2), tag.charCodeAt(3)]);
}

function box(type: string, ...payloads: Uint8Array[]): Uint8Array {
  const body = concatBytes(payloads);
  return concatBytes([u32be(8 + body.length), fourcc(type), body]);
}

function fullBox(type: string, version: number, flags: number, ...payloads: Uint8Array[]): Uint8Array {
  const vf = new Uint8Array([version & 0xff, (flags >> 16) & 0xff, (flags >> 8) & 0xff, flags & 0xff]);
  return box(type, vf, ...payloads);
}

/** Encode a single-byte or multi-byte MPEG-4 descriptor header (ISO/IEC 14496-1). */
function mp4Descriptor(tag: number, payload: Uint8Array): Uint8Array {
  const len = payload.length;
  // Use 4-byte extended length encoding (universal across Apple CoreAudio, FFmpeg, Chrome, Android).
  const lenBytes = new Uint8Array([
    0x80 | ((len >> 21) & 0x7f),
    0x80 | ((len >> 14) & 0x7f),
    0x80 | ((len >> 7) & 0x7f),
    len & 0x7f,
  ]);
  return concatBytes([new Uint8Array([tag]), lenBytes, payload]);
}

/**
 * Mux raw AAC-LC frames into a fast-start (`ftyp` → `moov` → `mdat`) `.m4a` container.
 * Compatible with Discord (desktop/iOS/Android), Apple CoreAudio/iOS, Android, Chrome, Safari, and FFmpeg.
 */
export function muxAacToM4a(options: {
  frames: readonly Uint8Array[];
  sampleRate: number;
  channels: 1 | 2;
  totalSamples: number;
  bitrate: number;
  audioSpecificConfig?: Uint8Array;
}): Uint8Array {
  const { frames, sampleRate, channels, totalSamples, bitrate } = options;
  const asc = options.audioSpecificConfig && options.audioSpecificConfig.length >= 2
    ? options.audioSpecificConfig
    : buildAacAudioSpecificConfig(sampleRate, channels);

  const frameCount = frames.length;
  // Keep movie/track/media duration consistent with stts (frameCount * 1024 samples per AAC-LC frame)
  // so strict parsers (Apple AVFoundation / CoreAudio / Discord waveform scanner) never flag a mismatch.
  const duration = Math.max(1, frameCount > 0 ? frameCount * 1024 : Math.round(totalSamples));

  // 1. ftyp box: M4A major brand + standard compatible brands
  const ftyp = box(
    "ftyp",
    fourcc("M4A "),
    u32be(0),
    fourcc("M4A "),
    fourcc("mp42"),
    fourcc("isom"),
  );

  // Build moov helper that takes the exact byte offset of mdat's payload.
  const buildMoov = (mdatPayloadOffset: number): Uint8Array => {
    // mvhd (v0): 96 bytes payload
    const mvhdPayload = new Uint8Array(96);
    const mvhdView = new DataView(mvhdPayload.buffer);
    mvhdView.setUint32(8, sampleRate, false); // timescale
    mvhdView.setUint32(12, duration, false); // duration
    mvhdView.setUint32(16, 0x00010000, false); // rate 1.0
    mvhdView.setUint16(20, 0x0100, false); // volume 1.0
    // unity matrix at offset 32 (9 x 32-bit)
    mvhdView.setUint32(32, 0x00010000, false);
    mvhdView.setUint32(48, 0x00010000, false);
    mvhdView.setUint32(64, 0x40000000, false);
    mvhdView.setUint32(92, 2, false); // next_track_ID
    const mvhd = fullBox("mvhd", 0, 0, mvhdPayload);

    // tkhd (v0, flags = 3: enabled + in_movie): 80 bytes payload
    const tkhdPayload = new Uint8Array(80);
    const tkhdView = new DataView(tkhdPayload.buffer);
    tkhdView.setUint32(8, 1, false); // track_ID
    tkhdView.setUint32(16, duration, false); // duration
    tkhdView.setUint16(32, 0x0100, false); // audio volume 1.0
    tkhdView.setUint32(36, 0x00010000, false);
    tkhdView.setUint32(52, 0x00010000, false);
    tkhdView.setUint32(68, 0x40000000, false);
    const tkhd = fullBox("tkhd", 0, 3, tkhdPayload);

    // mdhd (v0): 20 bytes payload
    const mdhdPayload = new Uint8Array(20);
    const mdhdView = new DataView(mdhdPayload.buffer);
    mdhdView.setUint32(8, sampleRate, false); // timescale
    mdhdView.setUint32(12, duration, false); // duration
    mdhdView.setUint16(16, 0x55c4, false); // language 'und'
    const mdhd = fullBox("mdhd", 0, 0, mdhdPayload);

    // hdlr
    const handlerName = new TextEncoder().encode("SoundHandler\0");
    const hdlr = fullBox(
      "hdlr",
      0,
      0,
      u32be(0),
      fourcc("soun"),
      new Uint8Array(12),
      handlerName,
    );

    // smhd
    const smhd = fullBox("smhd", 0, 0, new Uint8Array(4));

    // dinf -> dref -> url (flags = 1 self-contained)
    const urlBox = fullBox("url ", 0, 1);
    const dref = fullBox("dref", 0, 0, u32be(1), urlBox);
    const dinf = box("dinf", dref);

    // esds (Elementary Stream Descriptor for AAC-LC)
    const dsi = mp4Descriptor(0x05, asc);
    const dcdHeader = new Uint8Array(13);
    const dcdView = new DataView(dcdHeader.buffer);
    dcdHeader[0] = 0x40; // objectTypeIndication: Audio ISO/IEC 14496-3 (MPEG-4 Audio)
    dcdHeader[1] = 0x15; // streamType = 5 (AudioStream) << 2 | 1
    // bufferSizeDB = 0 (bytes 2..4)
    dcdView.setUint32(5, bitrate, false); // maxBitrate
    dcdView.setUint32(9, bitrate, false); // avgBitrate
    const dcd = mp4Descriptor(0x04, concatBytes([dcdHeader, dsi]));
    const slConfig = mp4Descriptor(0x06, new Uint8Array([0x02]));
    const esDescr = mp4Descriptor(0x03, concatBytes([u16be(1), new Uint8Array([0]), dcd, slConfig]));
    const esds = fullBox("esds", 0, 0, esDescr);

    // mp4a sample entry (28 bytes fixed header + esds)
    const mp4aHeader = new Uint8Array(28);
    const mp4aView = new DataView(mp4aHeader.buffer);
    mp4aView.setUint16(6, 1, false); // data_reference_index
    mp4aView.setUint16(16, channels, false); // channelcount
    mp4aView.setUint16(18, 16, false); // samplesize
    mp4aView.setUint32(24, (sampleRate << 16) >>> 0, false); // samplerate 16.16 fixed-point
    const mp4a = box("mp4a", mp4aHeader, esds);
    const stsd = fullBox("stsd", 0, 0, u32be(1), mp4a);

    // stts: every AAC-LC frame represents 1024 PCM samples
    const stts = fullBox("stts", 0, 0, u32be(1), u32be(frameCount), u32be(1024));

    // stsc: 1 contiguous chunk containing all frames
    const stsc = fullBox("stsc", 0, 0, u32be(1), u32be(1), u32be(frameCount), u32be(1));

    // stsz: per-frame byte sizes
    const stszSizes = new Uint8Array(frameCount * 4);
    const stszView = new DataView(stszSizes.buffer);
    for (let i = 0; i < frameCount; i++) stszView.setUint32(i * 4, frames[i].length, false);
    const stsz = fullBox("stsz", 0, 0, u32be(0), u32be(frameCount), stszSizes);

    // stco: 1 chunk offset pointing to mdat payload start
    const stco = fullBox("stco", 0, 0, u32be(1), u32be(mdatPayloadOffset));

    const stbl = box("stbl", stsd, stts, stsc, stsz, stco);
    const minf = box("minf", smhd, dinf, stbl);
    const mdia = box("mdia", mdhd, hdlr, minf);
    const trak = box("trak", tkhd, mdia);
    return box("moov", mvhd, trak);
  };

  // First pass computes exact moov byte length, second pass writes exact stco offset.
  const moovSize = buildMoov(0).length;
  const mdatPayloadOffset = ftyp.length + moovSize + 8;
  const moov = buildMoov(mdatPayloadOffset);
  const mdatPayload = concatBytes(frames);
  const mdat = concatBytes([u32be(8 + mdatPayload.length), fourcc("mdat"), mdatPayload]);

  return concatBytes([ftyp, moov, mdat]);
}

const MAX_QUEUED = 32; // blocks the encoder has not got to

interface AacAudioEncoderConfig extends AudioEncoderConfig {
  aac?: { format?: "aac" | "adts" };
}

let cachedM4aSupport: Promise<boolean> | null = null;

/** Probe whether the current browser supports WebCodecs AAC-LC encoding for `.m4a` export. */
export function isM4aEncodingSupported(): Promise<boolean> {
  if (cachedM4aSupport) return cachedM4aSupport;
  cachedM4aSupport = (async () => {
    if (typeof AudioEncoder === "undefined" || typeof AudioData === "undefined") return false;
    try {
      const cfg: AacAudioEncoderConfig = {
        codec: "mp4a.40.2",
        sampleRate: 48000,
        numberOfChannels: 2,
        bitrate: 192_000,
        aac: { format: "aac" },
      };
      const check = await AudioEncoder.isConfigSupported(cfg);
      return Boolean(check.supported);
    } catch {
      return false;
    }
  })();
  return cachedM4aSupport;
}

/** Encode a RenderedMix into a compact, fast-start `.m4a` Blob via WebCodecs AAC-LC. */
export async function encodeM4a(mix: RenderedMix): Promise<Uint8Array> {
  if (typeof AudioEncoder === "undefined" || typeof AudioData === "undefined") {
    throw new Error("M4A encoding is not supported in this browser.");
  }

  // Ensure standard AAC sample rate (44100 or 48000).
  const targetSr = mix.sampleRate === 44100 || mix.sampleRate === 48000 ? mix.sampleRate : 48000;
  const left = targetSr === mix.sampleRate ? mix.left : resampleLinear(mix.left, mix.sampleRate, targetSr);
  const right = mix.right
    ? targetSr === mix.sampleRate
      ? mix.right
      : resampleLinear(mix.right, mix.sampleRate, targetSr)
    : null;
  const channels: 1 | 2 = right ? 2 : 1;
  const bitrate = channels === 2 ? 192_000 : 128_000;
  const totalFrames = left.length;

  const encodedFrames: Uint8Array[] = [];
  let audioSpecificConfig: Uint8Array | undefined;
  let encoderError: unknown = null;

  const encoder = new AudioEncoder({
    output(chunk, metadata) {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      encodedFrames.push(data);
      const desc = metadata?.decoderConfig?.description;
      if (desc && !audioSpecificConfig) {
        if (desc instanceof ArrayBuffer) audioSpecificConfig = new Uint8Array(desc);
        else if (ArrayBuffer.isView(desc)) audioSpecificConfig = new Uint8Array(desc.buffer, desc.byteOffset, desc.byteLength);
      }
    },
    error(err) {
      encoderError = err;
    },
  });

  try {
    const config: AacAudioEncoderConfig = {
      codec: "mp4a.40.2",
      sampleRate: targetSr,
      numberOfChannels: channels,
      bitrate,
      aac: { format: "aac" },
    };
    const support = await AudioEncoder.isConfigSupported(config);
    if (!support.supported) throw new Error("AAC-LC encoding is not supported on this platform.");
    encoder.configure(support.config ?? config);

    // Feed planar float32 chunks in 4096-sample blocks (4 AAC frames at a time).
    const BLOCK = 4096;
    for (let offset = 0; offset < totalFrames && !encoderError; offset += BLOCK) {
      const count = Math.min(BLOCK, totalFrames - offset);
      const planar = new Float32Array(count * channels);
      planar.set(left.subarray(offset, offset + count), 0);
      if (right) planar.set(right.subarray(offset, offset + count), count);
      const audioData = new AudioData({
        format: "f32-planar",
        sampleRate: targetSr,
        numberOfFrames: count,
        numberOfChannels: channels,
        timestamp: Math.round((offset / targetSr) * 1_000_000),
        data: planar,
      });
      try {
        encoder.encode(audioData);
      } finally {
        audioData.close();
      }
      // Let it work off what it has: a long recording handed over at once is all in memory twice
      while (encoder.encodeQueueSize > MAX_QUEUED && !encoderError) await new Promise((resolve) => setTimeout(resolve, 4));
    }
    if (!encoderError) await encoder.flush();
  } catch (error) {
    // A failed encoder closes itself, and the next call then only says so: the first error is the real one
    throw encoderError ?? error;
  } finally {
    if (encoder.state !== "closed") encoder.close();
  }
  if (encoderError) throw encoderError;
  if (encodedFrames.length === 0) throw new Error("AAC encoder produced no audio frames.");

  return muxAacToM4a({
    frames: encodedFrames,
    sampleRate: targetSr,
    channels,
    totalSamples: totalFrames,
    bitrate,
    audioSpecificConfig,
  });
}

/** Render and encode a Studio project into the requested format (with WAV fallback when requested). */
export async function exportStudioProject(
  meta: StudioRecordingMeta,
  trackAudio: Map<string, { sampleRate: number; samples: Float32Array }>,
  format: "m4a" | "wav",
  soloId: string | null = null,
): Promise<ExportResult> {
  const mix = await renderProjectMix(meta, trackAudio, soloId);
  if (format === "m4a") {
    const bytes = await encodeM4a(mix);
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: "audio/mp4" });
    return { blob, format: "m4a", mimeType: "audio/mp4", byteLength: bytes.byteLength };
  }
  const bytes = encodeWav(mix);
  const blob = new Blob([bytes.buffer as ArrayBuffer], { type: "audio/wav" });
  return { blob, format: "wav", mimeType: "audio/wav", byteLength: bytes.byteLength };
}
