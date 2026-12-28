import * as Tone from "tone";
import { ensureAudio } from "../audio/context";
import { pluckBuffer } from "../audio/pluck";
import { ensureSampleBank } from "../audio/sampleBank";
import { bassBuffer, keysBuffer, OneShots, pianoBuffer } from "../audio/samples";
import { readGuitarTone } from "../audio/tone";
import { playBass, playGuitar, playGuitarStrum, playPiano } from "../audio/voices";
import { categoryRoomScale, createBus } from "../audio/volume";
import type { PlayedDir } from "./intervals";
import { voiceProgression, type Voicing } from "./theory";

export type Instrument = "piano" | "keys" | "guitar";

export interface PlayEvent {
  /** seconds from start */
  at: number;
  dur: number;
  voicing: Voicing;
  /** answer slot this chord belongs to, -1 for context (cadence, home reference) */
  slot: number;
  bassOnly?: boolean;
}

export interface NoteEvent {
  /** seconds from start */
  at: number;
  /** note sustain before gentle release */
  dur: number;
  /** MIDI pitches sounding together (1 for melodic note, 2 for harmonic dyad) */
  midis: number[];
  /** visual cue slot: 0 = first note, 1 = second note, 2 = harmonic dyad, -1 = neutral */
  slot: number;
  /** velocity 0..1 */
  vel?: number;
}

export interface Phrase {
  ids: string[];
  /** slot index of ids[0]; -1 marks the phrase as context */
  slotBase: number;
  /** relative chord length (1 = one chord at the current tempo) */
  len?: number;
  bassOnly?: boolean;
  /** silence after the phrase, in chord lengths */
  gap?: number;
}

/** Lay phrases end to end with continuous voice leading across them. */
export function buildEvents(phrases: Phrase[], keyPc: number, secPerChord: number): PlayEvent[] {
  const out: PlayEvent[] = [];
  let t = 0;
  let prev: Voicing | undefined;
  for (const p of phrases) {
    const len = (p.len ?? 1) * secPerChord;
    const voicings = voiceProgression(p.ids, keyPc, prev);
    voicings.forEach((v, i) => {
      out.push({ at: t, dur: len, voicing: v, slot: p.slotBase < 0 ? -1 : p.slotBase + i, bassOnly: p.bassOnly });
      t += len;
    });
    prev = voicings[voicings.length - 1];
    t += (p.gap ?? 0) * secPerChord;
  }
  return out;
}

/**
 * Build expressive interval note events.
 * For melodic intervals, note 1 gently sustains underneath note 2 (like a soft piano damper pedal)
 * so the ear hears both melodic contour AND true acoustic resonance.
 */
export function buildIntervalEvents(
  rootMidi: number,
  targetMidi: number,
  dir: PlayedDir,
  stepSec = 0.62,
): NoteEvent[] {
  if (dir === "harmonic") {
    return [{ at: 0, dur: Math.max(1.4, stepSec * 2.1), midis: [rootMidi, targetMidi], slot: 2, vel: 0.78 }];
  }
  const gap = Math.max(0.36, Math.min(1.15, stepSec));
  const ring = Math.max(1.25, gap * 1.9);
  return [
    { at: 0, dur: gap + 0.52, midis: [rootMidi], slot: 0, vel: 0.84 },
    { at: gap, dur: ring, midis: [targetMidi], slot: 1, vel: 0.9 },
  ];
}

/** Play two intervals back to back from the exact same root note so the ear hears the exact difference. */
export function buildIntervalContrastEvents(
  rootMidi: number,
  targetA: number,
  targetB: number,
  dir: PlayedDir,
  stepSec = 0.56,
): NoteEvent[] {
  const first = buildIntervalEvents(rootMidi, targetA, dir, stepSec);
  const offset = totalNoteDuration(first) + 0.34;
  const second = buildIntervalEvents(rootMidi, targetB, dir, stepSec).map((e) => ({
    ...e,
    at: e.at + offset,
    slot: e.slot >= 0 ? e.slot + 10 : -1,
  }));
  return [...first, ...second];
}

export function totalDuration(events: PlayEvent[]): number {
  return events.reduce((m, e) => Math.max(m, e.at + e.dur), 0);
}

export function totalNoteDuration(events: NoteEvent[]): number {
  return events.reduce((m, e) => Math.max(m, e.at + e.dur), 0);
}

/** Subtle stereo bench pan: lower notes slightly left, upper notes slightly right. */
function benchPan(midi: number, spread = 0.22): number {
  return Math.max(-spread, Math.min(spread, ((midi - 60) / 28) * spread));
}

const BUS_DB = -1.5;

