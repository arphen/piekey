import * as Tone from "tone";
import { ceilingShape, CEILING_RANGE, LIMITER, LIMITER_MAKEUP_DB } from "./ceiling";
import { watchOutputs } from "./output";
import { warmAudioBanks } from "./sampleBank";
import { attachMasterVolume } from "./volume";

// One shared audio context for the player, legend demos and ear trainer.
// - latencyHint "playback": bigger audio buffers. Nothing here needs low output latency,
//   and small buffers crackle (underruns) as soon as the machine is busy.
// - studio master bus: subsonic HPF (28 Hz) -> gentle glue compressor -> user output volume / boost
//   -> limiter (-1.5 dBFS) -> soft ceiling (ceiling.ts), so nothing is cut off at full scale.
// - warmAudioBanks() begins lazy-loading CC0 studio instrument sprites in the background while
//   instant procedural DSP serves any note triggered during the first ~100 ms.
// - the output device the player chose (see output.ts) is applied here and kept as devices
//   come and go.

let ready = false;

export function ensureAudio(): void {
  if (ready) return;
  ready = true;
  try {
    Tone.setContext(new Tone.Context({ latencyHint: "playback", lookAhead: 0.2 }));
    const dest = Tone.getDestination();
    dest.volume.value = 0;
    const hpf = new Tone.Filter({ frequency: 28, type: "highpass", rolloff: -12 });
    const comp = new Tone.Compressor({ threshold: -15, ratio: 2.0, knee: 14, attack: 0.018, release: 0.22 });
    const master = new Tone.Volume(0);
    const limiter = new Tone.Compressor(LIMITER);
    const trim = new Tone.Gain(10 ** (-LIMITER_MAKEUP_DB / 20) / CEILING_RANGE);
    const ceiling = new Tone.WaveShaper(ceilingShape, 8193);
    dest.chain(hpf, comp, master, limiter, trim, ceiling);
    attachMasterVolume(master);
    watchOutputs();
    warmAudioBanks();
  } catch {
    /* no Web Audio (tests) */
  }
}
