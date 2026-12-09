import * as Tone from "tone";
import { ensureAudio } from "../audio/context";
import { nativeContext } from "../audio/latency";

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

export async function decodeBackingAudioFile(file: File): Promise<LoadedBackingAudio> {
  if (file.size > 120 * 1024 * 1024) {
    throw new Error("Choose an audio file smaller than 120 MB.");
  }
  ensureAudio();
  const ctx = nativeContext(Tone.getContext().rawContext as AudioContext);
  if (!ctx) throw new Error("Audio engine is unavailable in this browser.");
  const arrayBuf = await file.arrayBuffer();
  const buffer = await ctx.decodeAudioData(arrayBuf.slice(0));
  return {
    name: file.name,
    durationS: buffer.duration,
    buffer,
  };
}

export class BackingAudioPlayer {
  private source: AudioBufferSourceNode | null = null;
  private gain: GainNode | null = null;
  private volume = 0.85;

  setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1.2, vol));
    if (this.gain) this.gain.gain.value = this.volume;
  }

  /**
   * Start playback aligned to `beatPos` at `bpm`, respecting an optional count-in delay (`delaySec`)
   * and user alignment offset (`offsetMs`, positive = audio starts earlier relative to the chart).
   */
  start(
    buffer: AudioBuffer,
    opts: { beatPos: number; bpm: number; baseBpm: number; delaySec: number; offsetMs: number },
  ): void {
    this.stop();
    ensureAudio();
    const ctx = nativeContext(Tone.getContext().rawContext as AudioContext);
    if (!ctx) return;

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const rate = opts.baseBpm > 0 ? Math.max(0.5, Math.min(1.5, opts.bpm / opts.baseBpm)) : 1;
    src.playbackRate.value = rate;

    const gain = ctx.createGain();
    gain.gain.value = this.volume;
    src.connect(gain);

    // Connect through Tone's master destination so volume control & output device work automatically
    const dest = (Tone.getDestination() as unknown as { input?: AudioNode })?.input ?? ctx.destination;
    gain.connect(dest);

    const chartSec = opts.beatPos * (60 / Math.max(20, opts.baseBpm));
    const trackOffsetSec = chartSec + opts.offsetMs / 1000;
    const when = ctx.currentTime + Math.max(0, opts.delaySec);

    if (trackOffsetSec >= 0) {
      if (trackOffsetSec < buffer.duration) {
        src.start(when, trackOffsetSec);
      }
    } else {
      src.start(when + Math.abs(trackOffsetSec) / rate, 0);
    }

    this.source = src;
    this.gain = gain;
  }

  stop(): void {
    if (this.source) {
      try {
        this.source.stop();
      } catch {
        // already stopped
      }
      try {
        this.source.disconnect();
      } catch {
        // ignore
      }
      this.source = null;
    }
    if (this.gain) {
      try {
        this.gain.disconnect();
      } catch {
        // ignore
      }
      this.gain = null;
    }
  }
}
