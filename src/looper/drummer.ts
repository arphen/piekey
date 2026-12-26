// The looper's drums, click and count, booked a little ahead on the loop's clock.

import { clickBuffer, OneShots } from "../audio/samples";
import { playDrum } from "../audio/voices";
import { categoryRoomScale, createBus, type ManagedBus } from "../audio/volume";
import type { ArrangementGates } from "./gates";
import type { LoopClock } from "./loopClock";
import type { GrooveStyle } from "./presets";

export type BeatInfo = { index: number; counting: boolean; countOut: boolean; atS: number };

const GROOVE_DB = -2;
/** Outlasts the page being busy for a moment. */
const HORIZON_S = 0.32;

interface Hit { t: number; beat: number; offbeat: boolean }

export class Drummer {
  style: GrooveStyle = "drums";
  muted = false;
  gain = 0.65;
  /** Song parts can be marked as played without drums. */
  partAllows = true;
  onBeat: ((info: BeatInfo) => void) | null = null;
  private bus: ManagedBus | null = null;
  private ctx: AudioContext | null = null;
  private shots = new OneShots();
  private countShots = new OneShots(); // apart, so a cancelled count can be silenced
  private timer: number | null = null;
  private nextStep = 0;

  /** `onCycle` hears of every round as its Beat 1 is booked. */
  constructor(private readonly clock: LoopClock, private readonly gates: ArrangementGates, private readonly onCycle: (cycle: number, atS: number) => void) {}

  connect(ctx: AudioContext): void {
    this.ctx = ctx;
    this.bus ??= createBus("band", GROOVE_DB);
  }

  get running(): boolean {
    return this.timer !== null;
  }

  /** The clock's steps were renumbered under the rolling drums: go on with the same beat. */
  shift(steps: number): void {
    this.nextStep += steps;
  }

  /** (Re)start on the clock's grid. Hits already booked for another one do not sound as well. */
  start(): void {
    this.halt();
    const { ctx, bus, clock } = this;
    if (!ctx || !bus) return;
    const counting = clock.countInBeats > 0;
    const firstS = counting ? clock.countInStartS : clock.cycleStartS;
    const first = counting ? -clock.countInBeats * 2 : 0;
    this.nextStep = first + Math.max(0, Math.floor((ctx.currentTime - firstS) / (clock.beatS / 2)));
    this.shots.cancelFrom(firstS - 0.05);
    const heardS = this.shots.lastStart(); // the one just heard is not played again
    const book = () => this.book(ctx, bus, heardS);
    book();
    this.timer = window.setInterval(book, 30);
  }

  /** A count over drums that are already booked a little ahead: the beats in the queue but not yet heard. */
  countOverBooked(): void {
    const { ctx, clock } = this;
    if (!ctx) return;
    const first = -clock.countInBeats * 2;
    for (let step = first; step < this.nextStep; step += 2) {
      const t = clock.stepS(step);
      if (t > ctx.currentTime) this.countClick(step === first, t);
    }
  }

  /** Clicks are booked ahead too; the drums carry on without them. */
  silenceCount(): void {
    this.countShots.stopAll();
  }

  stop(): void {
    this.halt();
    this.shots.stopAll();
    this.countShots.stopAll();
  }

  dispose(): void {
    this.halt();
    this.bus?.dispose();
    this.bus = null;
  }

  private halt(): void {
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
  }

  private room(amount: number, pan?: number): { room?: number; pan?: number } | undefined {
    const room = amount * categoryRoomScale("band", GROOVE_DB);
    if (room > 1e-4) return pan === undefined ? { room } : { pan, room };
    return pan === undefined ? undefined : { pan };
  }

  private countClick(accent: boolean, t: number): void {
    if (this.bus) this.countShots.play(clickBuffer(accent), this.bus.node, t, accent ? 0.72 : 0.48, undefined, 0.03, this.room(0.06));
  }

