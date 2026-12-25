import * as Tone from "tone";
import { ensureAudio } from "../audio/context";
import { ctxToPerf } from "../audio/latency";
import { awaitGuitarToneReady } from "../audio/sampleBank";
import { clickBuffer, harmonicBuffer, OneShots, padBuffer, type PlayOptions } from "../audio/samples";
import type { GuitarTone } from "../audio/tone";
import { playBass, playGuitar, playGuitarStrum } from "../audio/voices";
import { categoryRoomScale, createBus, speechVolume, type ManagedBus } from "../audio/volume";
import { hushWhisper, parseNoteWhisper, playWhisper } from "../audio/whisper";
import { mod } from "../musicTheory";

// Small sounds around the exercises: a soft chord under your own-pace playing, a bass note for the
// chord you're looking for, the next note when the player has gone quiet, a harmonic chime for a
// pass, a few bars of air between sessions, and (opt-in) a spoken cue for the next card.

let shots: OneShots | null = null;
let pads: OneShots | null = null; // the harmony pad, on its own so one chord can make way for the next
let out: ManagedBus | null = null;
let previewBus: ManagedBus | null = null;

const CUE_DB = -6;

const cueOpts = (opts: PlayOptions): PlayOptions => {
  if (!opts.room) return opts;
  const scaled = opts.room * categoryRoomScale("click", CUE_DB);
  return scaled > 1e-4 ? { ...opts, room: scaled } : { pan: opts.pan };
};

function ready(): { shots: OneShots; pads: OneShots; out: Tone.Volume; now: number } | null {
  try {
    ensureAudio();
    if (Tone.getContext().state !== "running") return null; // only after a click has unlocked audio
    shots ??= new OneShots();
    pads ??= new OneShots();
    out ??= createBus("click", CUE_DB);
    return { shots, pads, out: out.node, now: Tone.now() + 0.03 };
  } catch {
    return null;
  }
}

/** A warm strummed guitar chord preview so the player can dial in volume or hear a guitar tone. */
export async function previewSound(tone?: GuitarTone): Promise<void> {
  try {
    ensureAudio();
    await Tone.start();
    await awaitGuitarToneReady(tone, 1200);
    shots ??= new OneShots();
    previewBus ??= createBus("melody", -2);
    const now = Tone.now() + 0.03;
    const scale = categoryRoomScale("melody", -2);
    // Lush open Aadd9 guitar voicing: A2–E3–B3–C#4–E4
    const notes = [45, 52, 59, 61, 64];
    playGuitarStrum(shots, notes, previewBus.node, now, 0.62, 1.9, 0.48, {
      tone,
      direction: "down",
      spanS: 0.088,
      panSpread: 0.22,
      ...(scale > 1e-4 ? { room: 0.26 * scale } : {}),
    });
  } catch {
    /* audio unavailable */
  }
}

/** A quiet sustained chord: the harmony under notes played at your own pace. The chord before it dies away first, so two never ring into each other. */
export function padChord(midis: number[]) {
  const a = ready();
  if (!a) return;
  a.pads.stopAll(0.08);
  const sorted = [...midis].sort((x, y) => x - y);
  const mid = (sorted.length - 1) / 2;
  sorted.forEach((m, i) => {
    const pan = sorted.length > 1 ? ((i - mid) / Math.max(1, mid)) * 0.22 : 0;
    a.pads.play(padBuffer(m), a.out, a.now + 0.05 + i * 0.022, 0.22, undefined, 0.25, cueOpts({ pan, room: 0.32 }));
  });
}

export function bassHint(midi: number) {
  const a = ready();
  if (a) playBass(a.shots, midi, a.out, a.now, 0.62, 1.7, 0.22, cueOpts({ room: 0.1 }));
}

/** The note that is waited for, quietly: for a player who has stopped. */
export function hintNote(midi: number) {
  const a = ready();
  if (a) playGuitar(a.shots, midi, a.out, a.now, 0.54, 1.6, 0.35, cueOpts({ room: 0.28 }));
}

/** A soft click to be heard `ms` from now (the output's own delay is taken off). False when that is too soon. */
export function tickIn(ms: number): boolean {
  const a = ready();
  if (!a) return false;
  const ctx = Tone.getContext().rawContext as AudioContext;
  const lead = ms / 1000 - (ctxToPerf(ctx, ctx.currentTime) - performance.now()) / 1000;
  if (lead < 0.01) return false;
  a.shots.play(clickBuffer(false), a.out, ctx.currentTime + lead, 0.52, undefined, 0.04, cueOpts({ room: 0.05 }));
  return true;
}

export function chime(good: boolean) {
  const a = ready();
  if (!a) return;
  const notes = good ? [76, 79, 84] : [64, 60];
  notes.forEach((m, i) => {
    const pan = good ? (i - 1) * 0.18 : (i - 0.5) * 0.12;
    a.shots.play(harmonicBuffer(m), a.out, a.now + i * 0.095, good ? 0.48 : 0.28, 1.5, 0.4, cueOpts({ pan, room: 0.38 }));
  });
}