class Voices {
  bus = createBus("band", BUS_DB);
  shots = new OneShots();

  get out() {
    return this.bus.node;
  }

  prepare(events: PlayEvent[], instrument: Instrument) {
    for (const e of events) {
      bassBuffer(e.voicing.bass);
      if (e.bassOnly) continue;
      if (instrument === "piano") {
        pianoBuffer(e.voicing.bass);
        for (const m of e.voicing.upper) pianoBuffer(m);
      } else if (instrument === "keys") {
        for (const m of e.voicing.upper) keysBuffer(m);
      } else {
        pluckBuffer(e.voicing.bass + 12);
        for (const m of e.voicing.upper) pluckBuffer(m);
      }
    }
  }

  prepareNotes(events: NoteEvent[], instrument: Instrument) {
    for (const e of events) {
      for (const m of e.midis) {
        if (instrument === "piano") pianoBuffer(m);
        else if (instrument === "keys") keysBuffer(m);
        else pluckBuffer(m);
      }
    }
  }

  strum(notes: number[], time: number, spread: number, vel: number, dur: number, direction: "down" | "up" = "down") {
    const room = 0.32 * categoryRoomScale("band", BUS_DB);
    playGuitarStrum(this.shots, notes, this.out, time, vel, dur, 0.36, {
      ...(room > 1e-4 ? { room } : {}),
      direction,
      spanS: Math.max(0.02, (notes.length - 1) * spread),
      panSpread: 0.18,
    });
  }

  stop() {
    this.shots.stopAll(0.035);
  }

  dispose() {
    this.shots.stopAll(0.02);
    this.bus.dispose();
  }
}

/**
 * Small lookahead scheduler on top of the audio clock, so playback can be stopped instantly
 * without touching the shared Tone transport the practice player uses.
 */
export class EarEngine {
  private v: Voices | null = null;
  private timer: number | null = null;
  private uiTimers: number[] = [];
  private finish: (() => void) | null = null;
  private gen = 0;
  private disposed = false;
  instrument: Instrument = "piano";

  private async ready(token: number): Promise<Voices | null> {
    ensureAudio();
    await Tone.start();
    if (this.disposed || this.gen !== token) return null;
    if (this.instrument === "piano" && readGuitarTone() !== "synth") void ensureSampleBank("piano");
    if (!this.v) this.v = new Voices();
    return this.v;
  }

  async play(events: PlayEvent[], onSlot?: (slot: number | null) => void): Promise<void> {
    this.stop();
    const token = this.gen;
    const v = await this.ready(token);
    if (!v) return;
    v.prepare(events, this.instrument);
    const t0 = Tone.now() + 0.08;
    let i = 0;
    const tick = () => {
      const horizon = Tone.now() + 0.2;
      while (i < events.length && t0 + events[i].at < horizon) {
        this.sound(v, events[i], t0 + events[i].at);
        i++;
      }
      if (i >= events.length && this.timer !== null) {
        window.clearInterval(this.timer);
        this.timer = null;
      }
    };
    this.timer = window.setInterval(tick, 40);
    tick();
    const startMs = (t0 - Tone.now()) * 1000;
    for (const e of events) {
      this.uiTimers.push(window.setTimeout(() => onSlot?.(e.slot), startMs + e.at * 1000));
    }
    return new Promise((resolve) => {
      this.finish = () => {
        onSlot?.(null);
        resolve();
      };
      this.uiTimers.push(window.setTimeout(() => this.done(), startMs + totalDuration(events) * 1000 + 180));
    });
  }

  async playNotes(events: NoteEvent[], onSlot?: (slot: number | null) => void): Promise<void> {
    this.stop();
    const token = this.gen;
    const v = await this.ready(token);
    if (!v) return;
    v.prepareNotes(events, this.instrument);
    const t0 = Tone.now() + 0.06;
    let i = 0;
    const tick = () => {
      const horizon = Tone.now() + 0.2;
      while (i < events.length && t0 + events[i].at < horizon) {
        this.soundNote(v, events[i], t0 + events[i].at);
        i++;
      }
      if (i >= events.length && this.timer !== null) {
        window.clearInterval(this.timer);
        this.timer = null;
      }
    };
    this.timer = window.setInterval(tick, 35);
    tick();
    const startMs = (t0 - Tone.now()) * 1000;
    for (const e of events) {
      this.uiTimers.push(window.setTimeout(() => onSlot?.(e.slot), startMs + e.at * 1000));
    }
    return new Promise((resolve) => {
      this.finish = () => {
        onSlot?.(null);
        resolve();
      };
      this.uiTimers.push(window.setTimeout(() => this.done(), startMs + totalNoteDuration(events) * 1000 + 140));
    });
  }

