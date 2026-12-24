import * as Tone from "tone";
import { ensureAudio } from "../audio/context";
import type { TrackChunk } from "../tunes/usePlayback";

/**
 * Optional external backing audio track (MP3 / WAV / M4A / OGG) synchronized to Sing mode's
 * beat clock. Plays through Piekey's shared AudioContext & master destination so volume and
 * output device routing stay unified.
 */
export interface LoadedBackingAudio {
  name: string;
  durationS: number;
  buffer: AudioBuffer;
}

const audioContext = () => Tone.getContext().rawContext as AudioContext;

export async function decodeBackingAudioFile(file: File): Promise<LoadedBackingAudio> {
  if (file.size > 120 * 1024 * 1024) {
    throw new Error("Choose an audio file smaller than 120 MB.");
  }
  ensureAudio();
  const ctx = audioContext();
  if (!ctx) throw new Error("Audio engine is unavailable in this browser.");
  const arrayBuf = await file.arrayBuffer();
  const buffer = await ctx.decodeAudioData(arrayBuf.slice(0));
  return { name: file.name, durationS: buffer.duration, buffer };
}

/**
 * Where in the recording a chart beat sits, in seconds. The chart runs at its own tempo; a positive
 * offset means the recording has that much before the chart's first bar.
 */
export function trackPosition(beat: number, baseBpm: number, offsetMs: number): number {
  return (beat * 60) / Math.max(20, baseBpm) + offsetMs / 1000;
}

const rateFor = (spb: number, baseBpm: number) => Math.max(0.25, Math.min(4, 60 / spb / Math.max(20, baseBpm)));

/**
 * Follows the band's own schedule (`PlaybackMix.track`) instead of starting beside it, so the
 * recording lands on the same clock, comes round with a loop and follows a tempo change.
 */
export class BackingAudioPlayer {
  private source: AudioBufferSourceNode | null = null;
  private gain: GainNode | null = null;
  private volume = 0.85;
  private track: { buffer: AudioBuffer; baseBpm: number; offsetMs: number } | null = null;
  private anchor: TrackChunk | null = null;

  setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1.2, vol));
    if (this.gain) this.gain.gain.value = this.volume;
  }

  /** The recording and how it sits against the chart. A change of offset is heard at once. */
  setTrack(track: { buffer: AudioBuffer; baseBpm: number; offsetMs: number } | null): void {
    const moved = Boolean(track && this.track && track.buffer === this.track.buffer && track.offsetMs !== this.track.offsetMs);
    this.track = track;
    if (!track) this.stop();
    else if (moved && this.anchor && this.source) {
      const ctx = audioContext();
      if (!ctx) return;
      const a = this.anchor;
      // Before the chart is under way the first start simply moves; after that, cut across just ahead of now.
      const time = Math.max(a.time, ctx.currentTime + 0.03);
      this.begin({ ...a, beat: a.beat + (time - a.time) / a.spb, time });
    }
  }

  follow = (chunk: TrackChunk): void => {
    if (!this.track) return;
    if (!this.anchor || !this.source || this.anchor.pass !== chunk.pass) return this.begin(chunk);
    if (Math.abs(this.anchor.spb - chunk.spb) > 1e-6) {
      this.source.playbackRate.setValueAtTime(rateFor(chunk.spb, this.track.baseBpm), chunk.time);
      this.anchor = chunk;
    }
  };

  private begin(chunk: TrackChunk): void {
    const ctx = audioContext();
    const track = this.track;
    if (!ctx || !track) return;
    this.release(chunk.time);
    const src = ctx.createBufferSource();
    src.buffer = track.buffer;
    const rate = rateFor(chunk.spb, track.baseBpm);
    src.playbackRate.value = rate;
    const gain = ctx.createGain();
    gain.gain.value = this.volume;
    src.connect(gain);
    // Through Tone's master destination, so volume control and output device work automatically
    Tone.connect(gain, Tone.getDestination());
    const at = trackPosition(chunk.beat, track.baseBpm, track.offsetMs);
    if (at < 0) src.start(chunk.time - at / rate, 0);
    else if (at < track.buffer.duration) src.start(chunk.time, at);
    this.source = src;
    this.gain = gain;
    this.anchor = chunk;
  }

  /** Let go of the current source, at context time `at` or now. */
  private release(at?: number): void {
    const { source, gain } = this;
    this.source = null;
    this.gain = null;
    if (!source) return;
    source.onended = () => {
      source.disconnect();
      gain?.disconnect();
    };
    try {
      if (at === undefined) source.stop();
      else source.stop(at);
    } catch {
      source.disconnect(); // never started: past the end of the recording
      gain?.disconnect();
    }
  }

  stop(): void {
    this.release();
    this.anchor = null;
  }
}
