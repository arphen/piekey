// Audio-thread attack detector (AudioWorkletProcessor).
//
// Runs directly on the input AudioContext's 128-sample render quantum so every string strike is
// stamped with the exact audio-thread `currentTime` instead of being back-estimated from a 25 ms
// main-thread `setInterval` + `AnalyserNode` snapshot. Zero missed samples, zero double-reads,
// zero main-thread GPU/UI jitter in attack timestamps.
//
// Loaded via an ephemeral Blob URL so it works identically in dev, production subpath builds
// (GitHub Pages), and offline PWA shells without separate worker-asset URL assumptions.

export const ATTACK_WORKLET_NAME = "piekey-attack-detector";

export interface WorkletAttackMessage {
  type: "attack";
  ctxTime: number; // AudioContext.currentTime (seconds) at the start of the 128-sample block
  strength: number;
  rise: number;
  channel: number;
}

/**
 * Self-contained ES module source for `audioWorklet.addModule`.
 * Mirrors the exact detection constants of `src/listen/attacks.ts` on both stereo channels so
 * channel selection (`avg[1] > avg[0] * 1.5`) matches `useInput.ts`.
 */
export const ATTACK_WORKLET_SOURCE = `
class PiekeyAttackDetector extends AudioWorkletProcessor {
  constructor() {
    super();
    this.BASE_BLOCKS = 12;
    this.RATIO = 10;
    this.NOISE_RATIO = 6;
    this.FLOOR_RISE = 1.002;
    this.MIN_FULL = 1e-5;
    this.REFRACTORY_S = 0.04;
    this.WARM_S = 0.20;
    this.startedAt = -1;
    this.avg = [0, 0];
    this.ch = [this._makeChannel(), this._makeChannel()];
  }

  _makeChannel() {
    return {
      prevSample: 0,
      floor: Infinity,
      lastAttack: -Infinity,
      highs: [],
      fulls: [],
    };
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const ch0 = input[0];
    if (!ch0 || ch0.length === 0) return true;
    const ch1 = input.length > 1 && input[1] && input[1].length === ch0.length ? input[1] : null;
    const now = currentTime;
    if (this.startedAt < 0) this.startedAt = now;
    const warming = now - this.startedAt < this.WARM_S;

    // Track smoothed RMS per channel so we match useInput's stereo jack selection.
    const rms0 = this._rms(ch0);
    this.avg[0] = this.avg[0] * 0.94 + rms0 * 0.06;
    let pick = 0;
    if (ch1) {
      const rms1 = this._rms(ch1);
      this.avg[1] = this.avg[1] * 0.94 + rms1 * 0.06;
      if (this.avg[1] > this.avg[0] * 1.5) pick = 1;
    }

    const a0 = this._scan(this.ch[0], ch0, now, warming);
    const a1 = ch1 ? this._scan(this.ch[1], ch1, now, warming) : null;
    const chosen = pick === 1 ? a1 : a0;
    if (chosen) {
      this.port.postMessage({
        type: "attack",
        ctxTime: now,
        strength: chosen.strength,
        rise: chosen.rise,
        channel: pick,
      });
    }
    return true;
  }

  _rms(buf) {
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    return Math.sqrt(sum / buf.length);
  }

  _scan(st, buf, now, warming) {
    const len = buf.length;
    let high = 0;
    let full = 0;
    let prev = st.prevSample;
    for (let i = 0; i < len; i++) {
      const x = buf[i];
      const d = x - prev;
      prev = x;
      high += d * d;
      full += x * x;
    }
    st.prevSample = prev;
    high /= len;
    full /= len;
    st.floor = Math.max(1e-12, Math.min(st.floor * this.FLOOR_RISE, high));

    let hit = null;
    if (!warming && st.highs.length >= this.BASE_BLOCKS && full >= this.MIN_FULL && now - st.lastAttack >= this.REFRACTORY_S) {
      let sumH = 0;
      for (let i = 0; i < st.highs.length; i++) sumH += st.highs[i];
      const before = sumH / st.highs.length;
      const base = Math.max(before, st.floor * this.NOISE_RATIO);
      if (high > base * this.RATIO) {
        st.lastAttack = now;
        let sumF = 0;
        for (let i = 0; i < st.fulls.length; i++) sumF += st.fulls[i];
        const level = sumF / st.fulls.length;
        hit = { strength: high / base, rise: full / Math.max(level, 1e-12) };
      }
    }

    st.highs.push(high);
    st.fulls.push(full);
    if (st.highs.length > this.BASE_BLOCKS) st.highs.shift();
    if (st.fulls.length > this.BASE_BLOCKS) st.fulls.shift();
    return hit;
  }
}

registerProcessor("${ATTACK_WORKLET_NAME}", PiekeyAttackDetector);
`;

/** One registration per context, shared by callers that ask while it is still loading. */
const registeredContexts = new WeakMap<AudioContext, Promise<void>>();

export interface AttachedAttackWorklet {
  node: AudioWorkletNode;
  sink: GainNode;
  dispose(): void;
}

/**
 * Attaches the audio-thread attack detector to `ctx` in parallel with the existing analyser graph.
 * Returns `null` when AudioWorklet is unavailable (e.g. jsdom, insecure context, or older browser)
 * so the caller transparently falls back to the AnalyserNode scanner.
 */
export async function attachAttackWorklet(
  ctx: AudioContext,
  source: AudioNode,
  onAttack: (msg: WorkletAttackMessage) => void,
): Promise<AttachedAttackWorklet | null> {
  if (
    typeof AudioWorkletNode === "undefined" ||
    !ctx.audioWorklet ||
    typeof ctx.audioWorklet.addModule !== "function" ||
    typeof Blob === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return null;
  }
  try {
    let registering = registeredContexts.get(ctx);
    if (!registering) {
      const url = URL.createObjectURL(new Blob([ATTACK_WORKLET_SOURCE], { type: "application/javascript" }));
      registering = ctx.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
      registeredContexts.set(ctx, registering);
      registering.catch(() => registeredContexts.delete(ctx));
    }
    await registering;
    const node = new AudioWorkletNode(ctx, ATTACK_WORKLET_NAME, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
    });
    // Zero-gain sink to destination guarantees browsers keep pulling the worklet's process() loop
    // without routing any dry mic audio to the speakers.
    const sink = ctx.createGain();
    sink.gain.value = 0;
    source.connect(node);
    node.connect(sink);
    sink.connect(ctx.destination);
    node.port.onmessage = (event: MessageEvent<unknown>) => {
      const data = event.data as Partial<WorkletAttackMessage> | null;
      if (data && data.type === "attack" && typeof data.ctxTime === "number" && Number.isFinite(data.ctxTime)) {
        onAttack({
          type: "attack",
          ctxTime: data.ctxTime,
          strength: typeof data.strength === "number" ? data.strength : 10,
          rise: typeof data.rise === "number" ? data.rise : 1,
          channel: typeof data.channel === "number" ? data.channel : 0,
        });
      }
    };
    return {
      node,
      sink,
      dispose() {
        node.port.onmessage = null;
        try { source.disconnect(node); } catch { /* already disconnected */ }
        try { node.disconnect(); } catch { /* already disconnected */ }
        try { sink.disconnect(); } catch { /* already disconnected */ }
      },
    };
  } catch {
    return null;
  }
}
