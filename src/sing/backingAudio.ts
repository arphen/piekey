import * as Tone from "tone";
import { ensureAudio } from "../audio/context";
import { MAKEUP_TRIM } from "../audio/volume";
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
  const buffer = await ctx.decodeAudioData(await file.arrayBuffer());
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
  private sounding = new Map<AudioBufferSourceNode, number>(); // every source not yet over, and when it is due to stop
  private gain: GainNode | null = null;
  private volume = 0.85;
  private track: { buffer: AudioBuffer; baseBpm: number; offsetMs: number } | null = null;
  private anchor: TrackChunk | null = null;
  private until: number | null = null; // this pass falls silent here, for the turnaround

  setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1.2, vol));
    if (this.gain) this.gain.gain.value = this.volume * MAKEUP_TRIM;
  }

  /** The recording and how it sits against the chart. Another recording or offset is heard at once. */
  setTrack(track: { buffer: AudioBuffer; baseBpm: number; offsetMs: number } | null): void {
    const moved = Boolean(track && (!this.track || track.buffer !== this.track.buffer || track.offsetMs !== this.track.offsetMs || track.baseBpm !== this.track.baseBpm));
    this.track = track;
    // The place in the chart is kept, so a recording chosen halfway through the song comes in where the song is
    if (!track) this.release();
    else if (moved && this.anchor) {
      const ctx = audioContext();
      if (!ctx) return;
      const a = this.anchor;
      // Before the chart is under way the first start simply moves; after that, cut across just ahead of now.
      const time = Math.max(a.time, ctx.currentTime + 0.03);
      // In the turnaround there is nothing to cut across: the next pass starts with the new settings
      if (this.until !== null && time >= this.until) return;
      this.begin({ ...a, beat: a.beat + (time - a.time) / a.spb, time });
    }
  }

  follow = (chunk: TrackChunk): void => {
    if (!this.anchor || this.anchor.pass !== chunk.pass) {
      this.until = null;
      this.anchor = chunk;
      this.begin(chunk);
    } else if (Math.abs(this.anchor.spb - chunk.spb) > 1e-6) {
      if (this.track) {
        // Still ahead of the recording's first sample: the new tempo moves its start as well
        if (trackPosition(chunk.beat, this.track.baseBpm, this.track.offsetMs) < 0) this.begin(chunk);
        this.source?.playbackRate.setValueAtTime(rateFor(chunk.spb, this.track.baseBpm), chunk.time);
      }
      this.anchor = chunk;
    }
    if (chunk.until !== undefined) {
      this.until = chunk.until;
      if (this.source) this.stopAt(this.source, chunk.until);
    }
  };

  private begin(chunk: TrackChunk): void {
    const ctx = audioContext();
    const track = this.track;
    if (!ctx || !track) return;
    this.release(chunk.time);
    this.anchor = chunk;
    const rate = rateFor(chunk.spb, track.baseBpm);
    const at = trackPosition(chunk.beat, track.baseBpm, track.offsetMs);
    if (at >= track.buffer.duration) return; // the recording is over by here
    const startAt = at < 0 ? chunk.time - at / rate : chunk.time;
    if (this.until !== null && startAt >= this.until) return; // nor before this pass falls silent
    const src = ctx.createBufferSource();
    src.buffer = track.buffer;
    src.playbackRate.value = rate;
    const gain = ctx.createGain();
    gain.gain.value = this.volume * MAKEUP_TRIM;
    src.connect(gain);
    // Through Tone's master destination, so volume control and output device work automatically
    Tone.connect(gain, Tone.getDestination());
    src.onended = () => {
      this.sounding.delete(src);
      src.disconnect();
      gain.disconnect();
    };
    src.start(startAt, Math.max(0, at));
    this.sounding.set(src, Infinity);
    if (this.until !== null) this.stopAt(src, this.until);
    this.source = src;
    this.gain = gain;
  }

  private stopAt(source: AudioBufferSourceNode, time: number): void {
    this.sounding.set(source, time);
    try {
      source.stop(time);
    } catch {
      this.sounding.delete(source);
    }
  }

  /** Let go of the current source at context time `at` (left out: at once), or earlier where it was to fall silent already. */
  private release(at = 0): void {
    const { source } = this;
    this.source = null;
    this.gain = null;
    const due = source && this.sounding.get(source);
    if (source && due != null) this.stopAt(source, Math.min(at, due));
  }

  stop(): void {
    // Also one that was let go of but plays on until the next pass
    for (const source of this.sounding.keys()) {
      try {
        source.stop();
      } catch {
        // over already; its `ended` is on the way
      }
    }
    this.sounding.clear();
    this.source = null;
    this.gain = null;
    this.anchor = null;
    this.until = null;
  }
}
