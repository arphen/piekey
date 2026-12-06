import { describe, expect, it } from "vitest";
import {
  accuracyPolicy, afterPause, classifyPass, effectivePass, enoughBpm,
  GAP_CLEAN, GAP_MINOR, gapStep, manualTempo, MAX_STEP, MAX_STEP_SHARE,
  startVisit, stay, stepDown, visitPass,
  type PassInput, type VisitConfig, type VisitState,
} from "../song/visit";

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
  it("closes about 20% of the gap per clean pass, capped at +6 bpm and 10%, and +2 above the ceiling", () => {
    const seq = [40];
    while (seq[seq.length - 1] < 120) seq.push(gapStep(seq[seq.length - 1], 120, GAP_CLEAN, 200));
    expect(seq).toEqual([40, 44, 48, 52, 56, 60, 66, 72, 78, 84, 90, 96, 100, 104, 106, 108, 110, 112, 114, 116, 118, 120]);
    for (let i = 1; i < seq.length; i++) {
      const delta = seq[i] - seq[i - 1];
      expect(delta).toBeLessThanOrEqual(MAX_STEP);
      expect(delta).toBeLessThanOrEqual(Math.max(2, seq[i - 1] * MAX_STEP_SHARE));
    }
    expect(gapStep(120, 120, GAP_CLEAN, 200)).toBe(122);
    expect(gapStep(120, 120, GAP_MINOR, 200)).toBe(120);
    expect(gapStep(198, 120, GAP_CLEAN, 200)).toBe(200);
  });

  it("holds tempo on minor errors rather than climbing", () => {
    expect(gapStep(92, 120, GAP_MINOR, 200)).toBe(92);
    expect(gapStep(40, 120, 0, 200)).toBe(40);
  });

  it("steps down about 8%, never below the floor, and names the 'enough' tempo", () => {
    expect(stepDown(100, 40)).toBe(92);
    expect(stepDown(42, 40)).toBe(40);
    expect(enoughBpm(120)).toBe(84);
    expect(enoughBpm(66)).toBe(66);
  });

  it("maps target accuracy into clean pass thresholds and policy tiers", () => {
    expect(effectivePass(0.85, 0.95)).toBe(0.95);
    expect(effectivePass(0.7, 0.95)).toBe(0.75); // chords scale relative to default 0.90
    expect(accuracyPolicy(0.95)).toMatchObject({ cruisingCleans: 2, confirmCleans: 3, manualHoldCleans: 4, roughDown: 2, burstAfter: null });
    expect(accuracyPolicy(0.9)).toMatchObject({ cruisingCleans: 1, confirmCleans: 2, manualHoldCleans: 3, roughDown: 3, burstAfter: 4 });
    expect(accuracyPolicy(0.82)).toMatchObject({ cruisingCleans: 1, confirmCleans: 2, manualHoldCleans: 2, roughDown: 4, burstAfter: 3 });
  });
});

