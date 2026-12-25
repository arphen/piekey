import * as Tone from "tone";
import { autoMakeupDb, ceilingShape, CEILING_RANGE, GLUE, LIMITER } from "./ceiling";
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
let context: Tone.Context | null = null;

/** The master bus on `dest`. Returns the volume the player's setting works on; `keep` sees every node, for disposal. */
export function buildMaster(dest: ReturnType<typeof Tone.getDestination>, keep: <T extends Tone.ToneAudioNode>(node: T) => T = (node) => node): Tone.Volume {
  const hpf = keep(new Tone.Filter({ frequency: 28, type: "highpass", rolloff: -12 }));
  const comp = keep(new Tone.Compressor(GLUE));
  const glueTrim = keep(new Tone.Gain(10 ** (-autoMakeupDb(GLUE) / 20)));
  const master = keep(new Tone.Volume(0));
  const limiter = keep(new Tone.Compressor(LIMITER));
  const trim = keep(new Tone.Gain(10 ** (-autoMakeupDb(LIMITER) / 20) / CEILING_RANGE));
  const ceiling = keep(new Tone.WaveShaper(ceilingShape, 8193));
  dest.chain(hpf, comp, glueTrim, master, limiter, trim, ceiling);
  return master;
}

export function ensureAudio(): void {
  if (ready) return;
  const made: Tone.ToneAudioNode[] = [];
  const keep = <T extends Tone.ToneAudioNode>(node: T): T => {
    made.push(node);
    return node;
  };
  try {
    if (!context) {
      context = new Tone.Context({ latencyHint: "playback", lookAhead: 0.2 });
      Tone.setContext(context);
    }
    const dest = Tone.getDestination();
    dest.volume.value = 0;
    attachMasterVolume(buildMaster(dest, keep));
    ready = true;
  } catch {
    // no Web Audio (tests), or the browser had none to give just now: the next call tries again
    for (const node of made) node.dispose();
    return;
  }
  watchOutputs();
  warmAudioBanks();
}
