import { useSyncExternalStore } from "react";
import * as Tone from "tone";
import { guitarFilterHz, roundRobinDetune } from "./humanize";
import {
  DRUM_SPRITES,
  PITCHED_SPRITES,
  SPRITE_PATHS,
  type DrumClipKind,
  type PitchedClip,
  type SpriteBankId,
} from "./spriteManifest";
import { readGuitarTone, subscribeGuitarTone, type GuitarTone } from "./tone";

// Lazy-loaded, silence-trimmed studio CC0 sample bank with automatic zero-latency fallback to
// Piekey's procedural DSP buffers. Every instrument is packed into one compact MP3 sprite so a
// single request + decodeAudioData call loads the whole multi-sampled range.

export type BankStatus = "idle" | "loading" | "ready" | "error";

export interface ResolvedSample {
  readonly buffer: AudioBuffer;
  readonly rate: number;
  readonly detune: number;
  readonly filterHz?: number;
  readonly filterQ?: number;
  readonly gainScale: number;
}

interface DecodedPitched {
  readonly clip: PitchedClip;
  readonly buffer: AudioBuffer;
}

interface DecodedDrum {
  readonly gain: number;
  readonly buffer: AudioBuffer;
}

interface DecodedBank {
  readonly pitched?: readonly DecodedPitched[];
  readonly drums?: ReadonlyMap<DrumClipKind, readonly DecodedDrum[]>;
}

const statuses = new Map<SpriteBankId, BankStatus>();
let inflight = new WeakMap<BaseAudioContext, Map<SpriteBankId, Promise<boolean>>>(); // a bank belongs to one context
let failedAt = new WeakMap<BaseAudioContext, Map<SpriteBankId, number>>(); // like the banks, per context
const RETRY_MS = 10_000; // every note asks for its bank, so a failed download must not start again on each
const banks = new WeakMap<BaseAudioContext, Map<SpriteBankId, DecodedBank>>();
const bankListeners = new Set<() => void>();

let guitarHitSeq = 0;
let pianoHitSeq = 0;
let bassHitSeq = 0;
const drumRr = new Map<DrumClipKind, number>();
let toneSubscribed = false;

function emitStatus() {
  for (const fn of bankListeners) fn();
}

function setStatus(bank: SpriteBankId, status: BankStatus) {
  if (statuses.get(bank) === status) return;
  statuses.set(bank, status);
  emitStatus();
}

export function getBankStatus(bank: SpriteBankId): BankStatus {
  return statuses.get(bank) ?? "idle";
}

export function subscribeSampleBanks(listener: () => void): () => void {
  bankListeners.add(listener);
  return () => {
    bankListeners.delete(listener);
  };
}

function ctxBanks(ctx: BaseAudioContext): Map<SpriteBankId, DecodedBank> {
  let m = banks.get(ctx);
  if (!m) {
    m = new Map();
    banks.set(ctx, m);
  }
  return m;
}

function failures(ctx: BaseAudioContext): Map<SpriteBankId, number> {
  let m = failedAt.get(ctx);
  if (!m) failedAt.set(ctx, (m = new Map()));
  return m;
}

function rawContext(): BaseAudioContext | null {
  try {
    return Tone.getContext().rawContext as BaseAudioContext;
  } catch {
    return null;
  }
}

function assetUrl(bank: SpriteBankId): string {
  const base = (import.meta.env.BASE_URL || "/").replace(/\/+$/, "/");
  return `${base}${SPRITE_PATHS[bank]}`;
}

/**
 * Slice a clip from a decoded sprite buffer and trim up to 45 ms of leading codec silence
 * so onset alignment is sample-accurate across Chrome, Safari, and Firefox regardless of MP3
 * priming delay.
 */