  private book(ctx: AudioContext, bus: ManagedBus, heardS: number): void {
    const { clock } = this;
    if (!clock.playing || !this.bus) return;
    const horizon = ctx.currentTime + HORIZON_S;
    for (;;) {
      const step = this.nextStep;
      const offbeat = Math.abs(step) % 2 === 1;
      const swung = this.style === "swing" && offbeat && (step >= 0 || clock.countOverGroove);
      const t = clock.stepS(step) + (swung ? clock.beatS * 0.13 : 0);
      if (t > horizon) return;
      this.nextStep++;
      if (t < ctx.currentTime - 0.015 || Math.abs(t - heardS) < 0.06) continue;
      this.bookStep(bus, step, { t, offbeat, beat: ((Math.floor(step / 2) % clock.beatsPerBar) + clock.beatsPerBar) % clock.beatsPerBar });
    }
  }

  private bookStep(bus: ManagedBus, step: number, hit: Hit): void {
    const { clock } = this;
    const { t, offbeat, beat } = hit;
    const counting = step < 0;
    const accent = beat === 0;
    const end = clock.countOutEndS;
    const countOut = !counting && end !== null && t >= end - clock.barS - 0.03 && t < end - 0.03;
    if (!offbeat) this.onBeat?.({ index: beat, counting, countOut, atS: t });

    let allowed = !this.muted && this.style !== "off" && this.partAllows;
    if (!counting && this.gates.active && clock.totalBeats > 0) {
      const beatNum = Math.floor(step / 2);
      const cycle = Math.floor(beatNum / clock.totalBeats);
      if (!offbeat && beatNum % clock.totalBeats === 0) this.onCycle(cycle, t);
      if (this.gates.block(cycle)?.groove === false) allowed = false;
    }
    if (counting) {
      if (!offbeat && step >= -clock.countInBeats * 2) this.countClick(accent, t);
      if (!clock.countOverGroove) return;
    }
    if (countOut && !offbeat) this.shots.play(clickBuffer(accent), bus.node, t, accent ? 0.62 : 0.42, undefined, 0.03, this.room(0.06));
    if (!allowed) return;
    if (this.style === "click") {
      if (!offbeat) this.shots.play(clickBuffer(accent), bus.node, t, (accent ? 0.65 : 0.4) * this.gain, undefined, 0.03, this.room(0.05));
    } else if (this.style === "drums") this.straight(bus, hit);
    else if (this.style === "swing") this.swing(bus, hit);
  }

  private drum(bus: ManagedBus, kind: Parameters<typeof playDrum>[1], t: number, level: number, release: number, room: number, pan?: number): void {
    playDrum(this.shots, kind, bus.node, t, level * this.gain, release, this.room(room, pan));
  }

  private straight(bus: ManagedBus, { t, beat, offbeat }: Hit): void {
    if (offbeat) {
      this.drum(bus, "shaker", t, 0.22, 0.03, 0.14, -0.18);
      return;
    }
    const backbeat = beat === 1 || beat === 3;
    if (beat === 0 || (this.clock.beatsPerBar >= 4 && beat === 2)) this.drum(bus, "kick", t, beat === 0 ? 0.78 : 0.54, 0.06, 0.05);
    if (backbeat) this.drum(bus, "rim", t, 0.38, 0.05, 0.16, 0.12);
    this.drum(bus, backbeat ? "hat" : "hatSoft", t, backbeat ? 0.44 : 0.28, 0.04, 0.14, -0.16);
  }

  private swing(bus: ManagedBus, { t, beat, offbeat }: Hit): void {
    const backbeat = beat === 1 || beat === 3;
    if (offbeat) {
      if (backbeat) this.drum(bus, "ride", t, 0.26, 0.06, 0.18, 0.18);
      return;
    }
    this.drum(bus, "ride", t, beat === 0 ? 0.52 : 0.36, 0.08, 0.18, 0.18);
    if (beat === 0) this.drum(bus, "kick", t, 0.5, 0.06, 0.05);
    if (backbeat) this.drum(bus, "hat", t, 0.36, 0.04, 0.12, -0.2);
  }
}
