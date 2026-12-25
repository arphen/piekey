// Runs a practice session without touching the computer. Each card goes
//   intro → (listen) → (at your own pace) → in time with the band → result
// and the next card comes up by itself. The session reacts to how the playing goes rather than
// telling the player what to do:
//
// At your own pace the cursor waits for every note, and starting over (from the top or a few
// notes back) is followed, not punished: only finished takes count, and a take is clean when
// (nearly) every note landed first time. The tempo the notes come at is measured.
//
// In time, the tempo follows the rules in visit.ts: a clean pass closes part of the gap to the
// player's ceiling (their best on this card, or the song's tempo for new material), a rough pass
// holds, falling apart twice steps down, mostly wrong twice sends the band away until a take at the
// player's own pace is clean again. Missing never ends an exercise: the first passes of a visit
// are orientation, a long fight only suggests moving on, and the player leaves when they want. A
// brand-new phrase starts slow in time (♩40) and, once it holds up, has had enough for today. A
// pass with nothing heard doesn't count; a few of those in a row and the band waits for a note.
//
// A long piece that keeps falling apart in the same bar has that bar taken out (spot.ts): heard
// once, then at the player's own pace with fingering and note names showing, a couple of clean
// times through, and back into the piece.
//
// Silence is answered too: after a few seconds without a note the next one is played quietly,
// later the passage is played again, and after a long while the session rests (and stops
// counting time) until a note wakes it. Losing the audio input pauses it; it resumes on its own.

import { type Timeline } from "../../tunes/order";
import { type VisitConfig } from "../visit";
import { type Card } from "../deck";
import { type NoteResult } from "../../core/contract";
import { type SessionOptions } from "./types";

export const INTRO_NEW_MS = 1400;
export const INTRO_MS = 800;
export const NEXT_TAKE_MS = 650;
export const START_TIME_MS = 450;
export const RESULT_MS = 1500; // used only when ending ("Finish after this pass")
export const SKIPPED_MS = 500;
export const WAKE_GUARD_MS = 280; // brief ringout guard before a played note dismisses intro
export const MAX_UNCLEAN = 4; // an echo or a set of notes on the neck: finished takes that weren't clean before it is done
export const PULSE_NOTES = 4; // notes in a row that must come evenly for the player to have a tempo
export const PULSE_SPREAD = 0.35; // how far apart the slowest and fastest of them may be (share of the beat)
export const UNDER = 0.88; // the click starts this far under the player's own tempo
export const WARM_IN = 0.92; // returning cards start ~8% under prior best so the hands warm in before climbing
export const WARM_STEP = 4; // ... and at least this far under it
export const MIN_BPM = 40; // every new phrase starts here, in time
export const MAX_BPM = 240;
export const OPEN_TOP = 1.15; // a tune's material may be pushed this far past the song's tempo; drills are open-ended
export const BACK_IN = 0.8; // after going back to the player's own pace the band comes in this far under where it was
export const SILENT_PASSES = 3; // then the band waits for you
export const HEARD_FRAMES = 6; // frames with a pitch for a pass to count as played
export const IDLE_MS = 12000; // without a note for this long, the session's clock stands still
export const NUDGE_MS = 8000; // of silence at the player's own pace: the next note, quietly
export const NUDGES = 2;
export const REPLAY_MS = 12000; // after the last nudge: the passage again
export const AWAY_MS = 75000; // of silence: the session rests until a note wakes it
export const SOUND_RMS = 0.006; // louder than this is somebody playing
export const SPOT_CLEAN = 2; // clean times through a spot before the piece carries on
export const MAX_SPOTS = 3; // spots taken out of one exercise in one visit
export const SPOT_NUDGE_MS = 3000; // in a spot, the next note sounds this soon: it is there to be shown
export const PROMPT_SECS = [4, 3.5, 3, 2.4, 1.8, 1.4]; // by box: seconds a note on the neck may take to be found
export const WEAK_BAR = 0.7; // a run-through's bar with fewer of its notes than this is worked on next time
export const RUN_CLEAN = 0.9;
export const GAP_BARS = 2; // bars with the band, then bars without it (when opt-in gap click is enabled)

export const EMPTY: Timeline = { slots: [], targets: [], comp: [], total: 0 };
/** `localStorage["guitar-debug-neck"] = "1"` logs what the detector heard on string cards. */
export const neckDebug = () => {
  try {
    return localStorage.getItem("guitar-debug-neck") === "1";
  } catch {
    return false;
  }
};
export const NO_VISIT: VisitConfig = { learning: false, climbs: false, ceiling: 80, enough: null, floor: MIN_BPM, top: MAX_BPM, canPace: false, drill: false };
/** A first visit to a phrase of a tune: it is learnt today and consolidates overnight. */
export const LEARNING_STEPS = new Set(["new", "review", "join", "section"]);
export const MAX_GROWN = 4; // frontier units a tune's plan may grow by in one session
export const BAR_START = 0.8; // a bar broken down out of a unit starts this far under the unit's tempo
export const BAR_HOLDS = 0.9; // ... and holds once it lands clean at this share of it
export const REJOIN = 0.95; // it rejoins the unit just under where the unit was working
// "act" is the contextual key (stay on it, push, keep at it); "next" stays dedicated and unconditional
export const KEY_IDS = ["hear", "pace", "time", "next", "act"];
export const KEY_IDS_WITH_PREV = ["hear", "pace", "time", "next", "prev", "act"];
export const even = (bpm: number) => Math.round(bpm / 2) * 2;

/** Notes landed per printed bar over a card's range. */
export function barShares(card: Card, results: readonly NoteResult[]): { bar: number; share: number }[] {
  const by = new Map<number, [number, number]>();
  for (let i = card.first; i <= card.last; i++) {
    const r = results[i];
    if (!r) continue;
    const bar = card.tl.targets[i].bar;
    const t = by.get(bar) ?? [0, 0];
    by.set(bar, [t[0] + 1, t[1] + (r === "hit" ? 1 : 0)]);
  }
  return [...by].sort((a, b) => a[0] - b[0]).map(([bar, [n, hit]]) => ({ bar, share: hit / n }));
}

/** Which arrangement of a tune an attempt belongs to. */
export const arrangementOf = (options: SessionOptions, tuneIds: readonly string[], id: string): string | undefined =>
  options.arrangementFingerprints?.get(id) ?? (id === tuneIds[0] ? options.arrangementFingerprint : undefined);
