import { describe, expect, it } from "vitest";
import { afterPause, classifyPass, enoughBpm, gapStep, keepAtIt, startPush, startVisit, stay, stepDown, visitPass, type PassInput, type VisitConfig, type VisitState } from "../song/visit";

const config = (patch: Partial<VisitConfig> = {}): VisitConfig => ({
  learning: false, climbs: true, ceiling: 120, enough: null, floor: 40, top: 200, canPace: true, drill: false, ...patch,
});
const input = (patch: Partial<PassInput> = {}): PassInput => ({ share: 1, pass: 0.9, onTime: true, timingMeasured: true, bpm: 40, pending: patch.bpm ?? 40, now: 0, ...patch });

/** Play passes in order, applying tempo changes the way the session does. */
function play(cfg: VisitConfig, shares: number[], start = 40, now = (i: number) => i * 1000) {
  let state: VisitState = startVisit(cfg, 0);
  let bpm = start;
  const tempos: number[] = [];
  const actions: string[] = [];
  shares.forEach((share, i) => {
    const step = visitPass(cfg, state, input({ share, bpm, pending: bpm, now: now(i) }));
    state = step.state;
    actions.push(step.action.kind);
    if (step.action.kind === "tempo") bpm = step.action.to;
    tempos.push(bpm);
  });
  return { state, bpm, tempos, actions };
}

describe("tempo steps from the gap to the ceiling", () => {
  it("closes about 40% of the gap per clean pass, capped early on, and +2 above the ceiling", () => {
    const seq = [40];
    while (seq[seq.length - 1] < 120) seq.push(gapStep(seq[seq.length - 1], 120, 0.4, 200));
    expect(seq).toEqual([40, 54, 72, 92, 104, 110, 114, 116, 118, 120]);
    expect(gapStep(120, 120, 0.4, 200)).toBe(122);
    expect(gapStep(120, 120, 0.2, 200)).toBe(120); // a pass with minor errors above the ceiling holds
    expect(gapStep(198, 120, 0.4, 200)).toBe(200);
  });

  it("closes about 20% after a pass with minor errors and re-climbs fast to a known ceiling", () => {
    expect(gapStep(92, 120, 0.2, 200)).toBe(98);
    const back = [40];
    while (back[back.length - 1] < 124) back.push(gapStep(back[back.length - 1], 124, 0.4, 200));
    expect(back.length - 1).toBeLessThanOrEqual(10);
  });

  it("steps down about 8%, never below the floor, and names the 'enough' tempo", () => {
    expect(stepDown(100, 40)).toBe(92);
    expect(stepDown(42, 40)).toBe(40);
    expect(enoughBpm(120)).toBe(84);
    expect(enoughBpm(66)).toBe(66);
  });
});

describe("judging a pass", () => {
  it("treats 10–15% of notes off as minor, ignores noodling, and judges against the player's own form", () => {
    expect(classifyPass({ share: 0.95, pass: 0.9, onTime: true, timingMeasured: true, recent: [] })).toBe("clean");
    expect(classifyPass({ share: 0.95, pass: 0.9, onTime: false, timingMeasured: true, recent: [] })).toBe("rough");
    expect(classifyPass({ share: 0.78, pass: 0.9, onTime: true, timingMeasured: true, recent: [] })).toBe("minor");
    expect(classifyPass({ share: 0.55, pass: 0.9, onTime: true, timingMeasured: true, recent: [] })).toBe("rough");
    expect(classifyPass({ share: 0.42, pass: 0.9, onTime: true, timingMeasured: true, recent: [0.45, 0.4] })).toBe("rough");
    expect(classifyPass({ share: 0.42, pass: 0.9, onTime: true, timingMeasured: true, recent: [0.8, 0.85] })).toBe("falling");
    expect(classifyPass({ share: 0.2, pass: 0.9, onTime: true, timingMeasured: true, recent: [] })).toBe("lost");
    expect(classifyPass({ share: 0.1, pass: 0.9, onTime: true, timingMeasured: true, recent: [] })).toBe("noodle");
  });
});