  private done() {
    const f = this.finish;
    this.finish = null;
    f?.();
  }

  private soundNote(v: Voices, e: NoteEvent, time: number) {
    const scale = categoryRoomScale("band", BUS_DB);
    const dyad = e.midis.length > 1;
    const baseVel = e.vel ?? 0.85;
    e.midis.forEach((m, k) => {
      const microRoll = dyad ? k * 0.006 : 0;
      const pan = dyad
        ? (k === 0 ? -0.14 : 0.14)
        : benchPan(m, 0.2);
      if (this.instrument === "piano") {
        const vel = (dyad ? 0.62 : 0.78) * baseVel;
        const room = 0.38 * scale;
        playPiano(v.shots, m, v.out, time + microRoll, vel, e.dur, 0.52, room > 1e-4 ? { pan, room } : { pan });
      } else if (this.instrument === "keys") {
        const vel = (dyad ? 0.5 : 0.64) * baseVel;
        const room = 0.36 * scale;
        v.shots.play(keysBuffer(m), v.out, time + microRoll, vel, e.dur, 0.45, room > 1e-4 ? { pan, room } : { pan });
      } else {
        const vel = (dyad ? 0.68 : 0.86) * baseVel;
        const room = 0.34 * scale;
        playGuitar(v.shots, m, v.out, time + microRoll * 2, vel, e.dur + 0.15, 0.42, room > 1e-4 ? { pan, room } : { pan });
      }
    });
  }

  private sound(v: Voices, e: PlayEvent, time: number) {
    const hold = Math.max(0.28, e.dur - 0.02);
    const scale = categoryRoomScale("band", BUS_DB);
    if (e.bassOnly) {
      const room = 0.2 * scale;
      if (this.instrument === "piano") {
        playPiano(v.shots, e.voicing.bass, v.out, time, 0.78, hold, 0.3, room > 1e-4 ? { pan: -0.06, room } : { pan: -0.06 });
      } else {
        playBass(v.shots, e.voicing.bass, v.out, time, 0.78, hold, 0.3, room > 1e-4 ? { pan: -0.06, room } : { pan: -0.06 });
      }
      return;
    }
    if (this.instrument === "piano") {
      // Rich acoustic piano: warm left-hand bass + gently rolled right-hand upper voicing
      const room = 0.34 * scale;
      playPiano(v.shots, e.voicing.bass, v.out, time, 0.58, hold + 0.08, 0.46, room > 1e-4 ? { pan: benchPan(e.voicing.bass, 0.24), room } : { pan: benchPan(e.voicing.bass, 0.24) });
      // Subtle upright warmth underneath for clear root tracking on small speakers
      playBass(v.shots, e.voicing.bass, v.out, time, 0.24, hold, 0.24, scale > 1e-4 ? { room: 0.08 * scale } : undefined);
      e.voicing.upper.forEach((m, k) => {
        const pan = benchPan(m, 0.24);
        playPiano(v.shots, m, v.out, time + 0.008 + k * 0.013, 0.4, hold + 0.06, 0.46, room > 1e-4 ? { pan, room } : { pan });
      });
    } else if (this.instrument === "keys") {
      playBass(v.shots, e.voicing.bass, v.out, time, 0.7, hold, 0.22, scale > 1e-4 ? { room: 0.1 * scale } : undefined);
      const mid = (e.voicing.upper.length - 1) / 2;
      e.voicing.upper.forEach((m, k) => {
        const pan = e.voicing.upper.length > 1 ? ((k - mid) / Math.max(1, mid)) * 0.2 : 0;
        v.shots.play(keysBuffer(m), v.out, time + k * 0.015, 0.36, hold + 0.04, 0.38, scale > 1e-4 ? { pan, room: 0.32 * scale } : { pan });
      });
    } else {
      playBass(v.shots, e.voicing.bass, v.out, time, 0.62, hold, 0.2, scale > 1e-4 ? { room: 0.08 * scale } : undefined);
      // down-strum on the chord, a lighter up-strum halfway through longer chords
      const strings = [e.voicing.bass + 12, ...e.voicing.upper];
      v.strum(strings, time, 0.022, 0.64, hold + 0.12, "down");
      if (e.dur >= 1) v.strum(e.voicing.upper, time + e.dur / 2, 0.014, 0.4, hold * 0.55, "up");
    }
  }

  stop() {
    this.gen++;
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
    for (const t of this.uiTimers) window.clearTimeout(t);
    this.uiTimers = [];
    this.v?.stop();
    this.done();
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.v?.dispose();
    this.v = null;
  }
}
