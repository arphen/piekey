import type * as Tone from "tone";
import { guitarFilterHz, roundRobinDetune, strumChord } from "./humanize";
import { pluckBuffer } from "./pluck";
import {
  resolveBassSample,
  resolveDrumSample,
  resolveGuitarSample,
  resolvePianoSample,
} from "./sampleBank";
import * as samples from "./samples";
import type { OneShots, PlayOptions } from "./samples";
import type { DrumClipKind } from "./spriteManifest";
import { readGuitarTone, type GuitarTone } from "./tone";

// High-level studio voice dispatchers: play real CC0 multi-samples when decoded and seamlessly
// fall back to Piekey's procedural DSP buffers while loading, in Synth mode, or in unit tests.
// Calling `shots.play(...)` keeps every existing test mock of OneShots compatible.

let fallbackGuitarSeq = 0;

export interface GuitarPlayOptions extends PlayOptions {
  tone?: GuitarTone;
  /** Optional 1-based guitar string (1 = high E .. 6 = low E) for string-aware warmth. */
  string?: number;
  /** Optional fret number (0 = open) for neck-position warmth. */
  fret?: number;
}

export function playGuitar(
  shots: OneShots,
  midi: number,
  out: Tone.ToneAudioNode,
  time: number,
  velocity = 0.85,
  dur?: number,
  release = 0.12,
  opts?: GuitarPlayOptions,
): void {
  const tone = opts?.tone ?? readGuitarTone();
  const sample = resolveGuitarSample(midi, velocity, {
    tone,
    string: opts?.string,
    fret: opts?.fret,
  });
  if (sample) {
    shots.play(sample.buffer, out, time, velocity * sample.gainScale, dur, release, {
      pan: opts?.pan,
      room: opts?.room,
      rate: sample.rate,
      detune: sample.detune,
      filterHz: opts?.filterHz ?? sample.filterHz,
      filterQ: opts?.filterQ ?? sample.filterQ,
    });
    return;
  }
  const hit = fallbackGuitarSeq++;
  const { filterHz, filterQ } = guitarFilterHz(midi, velocity, tone, {
    string: opts?.string,
    fret: opts?.fret,
  });
  shots.play(pluckBuffer(midi), out, time, velocity, dur, release, {
    pan: opts?.pan,
    room: opts?.room,
    detune: roundRobinDetune(hit, 0.9),
    filterHz: opts?.filterHz ?? filterHz,
    filterQ: opts?.filterQ ?? filterQ,
  });
}

export interface StrumPlayOptions extends GuitarPlayOptions {
  direction?: "down" | "up";
  spanS?: number;
  panSpread?: number;
}

export function playGuitarStrum(
  shots: OneShots,
  midis: readonly number[],
  out: Tone.ToneAudioNode,
  time: number,
  velocity = 0.58,
  dur?: number,
  release = 0.22,
  opts?: StrumPlayOptions,
): void {
  const notes = strumChord(midis, {
    direction: opts?.direction,
    spanS: opts?.spanS,
    baseVel: velocity,
    panSpread: opts?.panSpread,
  });
  for (const n of notes) {
    playGuitar(shots, n.midi, out, time + n.offsetS, n.velocity, dur, release, {
      ...opts,
      pan: (opts?.pan ?? 0) + n.pan,
    });
  }
}

export function playPiano(
  shots: OneShots,
  midi: number,
  out: Tone.ToneAudioNode,
  time: number,
  velocity = 0.72,
  dur?: number,
  release = 0.42,
  opts?: PlayOptions,
): void {
  const sample = resolvePianoSample(midi, velocity);
  if (sample) {
    shots.play(sample.buffer, out, time, velocity * sample.gainScale, dur, release, {
      pan: opts?.pan,
      room: opts?.room,
      rate: sample.rate,
      detune: sample.detune,
      filterHz: opts?.filterHz ?? sample.filterHz,
      filterQ: opts?.filterQ ?? sample.filterQ,
    });
    return;
  }
  shots.play(samples.pianoBuffer(midi), out, time, velocity, dur, release, opts);
}

export function playBass(
  shots: OneShots,
  midi: number,
  out: Tone.ToneAudioNode,
  time: number,
  velocity = 0.75,
  dur?: number,
  release = 0.14,
  opts?: PlayOptions,
): void {
  const sample = resolveBassSample(midi, velocity);
  if (sample) {
    shots.play(sample.buffer, out, time, velocity * sample.gainScale, dur, release, {
      pan: opts?.pan,
      room: opts?.room,
      rate: sample.rate,
      detune: sample.detune,
      filterHz: opts?.filterHz ?? sample.filterHz,
      filterQ: opts?.filterQ ?? sample.filterQ,
    });
    return;
  }
  shots.play(samples.bassBuffer(midi), out, time, velocity, dur, release, opts);
}

function fallbackDrumBuffer(kind: DrumClipKind): AudioBuffer {
  if (kind === "kick") return samples.kickBuffer();
  if (kind === "ride") return samples.rideBuffer();
  if (kind === "rim") {
    try {
      return samples.rimBuffer();
    } catch {
      return samples.hatBuffer();
    }
  }
  if (kind === "shaker") {
    try {
      return samples.shakerBuffer();
    } catch {
      return samples.hatBuffer();
    }
  }
  return samples.hatBuffer();
}

export function playDrum(
  shots: OneShots,
  kind: DrumClipKind,
  out: Tone.ToneAudioNode,
  time: number,
  velocity = 0.7,
  release = 0.05,
  opts?: PlayOptions,
): void {
  const sample = resolveDrumSample(kind);
  if (sample) {
    shots.play(sample.buffer, out, time, velocity * sample.gainScale, undefined, release, {
      pan: opts?.pan,
      room: opts?.room,
      rate: sample.rate,
      detune: sample.detune,
    });
    return;
  }
  shots.play(fallbackDrumBuffer(kind), out, time, velocity, undefined, release, opts);
}