export function sliceSpriteClip(
  ctx: BaseAudioContext,
  sprite: AudioBuffer,
  startSec: number,
  durSec: number,
): AudioBuffer {
  const sr = sprite.sampleRate;
  const chCount = sprite.numberOfChannels;
  const nominalStart = Math.max(0, Math.floor(startSec * sr));
  const nominalLen = Math.max(1, Math.min(sprite.length - nominalStart, Math.ceil(durSec * sr)));

  // Find local peak within the clip to set an adaptive onset threshold (-46 dBFS relative)
  let peak = 0;
  const scanEnd = Math.min(sprite.length, nominalStart + nominalLen);
  for (let c = 0; c < chCount; c++) {
    const ch = sprite.getChannelData(c);
    for (let i = nominalStart; i < scanEnd; i += 4) {
      const a = Math.abs(ch[i]);
      if (a > peak) peak = a;
    }
  }

  let trimOffset = 0;
  if (peak > 1e-5) {
    const thresh = peak * 0.005; // ~ -46 dB
    const maxLead = Math.min(nominalLen - 1, Math.floor(sr * 0.045));
    for (let i = 0; i < maxLead; i++) {
      let hit = false;
      for (let c = 0; c < chCount; c++) {
        if (Math.abs(sprite.getChannelData(c)[nominalStart + i]) >= thresh) {
          hit = true;
          break;
        }
      }
      if (hit) {
        // Keep 1.5 ms of pre-transient attack air so picks and sticks stay crisp and natural
        trimOffset = Math.max(0, i - Math.floor(sr * 0.0015));
        break;
      }
    }
  }

  const startIdx = nominalStart + trimOffset;
  const outLen = Math.max(1, Math.min(sprite.length - startIdx, nominalLen - trimOffset));
  const out = ctx.createBuffer(chCount, outLen, sr);
  const fadeIn = Math.min(outLen, Math.floor(sr * 0.0012));
  const fadeOut = Math.min(outLen >> 1, Math.floor(sr * 0.008));

  for (let c = 0; c < chCount; c++) {
    const src = sprite.getChannelData(c);
    const dst = out.getChannelData(c);
    dst.set(src.subarray(startIdx, startIdx + outLen));
    for (let i = 0; i < fadeIn; i++) dst[i] *= i / fadeIn;
    for (let i = 0; i < fadeOut; i++) dst[outLen - 1 - i] *= i / fadeOut;
  }
  return out;
}

function decodeBankClips(ctx: BaseAudioContext, bank: SpriteBankId, sprite: AudioBuffer): DecodedBank {
  if (bank === "drums") {
    const map = new Map<DrumClipKind, DecodedDrum[]>();
    for (const clip of DRUM_SPRITES) {
      const hit = { gain: clip.gain, buffer: sliceSpriteClip(ctx, sprite, clip.start, clip.dur) };
      const list = map.get(clip.kind);
      if (list) list.push(hit);
      else map.set(clip.kind, [hit]);
    }
    return { drums: map };
  }
  const clips = PITCHED_SPRITES[bank];
  const pitched: DecodedPitched[] = clips.map((clip) => ({
    clip,
    buffer: sliceSpriteClip(ctx, sprite, clip.start, clip.dur),
  }));
  return { pitched };
}

/** Lazy-load and decode one sprite bank into the active AudioContext. Safe to call repeatedly. */
export function ensureSampleBank(bank: SpriteBankId): Promise<boolean> {
  const ctx = rawContext();
  if (!ctx || typeof fetch !== "function" || typeof ctx.decodeAudioData !== "function") {
    return Promise.resolve(false);
  }
  if (ctxBanks(ctx).has(bank)) {
    setStatus(bank, "ready");
    return Promise.resolve(true);
  }
  let loads = inflight.get(ctx);
  if (!loads) inflight.set(ctx, (loads = new Map()));
  const existing = loads.get(bank);
  if (existing) return existing;
  const failed = failures(ctx).get(bank);
  if (failed !== undefined && Date.now() - failed < RETRY_MS) return Promise.resolve(false);

  const current = () => rawContext() === ctx; // a context replaced meanwhile no longer speaks for the bank
  setStatus(bank, "loading");
  const promise = (async () => {
    try {
      const resp = await fetch(assetUrl(bank));
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const arr = await resp.arrayBuffer();
      const sprite = await ctx.decodeAudioData(arr);
      ctxBanks(ctx).set(bank, decodeBankClips(ctx, bank, sprite));
      failures(ctx).delete(bank);
      if (current()) setStatus(bank, "ready");
      return true;
    } catch {
      failures(ctx).set(bank, Date.now());
      if (current()) setStatus(bank, "error");
      return false;
    } finally {
      loads.delete(bank);
    }
  })();
  loads.set(bank, promise);
  return promise;
}

