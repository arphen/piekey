import * as Tone from "tone";
import { watchOutputs } from "./output";
import { attachMasterVolume } from "./volume";

// One shared audio context for the player, legend demos and ear trainer.
// - latencyHint "playback": bigger audio buffers. Nothing here needs low output latency,
//   and small buffers crackle (underruns) as soon as the machine is busy.
// - master compressor -> user output volume / boost -> brickwall limiter (-0.8 dBFS):
//   restores competitive app loudness and gives clean boost headroom without digital clipping.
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
    const comp = new Tone.Compressor({ threshold: -14, ratio: 2.2, knee: 12, attack: 0.012, release: 0.18 });
    const master = new Tone.Volume(0);
    const limiter = new Tone.Limiter(-0.8);
    dest.chain(comp, master, limiter);
    attachMasterVolume(master);
    watchOutputs();
  } catch {
    /* no Web Audio (tests) */
  }
}
