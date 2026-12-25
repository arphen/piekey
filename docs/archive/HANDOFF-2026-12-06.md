# Handoff: review fixes (2026-12-06)

Written by the overnight session that implemented the repository review (architecture, quality,
agent readiness). Replace this file with the next handoff once the work below has shipped; fold
anything lasting into `CHANGELOG.md` and `CURRENT_STATE.md` first.

## What changed

Nine commits on top of `9fe125b`, each green on its own (typecheck, map, cycles where present,
full test suite):

1. **Repo-map navigation per folder.** `make map-check` fails when a `src/` folder has no line.
2. **CURRENT_STATE is a snapshot again.** Twelve dated sections moved verbatim to `CHANGELOG.md`;
   stale facts corrected across AGENTS/ARCHITECTURE/CURRENT_STATE (CI exists, four tabs, index
   barrels, Node types, test counts).
3. **One documentation index.** `docs/README.md` says what is authoritative; `PLAN.md`,
   `SOL_OPINION.md` and `todo` moved to `docs/archive/` with every link rewritten.
4. **Hooks-only ESLint config and `make lint`.** Not installed yet (see Follow-ups).
5. **Unreachable modules removed:** `LearnView`, `useCoach`, the unused `LeadSheet` view,
   `HoverDemo`, `audio/demo.ts`, `audio/exportMidi.ts`. `ChordSymbol` has its own file.
6. **No runtime import cycles, and a guard.** `storage.ts` no longer imports the journal (the
   journal registers with `setStorageChangeRecorder`; `main.tsx` imports it first);
   `arrangementIdentity` moved to `tunes/arrangement.ts`. `make cycles` runs in `make check`,
   CI and the pre-commit hook.
7. **Map generator survives an unstaged deletion.**
8. **`SongCoach.tsx` split** from 3,680 to ~1,200 lines: Ready, Running, stages, marks, Drawer
   and shared helpers moved unchanged into `components/coach/`.
9. **Virtual guitar** (`?virtual-guitar` on the dev server, `window.__virtualGuitar`) and the
   shared input doubles in `src/__tests__/kit/input.ts`.

## How it was verified

- Applied on macOS and verified natively with `make check` (typecheck, `make map-check`, AST-based
  `make cycles`, `make lint-check`, 54 files / 630 tests), `make lint` (0 errors, 32 warnings) and
  `npm run build:quiet`.
- Production bundle confirmed to drop `virtualGuitar.ts` and preserve `sync/journal` registration.
- Earlier headless-Chromium dev-bundle check verified no console errors, Home → Curriculum by
  played navigation and a Free play phrase through the virtual guitar.

**Not verified:** GitHub Pages live deployment, anything with a real guitar, microphone, audio
output or phone.

## Follow-ups

1. ~~On the Mac: `make check && npm run build:quiet`.~~ **Done (2026-12-06).**
2. ~~Install the linter and run `make lint`.~~ **Done (2026-12-06):** installed ESLint + hooks
   plugin, fixed 5 conditional-hook errors (`EarView.tsx`, `coach/Running.tsx`) and 1 unused
   disable (`useSession.ts`), and wired `make lint-check` (errors only) into `make check`.
   Remaining: work through the 32 `exhaustive-deps` warnings and add `-- reason` to the 34
   deliberate suppressions.
3. ~~`npm uninstall @tonejs/midi` and clean up notices.~~ **Done (2026-12-06):** uninstalled
   `@tonejs/midi` (+ transitive `array-flatten`, `midi-file`) and removed their entries from
   `notices/runtime/`, `notices/inventory.json` and `THIRD_PARTY_NOTICES.md`.
4. The `useSession.ts` split below.
5. Two hook behaviours need the owner's decision (end of the triage).

## The 35 exhaustive-deps suppressions

Found by reading each hook with the TypeScript checker (identifiers the callback reads from the
component scope but leaves out of its deps; setters and refs excluded). No clear stale-closure
bug. Line numbers are from the final tree.

| Pattern | Sites | Verdict |
| --- | --- | --- |
| Keyed by an identity key (`cardKey`, `boxesKey`, `harmonyKey`, `round`, `loopKey`, `card.id`, `id`, `activeKey`, `key`) instead of the object it stands for | `useSession.ts` 293, 314, 315, 318, 420, 683, 685, 692; `FreePlay.tsx` 125, 133; `coach/stages.tsx` 47, 230, 608, 661; `SongCoach.tsx` 176, 181; `TriadsView.tsx` 18; `ScoreFlow.tsx` 409; `coach/marks.tsx` 279 | Deliberate. Add `-- keyed by <key>`. |
| Event effects: run when a trigger changes (`follow.done`, `chords.done`, `search.done`, `playback.lastPass`, `playback.results`, the pace index) and read the current render synchronously | `useSession.ts` 1073, 1130, 1142, 1202, 1231, 1293, 1319 | Deliberate. They are the seams for the split below. |
| Unmount or once-per-mount cleanup and timers | `EarView.tsx` 54 (`ear.stop` is a stable `useCallback`); `ExerciseRecorder.tsx` 250; `SessionSummary.tsx` 124 (the interlude plays once per summary) | Deliberate; low risk. |
| Re-roll and loop guards | `useTriads.ts` 51 (`shown` re-rolls choices, `turn` left out so they do not reshuffle after answering); `ExerciseRecorder.tsx` 256 (`p` left out because the effect sets it) | Deliberate. |
| Ref reads | `coach/marks.tsx` 444 (`host.current`) | Fine; refs need no dependency. |
| No missing dependency found | `useSession.ts` 685, 1202; `coach/stages.tsx` 608, 661; `SongCoach.tsx` 176, 181, 423 | Possibly unnecessary, or extra dependencies on `useMemo`. `reportUnusedDisableDirectives` will say which. |

**Owner decisions:**

- `useSession.ts` 1269: a run-through keeps recording the stream it started on. If the input
  device changes mid-take, the take keeps the old stream. Leave it (restarting would cut the take),
  or restart the recording when the stream changes?
- `useSession.ts` 1665: `paused` is left out. If the player un-pauses by hand while the input is
  still gone, the session carries on without input until it returns. Leave it, or hold still
  again until the input is back?

## Plan for `useSession.ts` (~2,130 lines, 26 effects, 48 `useState`, 48 refs)

Same approach as `song/visit.ts`: move decisions into pure, tested functions, and leave the hook
to apply them. One step at a time, with `session.test.ts`, `practice.test.ts`,
`session-trust.test.tsx` and `visit.test.ts` green after each:

1. The in-time pass handler (the `playback.lastPass` effect at ~1319, ~200 lines): a pure
   `decidePass(state, pass)` returning a list of actions (conclude, tempo, start/end spot,
   memory stage, push). The effect becomes "decide, then apply".
2. The own-pace take (~1073) and the search take (~1142) the same way.
3. Card setup (~692): a pure `cardStart(card, store, memory)` giving the card's initial state.
4. Then fold `phase`, `queue`, `pos`, `paused`, `away` and `waiting` into one `useReducer` with
   typed actions, mirrored into a ref where async callbacks need the latest value.

Each step changes no behaviour, so the tests are the gate; the owner still plays one session
before shipping, because timing and feel are not covered by tests.

## Notes

- `SongCoachRoom` itself (~1,040 lines) is the next split after `useSession`. Its effects mostly
  wire the session to the room; split it along the same seams once `useSession` returns
  decisions.
- Five unmerged branches remain (`autumn-leaves-tutor`, `main-initial-old`, three `swarm/*`).
  They were left alone.