export function guitarBankForTone(tone: GuitarTone): SpriteBankId | null {
  if (tone === "steel") return "guitar-steel";
  if (tone === "nylon" || tone === "jazz") return "guitar-nylon";
  return null;
}

/** Non-blocking preload of the active guitar tone plus bass & studio drums. */
export function warmAudioBanks(tone: GuitarTone = readGuitarTone()): void {
  if (!toneSubscribed) {
    toneSubscribed = true;
    subscribeGuitarTone(() => {
      const next = readGuitarTone();
      const gBank = guitarBankForTone(next);
      if (gBank) void ensureSampleBank(gBank);
    });
  }
  if (tone === "synth") return;
  const gBank = guitarBankForTone(tone);
  if (gBank) void ensureSampleBank(gBank);
  void ensureSampleBank("bass");
  void ensureSampleBank("drums");
}

/** Wait briefly for the chosen guitar tone's sample bank (used by explicit preview/tone switches). */
export async function awaitGuitarToneReady(tone: GuitarTone = readGuitarTone(), timeoutMs = 1800): Promise<boolean> {
  const gBank = guitarBankForTone(tone);
  if (!gBank) return false;
  const load = ensureSampleBank(gBank);
  const timeout = new Promise<boolean>((resolve) => window.setTimeout(() => resolve(false), timeoutMs));
  return Promise.race([load, timeout]);
}

function pickNearest(
  entries: readonly DecodedPitched[],
  midi: number,
  wantLayer: "soft" | "firm" | "main",
): DecodedPitched | null {
  let best: DecodedPitched | null = null;
  let bestDist = Infinity;
  for (const e of entries) {
    if (e.clip.layer !== wantLayer) continue;
    const d = Math.abs(e.clip.midi - midi);
    if (d < bestDist) {
      bestDist = d;
      best = e;
    }
  }
  if (best) return best;
  for (const e of entries) {
    const d = Math.abs(e.clip.midi - midi);
    if (d < bestDist) {
      bestDist = d;
      best = e;
    }
  }
  return best;
}

/** Resolve a real CC0 guitar multisample if loaded, else null (caller falls back to DSP pluck). */
export function resolveGuitarSample(
  midi: number,
  velocity = 0.85,
  opts?: { tone?: GuitarTone; string?: number; fret?: number },
): ResolvedSample | null {
  const tone = opts?.tone ?? readGuitarTone();
  if (tone === "synth") return null;
  const ctx = rawContext();
  if (!ctx) return null;
  const bankId = guitarBankForTone(tone);
  if (!bankId) return null;
  const decoded = ctxBanks(ctx).get(bankId);
  if (!decoded?.pitched?.length) {
    void ensureSampleBank(bankId);
    return null;
  }

  const hit = guitarHitSeq++;
  // Soft layer for gentle notes or warm jazz tone; firm layer for accented steel/nylon notes
  const wantLayer: "soft" | "firm" =
    tone === "jazz"
      ? velocity > 0.88 ? "firm" : "soft"
      : velocity < 0.62 ? "soft" : "firm";

  const picked = pickNearest(decoded.pitched, midi, wantLayer);
  if (!picked) return null;

  const rate = Math.pow(2, (midi - picked.clip.midi) / 12);
  const detune = roundRobinDetune(hit, tone === "nylon" ? 0.9 : 1.0);
  const { filterHz, filterQ } = guitarFilterHz(midi, velocity, tone, {
    string: opts?.string,
    fret: opts?.fret,
  });
  // The jazz tone's dark filter takes some level with it
  const gainScale = picked.clip.gain * (tone === "jazz" ? 1.12 : 1);

  return {
    buffer: picked.buffer,
    rate,
    detune,
    filterHz,
    filterQ,
    gainScale,
  };
}