describe("a visit in time", () => {
  it("forgives orientation passes, still counts a clean one, and never ends on misses", () => {
    const run = play(config(), [0.5, 0.5, 1, 0.35, 0.35, 0.35, 0.35, 0.35, 0.35, 0.35, 0.35, 0.35]);
    expect(run.actions.slice(0, 2)).toEqual(["settle", "settle"]);
    expect(run.tempos[2]).toBe(54); // the clean third pass climbs
    expect(run.actions).not.toContain("enough");
    expect(run.actions.filter((a) => a === "tempo").length).toBeGreaterThan(1); // falling apart steps down, repeatedly
  });

  it("goes back to the player's own pace when clearly lost at the slowest tempo, even in orientation", () => {
    const run = play(config(), [0.2, 0.2]);
    expect(run.actions).toEqual(["settle", "pace"]);
    const later = play(config(), [0.5, 0.5, 0.5, 0.2, 0.2]);
    expect(later.actions.at(-1)).toBe("pace");
    expect(play(config({ canPace: false }), [0.5, 0.5, 0.5, 0.2, 0.2], 80).bpm).toBe(74);
  });

  it("ends a brand-new phrase after two clean passes at about 70% of the song's tempo, unless the player stays", () => {
    const learning = config({ learning: true, enough: enoughBpm(120) });
    const run = play(learning, [1, 1, 1, 1, 1, 1, 1]);
    expect(run.actions).toContain("enough");
    expect(run.tempos[run.actions.indexOf("enough")]).toBeGreaterThanOrEqual(84);
    expect(play(stay(learning), [1, 1, 1, 1, 1, 1, 1]).actions).not.toContain("enough");
  });

  it("suggests moving on after a long fight, once, and again only after keeping at it a while", () => {
    const cfg = config({ climbs: false });
    let state = startVisit(cfg, 0);
    const kinds: string[] = [];
    for (let i = 0; i < 12; i++) {
      const step = visitPass(cfg, state, input({ share: 0.55, bpm: 96, pending: 96, now: i * 20_000 }));
      state = step.state;
      kinds.push(step.action.kind);
    }
    expect(kinds.filter((k) => k === "suggest")).toHaveLength(1);
    state = keepAtIt(state);
    for (let i = 12; i < 20; i++) {
      const step = visitPass(cfg, state, input({ share: 0.55, bpm: 96, pending: 96, now: i * 20_000 }));
      state = step.state;
      kinds.push(step.action.kind);
    }
    expect(kinds.filter((k) => k === "suggest")).toHaveLength(2);
  });

  it("offers a push once stable, counts nothing during it, and returns exactly where it was", () => {
    const cfg = config({ ceiling: 100 });
    let state = startVisit(cfg, 0);
    let offered = false;
    let bpm = 100;
    for (let i = 0; i < 6 && !offered; i++) {
      const step = visitPass(cfg, state, input({ bpm, pending: bpm, now: i }));
      state = step.state;
      offered = step.offerPush;
      if (step.action.kind === "tempo") bpm = step.action.to;
    }
    expect(offered).toBe(true);
    const pushed = startPush(cfg, state, bpm, 1000);
    expect(pushed.to).toBe(Math.round((bpm * 1.1) / 2) * 2);
    const during = visitPass(cfg, pushed.state, input({ share: 0.3, bpm: pushed.to, pending: pushed.to, now: 5000 }));
    expect(during).toMatchObject({ push: true, bank: false, action: { kind: "none" } });
    const after = visitPass(cfg, during.state, input({ bpm: pushed.to, pending: pushed.to, now: 31_500 }));
    expect(after.action).toEqual({ kind: "tempo", to: bpm, why: "return" });
    expect(after.bank).toBe(false);
  });

  it("does not stack a second climb while the first is still to land, and pauses give orientation back", () => {
    const cfg = config();
    let state = startVisit(cfg, 0);
    state = { ...state, heard: 5, graceUntil: 3 };
    const step = visitPass(cfg, state, input({ bpm: 92, pending: 104 }));
    expect(step.action.kind).toBe("none");
    expect(step.bank).toBe(true);
    const paused = afterPause(step.state);
    const rough = visitPass(cfg, paused, input({ share: 0.4, bpm: 92, pending: 92 }));
    expect(rough.action.kind).toBe("settle");
  });
});