/** Two high notes, barely there: a take that came out clean. */
export function glint() {
  const a = ready();
  if (a) [84, 91].forEach((m, i) => a.shots.play(harmonicBuffer(m), a.out, a.now + i * 0.075, 0.24, 1.1, 0.35, cueOpts({ pan: i ? 0.16 : -0.16, room: 0.44 })));
}

/** A quiet rising fifth when a clean pass lifts the tempo a notch. */
export function lift() {
  const a = ready();
  if (a) [79, 86].forEach((m, i) => a.shots.play(harmonicBuffer(m), a.out, a.now + i * 0.07, 0.24, 1.0, 0.32, cueOpts({ pan: i ? 0.14 : -0.14, room: 0.38 })));
}

/**
 * A key-aware acoustic overtone shimmer for Free Play pocket milestones & personal bests:
 * pitched softly to the active tonic's octave + fifth (+ ninth on records) so it blends seamlessly
 * into whatever key the guitarist is riding.
 */
export function shimmer(tonicPc?: number, record = false) {
  const a = ready();
  if (!a) return;
  const base = tonicPc !== undefined ? 72 + mod(tonicPc) : 76;
  const notes = record ? [base, base + 7, base + 12, base + 14] : [base, base + 7, base + 12];
  notes.forEach((m, i) => {
    const pan = notes.length > 1 ? ((i / (notes.length - 1)) * 2 - 1) * 0.24 : 0;
    a.shots.play(
      harmonicBuffer(m),
      a.out,
      a.now + i * (record ? 0.085 : 0.105),
      record ? 0.28 : 0.19,
      record ? 1.8 : 1.35,
      0.45,
      cueOpts({ pan, room: 0.48 }),
    );
  });
}

/**
 * A few bars of air between sessions: the home chord opened out slowly, then its fourth and
 * back. Returns how long it lasts, in ms (0 when audio isn't running).
 */
export function interlude(tonic: number, minor: boolean): number {
  const a = ready();
  if (!a) return 0;
  const root = 48 + mod(tonic - 48); // C3..B3
  const third = minor ? 3 : 4;
  const home = [0, 7, 12 + third, 19, 24 + 2];
  const away = minor ? [-4, 3, 12, 15 + 4] : [5, 12, 17 + 4, 24];
  const step = 0.16;
  let t = a.now + 0.2;
  const strum = (ivs: number[], gain: number, last = false) => {
    const mid = (ivs.length - 1) / 2;
    const lasts = ivs.length * step + 0.35;
    ivs.forEach((iv, i) => {
      const pan = ((i - mid) / Math.max(1, mid)) * 0.18;
      playGuitar(a.shots, root + iv, a.out, t + i * step, gain, last ? 3.0 : lasts - i * step, last ? 0.9 : 0.5, cueOpts({ pan, room: 0.34 }));
    });
    a.shots.play(padBuffer(root + ivs[0]), a.out, t, 0.16, last ? 2.8 : lasts, last ? 0.85 : 0.5, cueOpts({ room: 0.36 }));
    t += lasts; // one chord makes way for the next: all fourteen strings together would clash
  };
  strum(home, 0.36);
  strum(away, 0.28);
  strum([0, 7, 12 + third, 19, 24], 0.32, true);
  return Math.round((t - a.now) * 1000 + 900);
}

export function hush() {
  shots?.stopAll();
  pads?.stopAll();
  hushWhisper();
}

/**
 * Speaks a note name via the velvet Kokoro whisper sprite, or a longer card title softly.
 * Single note names never invoke the jarring browser robot speech engine.
 */
export function say(text: string) {
  try {
    const vol = speechVolume();
    if (vol <= 0) return;
    const whisperKey = parseNoteWhisper(text);
    if (whisperKey) {
      void playWhisper(whisperKey);
      return;
    }
    const synth = window.speechSynthesis;
    if (!synth) return;
    synth.cancel();
    const spoken = text
      .replace(/iiø?–V–[Ii]/g, "two five one")
      .replace(/V–[Ii]/g, "five one")
      .replace(/(\d)–(\d)/g, "$1 to $2")
      .replace(/([A-G])♭/g, "$1 flat")
      .replace(/([A-G])♯/g, "$1 sharp")
      .replace(/Δ7/g, " major seven")
      .replace(/ø7/g, " half diminished")
      .replace(/m7/g, " minor seven")
      .replace(/·/g, ",")
      .replace(/–/g, " ");
    const u = new SpeechSynthesisUtterance(spoken);
    u.rate = 0.96;
    u.volume = vol * 0.85;
    synth.speak(u);
  } catch {
    // no speech here
  }
}