describe("judging a pass", () => {
  it("treats up to 12% below clean as minor, ignores noodling, and judges against the player's own form", () => {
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
    expect(run.tempos[2]).toBe(44); // the clean third pass climbs gently (+4, never a jarring leap)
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
    const clean = Array(14).fill(1);
    const run = play(learning, clean);
    expect(run.actions).toContain("enough");
    expect(run.tempos[run.actions.indexOf("enough")]).toBeGreaterThanOrEqual(84);
    expect(play(stay(learning), clean).actions).not.toContain("enough");
  });

  it("holds on minor errors and requires two consecutive clean passes to climb after a struggle or step-down", () => {
    const cfg = config({ ceiling: 120 });
    // After orientation, a minor-error pass holds tempo and marks it unsettled:
    // one clean pass banks and holds; a second consecutive clean pass climbs gently.
    const run = play(cfg, [0.5, 0.5, 0.5, 0.8, 1, 0.8, 1, 1], 60);
    expect(run.tempos.slice(3)).toEqual([60, 60, 60, 60, 66]);
    expect(run.actions.slice(3)).toEqual(["none", "none", "none", "none", "tempo"]);

    // Stepping down after falling apart twice also requires two clean passes at the slower tempo
    let state = startVisit(cfg, 0);
    state = { ...state, heard: 3, graceUntil: 3, tempoAt: 80 };
    state = visitPass(cfg, state, input({ share: 0.35, bpm: 80, pending: 80, now: 1000 })).state;
    const dropped = visitPass(cfg, state, input({ share: 0.35, bpm: 80, pending: 80, now: 2000 }));
    expect(dropped.action).toEqual({ kind: "tempo", to: 74, why: "down" });
    // An in-flight pass at the old tempo must not clear the stability requirement at 74
    const inFlight = visitPass(cfg, dropped.state, input({ share: 1, bpm: 80, pending: 74, now: 2500 }));
    expect(inFlight.action.kind).toBe("none");
    const firstClean = visitPass(cfg, inFlight.state, input({ share: 1, bpm: 74, pending: 74, now: 3000 }));
    expect(firstClean.bank).toBe(true);
    expect(firstClean.action.kind).toBe("none");
    const secondClean = visitPass(cfg, firstClean.state, input({ share: 1, bpm: 74, pending: 74, now: 4000 }));
    expect(secondClean.action).toEqual({ kind: "tempo", to: 80, why: "climb" });
  });

  it("respects manual slow-downs: lowers the ceiling, holds for 3 clean passes, then nudges +2 instead of snapping back", () => {
    const cfg = config({ ceiling: 120 });
    let state = startVisit(cfg, 0);
    state = manualTempo(state, 76, -4);
    expect(state.ceiling).toBe(76);
    expect(state.manualHold).toBe(true);
    const tempos: number[] = [];
    let bpm = 76;
    for (let i = 0; i < 4; i++) {
      const step = visitPass(cfg, state, input({ share: 1, bpm, pending: bpm, now: i * 1000 }));
      state = step.state;
      if (step.action.kind === "tempo") bpm = step.action.to;
      tempos.push(bpm);
    }
    expect(tempos).toEqual([76, 76, 78, 80]);
  });

  it("absorbs brief stumbles and eases tempo down on sustained missed-note discomfort", () => {
    const cfg = config({ ceiling: 120 });
    // 3 orientation + 2 rough passes absorbed (holds at 90) + 3rd rough eases down to 82
    const run = play(cfg, [0.5, 0.5, 0.5, 0.6, 0.6, 0.6], 90);
    expect(run.tempos).toEqual([90, 90, 90, 90, 90, 82]);

    // In strict precision mode (95%), 2 rough passes ease down promptly and climbing needs 2 cleans
    const strict = config({ ceiling: 120, targetAccuracy: 0.95 });
    const strictClimb = play(strict, [1, 1, 1, 1], 60);
    expect(strictClimb.tempos).toEqual([60, 66, 66, 72]);
    const strictDrop = play(strict, [0.5, 0.5, 0.5, 0.6, 0.6], 90);
    expect(strictDrop.tempos).toEqual([90, 90, 90, 90, 82]);
  });

  it("weaves an organic 2-pass stretch when cruising above ceiling, returning safely if messy or keeping if nailed", () => {
    const cfg = config({ ceiling: 100 });
    let state = startVisit(cfg, 0);
    let bpm = 100;
    let pushedTo: number | null = null;
    for (let i = 0; i < 6 && pushedTo === null; i++) {
      const step = visitPass(cfg, state, input({ bpm, pending: bpm, now: i * 1000 }));
      state = step.state;
      if (step.action.kind === "tempo") {
        bpm = step.action.to;
        if (step.action.why === "push") pushedTo = bpm;
      }
    }
    expect(pushedTo).toBe(114); // 100 -> 102 -> 104 -> 106 -> stretch +8 to 114
    const messy1 = visitPass(cfg, state, input({ share: 0.4, bpm: 114, pending: 114, now: 7000 }));
    expect(messy1).toMatchObject({ push: true, bank: false, action: { kind: "none" } });
    const messy2 = visitPass(cfg, messy1.state, input({ share: 0.95, bpm: 114, pending: 114, now: 8000 }));
    expect(messy2.push).toBe(true);
    expect(messy2.action).toEqual({ kind: "tempo", to: 106, why: "return" });

    // Nailing both passes of a stretch keeps and banks the new speed
    const nailed1 = visitPass(cfg, state, input({ share: 1, bpm: 114, pending: 114, now: 7000 }));
    expect(nailed1).toMatchObject({ push: true, bank: false, action: { kind: "none" } });
    const nailed2 = visitPass(cfg, nailed1.state, input({ share: 1, bpm: 114, pending: 114, now: 8000 }));
    expect(nailed2).toMatchObject({ push: false, bank: true, action: { kind: "none" } });
    expect(nailed2.state.push).toBeNull();
    expect(nailed2.state.ceiling).toBe(114);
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