/** Resolve a real CC0 studio upright piano multisample if loaded, else null (caller falls back to DSP). */
export function resolvePianoSample(midi: number, velocity = 0.78): ResolvedSample | null {
  if (readGuitarTone() === "synth") return null;
  const ctx = rawContext();
  if (!ctx) return null;
  const decoded = ctxBanks(ctx).get("piano");
  if (!decoded?.pitched?.length) {
    void ensureSampleBank("piano");
    return null;
  }
  const hit = pianoHitSeq++;
  const wantLayer: "soft" | "firm" = velocity < 0.64 ? "soft" : "firm";
  const picked = pickNearest(decoded.pitched, midi, wantLayer);
  if (!picked) return null;
  const rate = Math.pow(2, (midi - picked.clip.midi) / 12);
  const detune = roundRobinDetune(hit, 0.75);
  const filterHz = Math.round(2800 + Math.max(0.2, Math.min(1, velocity)) * 5400);
  return {
    buffer: picked.buffer,
    rate,
    detune,
    filterHz,
    filterQ: 0.68,
    gainScale: picked.clip.gain,
  };
}

/** Resolve a real CC0 fingered bass multisample if loaded, else null (caller falls back to DSP). */
export function resolveBassSample(midi: number, velocity = 0.75): ResolvedSample | null {
  if (readGuitarTone() === "synth") return null;
  const ctx = rawContext();
  if (!ctx) return null;
  const decoded = ctxBanks(ctx).get("bass");
  if (!decoded?.pitched?.length) {
    void ensureSampleBank("bass");
    return null;
  }
  const hit = bassHitSeq++;
  const picked = pickNearest(decoded.pitched, midi, "main");
  if (!picked) return null;
  const rate = Math.pow(2, (midi - picked.clip.midi) / 12);
  const detune = roundRobinDetune(hit, 0.55);
  const filterHz = Math.round(950 + Math.max(0.2, Math.min(1, velocity)) * 1200);
  return {
    buffer: picked.buffer,
    rate,
    detune,
    filterHz,
    filterQ: 0.72,
    gainScale: picked.clip.gain,
  };
}

/** Resolve a round-robin CC0 studio drum/percussion hit if loaded, else null (caller falls back to DSP). */
export function resolveDrumSample(kind: DrumClipKind): ResolvedSample | null {
  if (readGuitarTone() === "synth") return null;
  const ctx = rawContext();
  if (!ctx) return null;
  const decoded = ctxBanks(ctx).get("drums");
  const list = decoded?.drums?.get(kind);
  if (!list?.length) {
    void ensureSampleBank("drums");
    return null;
  }
  const seq = drumRr.get(kind) ?? 0;
  drumRr.set(kind, seq + 1);
  const { buffer, gain } = list[seq % list.length];
  // Tiny micro-pitch variation (±10 cents) across hits makes repeated hats/shakers breathe organically
  const detune = roundRobinDetune(seq, kind === "kick" ? 2.5 : 5.5);
  return {
    buffer,
    rate: 1,
    detune,
    gainScale: gain,
  };
}

/** React hook reporting whether the selected guitar tone's sample bank is loading/ready. */
export function useToneBankStatus(tone: GuitarTone): BankStatus {
  const bank = guitarBankForTone(tone);
  return useSyncExternalStore(
    subscribeSampleBanks,
    () => (bank ? getBankStatus(bank) : "ready"),
    () => "idle",
  );
}

/** Test-only helper to clear cached status/counters. */
export function resetSampleBankForTests(): void {
  statuses.clear();
  inflight = new WeakMap();
  failedAt = new WeakMap();
  guitarHitSeq = 0;
  pianoHitSeq = 0;
  bassHitSeq = 0;
  drumRr.clear();
}
