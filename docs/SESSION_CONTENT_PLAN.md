# Practice sessions: findings, intent and the owner's decisions

Status: ready for implementation (split). Written against `main` at `d51bf1d`, reviewed and updated with
implementation guardrails. **Two delicate areas are already implemented and verified** (do not rewrite them;
wire into their typed contracts below):

1. **Timing pipeline & verdicts (§4.5):** AudioWorklet attack capture (`src/listen/attackWorklet.ts`,
   `src/listen/useInput.ts`, `src/listen/attacks.ts`, `src/audio/latency.ts`), speaker-to-mic self-test
   (`src/listen/timingAudit.ts`, `src/components/Calibrate.tsx`), realistic human + noise-floor tolerances,
   gross-vs-scatter verdicts, and pattern detection (`src/tunes/scoring.ts`).
2. **Room background visual layer (§4.6 visuals):** OKLCH stage/intensity/moment trajectories
   (`src/pool/stage.ts`), `AbyssalWater.tsx` + `PracticeAtmosphere.tsx` + `src/pool/bus.ts`/`params.ts`/`host.ts`,
   initial `SongCoach.tsx` wiring, and the interactive dev scrubber (`.harness/gl.html`).

**How to read it.** This brief gives you context, evidence and reasoning.

- **Owner decision** marks something the owner has decided. Treat these as requirements.
- **Your call** marks a question the owner explicitly left open (with guardrails noted in §5).
- Everything else is intent with reasoning behind it. The implementation of all remaining sections (§4.1–§4.4,
  §4.6 controls/copy, §4.7 state machine, §4.8–§4.11) is yours: modules, data shapes, constants and order of work.

`docs/PRACTICE_SESSION.md` stays the authoritative description of how sessions behave, so it has to change
along with the behaviour.

---

## 1. The idea everything serves

The owner's reference point is Path of Exile. Everyone knows the efficient way to play it, yet the design
still takes the player's time, because the player wants to give it: the content is good. Here, that means:

- The player can always leave an exercise, quickly, from the guitar or with the mouse. The app never holds
  them back.
- The app also never pushes them on while things are going well. Leaving should be a choice they rarely want,
  because the next tempo, the next phrase or the next variant is right there and within reach.
- The app uses that appetite to slip in what players neglect. When a heavy learning block ends and the player
  is still hungry, that is the moment for a spider or a scale to stretch the fingers and grind some speed.

The current app works against this in two ways. It ends exercises by itself just as the player settles in
(§3.2). And it fills sessions with short, unrelated side cards while the songs the player chose barely appear
(§3.1).

### Teaching principles behind the choices below

- **Mostly-playable material, worked at the edge.** Duke & Simmons advise that most practice time go to
  music that is mostly playable. Songs and each song's frontier should dominate. Side work earns its place by
  serving the songs.
- **Fix errors where they happen.** In Duke, Simmons & Cash (2009), the pianists who retained most addressed
  errors immediately, slowed down for the hard spots and varied tempo deliberately between trials. They sped
  up only modestly to test themselves. This underlies the breaking-down loop and the push.
- **A difficulty sweet spot.** Wilson et al. (2019) found learning is fastest at roughly 85% success. Tempo
  steering should keep the player in a band where most passes work but not all.
- **Interleave, but block new material briefly.** Carter & Grahn (2016) found interleaved practice served
  retention better than long blocks. Brand-new material still needs some repetition in a row before it can be
  interleaved.
- **Consolidation happens between sessions.** A fresh phrase settles overnight; drilling it twenty more times
  today adds little. Spacing, meaning the card box, does the rest.

---

## 2. The player this is tuned for

The owner is the main user. Calibrate to this description, not to an idealised student.

- **Background.** Self-taught. Sings and plays many songs at once, and nearly manages songs like *Ventura
  Highway*. Plays background jazz that listeners respond to. Rhythm is decent, not perfect.
- **Reading.** Sight reading is weak, and reading note durations is not yet natural. They may stay a long
  time at their own pace on a new phrase.
- **Mistakes are normal.** They make some mistake on nearly everything, need about three takes to get
  oriented on anything, and sometimes simply noodle.
- **Practice habits.** Practises after work, with about four songs plus foundations in the curriculum, and
  wants the songs at the centre.
- **Tastes.** Enjoys spiders and scales, and knows not every player would.

---

## 3. What is wrong today

Line numbers are hints from `d51bf1d`.

### 3.1 The songs barely appear

- **Melody is a small share of each deck.** Each song becomes a large deck: Blue Hour (12 bars) gives 90
  cards, Samba Pa Ti 244. The cards span eight families, and only about 18% are melody. New cards are
  introduced in a fixed rotation, `[scales, melody, melody, harmony, reading, ear, fretboard, technique]`
  (`deck.ts:1257`), so melody gets 2 of every 8 introductions.
- **Only the lead song gets a guaranteed melody card.** `planBlocks` reserves one melody card, and only from
  the song leading the session: its filter rejects `c.tuneId !== opts.tuneId` (`planner.ts:434`). The other
  selected songs' melodies can arrive only as due reviews or new cards from `planSession`, competing with
  every side card.
- **A new tune gets the same plan at any length.** The `learningOpening` branch (`planner.ts:229`) returns
  only fresh, unlocked melody chunks, which are the first two (a join needs both chunks at box 2). Plans
  are also fixed when the session starts, so a phrase cleared early cannot be followed by the next one.

A probe ran the real parser and planner on bundled scores (Appendix A):

| Scenario | Planned session |
| --- | --- |
| New tune, 10 / 25 / 45 min | the same two 2-bar chunks every time |
| Returning player, 3 songs, 25 min | 13 cards, 1 of them melody; the two non-lead songs contribute no melody |
| Returning player, 3 songs, 45 min | 15 cards, 1 of them melody; 4 scale cards from different keys |

That matches what the owner experienced: four songs in the curriculum, and almost none of them in the session.

### 3.2 Exercises end too early

- **Climbs end the card.** A clean pass adds +4, or +8 when far below target. After reaching the target,
  "Free ride" adds +4 per pass up to a ceiling. After six climbs the card ends; in Free ride, two misses or
  one silent pass also end it.
- **Example.** A spider whose best is ♩132 starts at 122 and climbs 126, 130, 132, 136, 140, 144. Then it's
  over: about 8 passes, about **50 seconds**. A 2-bar melody chunk also ends in under a minute after its
  own-pace take.
- **Sessions follow from this.** A 12-minute session of four exercises is what the code produces, not a
  misuse of buttons.

### 3.3 Tempo steps ignore how close the player is to their limit

Steps are fixed: +4 or +8 up, −4 down. Re-climbing from 40 to 124 by fours takes 21 passes, and the climb cap
stops it after six. Near the ceiling, +4 is the hard part (3.3% at ♩120); at ♩40 it is trivial (10%). A tempo
already reached today, which should be quick to regain, is treated like a new best, which should come slowly.

### 3.4 Mistakes are treated as failure

Seven missed passes end a card as "fail". At own pace, four unclean takes push the player on to the band.
Only the first pass of a visit gets settle-in grace. For a player who makes some mistake on almost everything
and needs three takes to get oriented, this reads as constant failure.

### 3.5 Timing feedback is probably measuring noise

The owner is told constantly that their timing is off. Their error distribution looks random, which conflicts
with their real-world rhythm. The code makes a measurement problem likely:

- **The tolerance is tight.** `timingTolerance` (`tunes/scoring.ts`) is
  `min(max(35, min(65, 10% of a beat)), 20% of the note spacing)` ms of RMS scatter. For 16ths at ♩120 that
  is **25 ms**.
- **Attack times rest on the main-thread timer.** An attack's time is the `setInterval` callback's
  `performance.now()`, minus the attack's position in the analyser buffer (`listen/attacks.ts`;
  `useInput` polls every 25 ms). The analyser's newest sample carries no timestamp, and audio arrives in
  bursts, so every onset picks up an unknown, varying offset. That offset is probably several to over ten
  ms, more under load such as the living pool working the GPU.
- **Expected beat times are converted between clocks too.** They are mapped from the audio clock to
  `performance.now()`, which is another estimate.
- **The pattern points at noise.** Random scatter is what measurement noise looks like. Real rhythm problems
  have structure: rushing 16ths, early entries after rests, flattened dotted figures, drift.

### 3.6 The room doesn't tell the player where they are

- **No stage signal.** Stage-like flags (`freeRide`, `settling`, `slowed`, `backed`) show only as a class on
  the tempo readout and a coach line. The pool receives per-event `bloom`/`decay`/`heal`/`sweep` plus a
  continuous flow value, but never the stage the exercise is in.
- **Excitement flattens at the top.** Excitement is mostly one axis, and at its peak the room saturates into
  uniform poison-green glow. The owner finds that blunt, though they like the background overall.

### 3.7 Echo shows the answer and punishes searching

- **The answer is on screen.** The two-note interval and tiers 1–2 have `page: true`, so the notation shows
  while the player answers (`deck.ts:1006–1021`). After a wrong note, shadows, the mistake flash and neck
  hints show the target.
- **Searching counts against the player.** Judging uses the melody follower: only notes found first time
  count, and four unclean takes give "fail". Searching by ear is the skill being trained, yet it counts
  against the player, and nothing measures it.
- **Too easy to start.** The owner finds the two-note call trivial.

### 3.8 Notes on a string can't be passed

- **No tolerance for a single wrong note.** A set is 8 prompts, judged by the melody follower. A wrong pitch
  held for about 150 ms is a miss (`WRONG_FRAMES = 6`). `cleanTake` forgives `floor(n / 12)` inner
  mistakes, which is **zero** for 8 prompts. Searching for the note, a fret slide or a misheard harmonic all
  count as misses.
- **A miss turns it into memorisation.** The retake replays the same 8 prompts, so after one miss the card
  tests memory of a sequence instead of the fretboard.
- **Clean can become impossible.** The follower's "you went back" detection (`findJump`) misfires on random
  prompt sequences. Once it fires, `takeStart > 0` and a clean result is impossible (`useSession.ts:883`).
- **The low strings are fragile.** The NSDF window is 32 ms (`pitchDetection.ts:91`), about 2.6 periods of
  low E. At the attack, the third harmonic (a fifth up, e.g. B over E) can win. Any octave is accepted, so
  octave errors pass but fifths don't. This is a hypothesis; log it before changing anything.
- **The string itself is never checked.** Because any octave counts, a B on the G string passes as "B on the
  low E".
- **The screen gives nothing to build on.** It shows a big letter over an empty neck. No string is
  highlighted, and only notes found first time are drawn.

### 3.9 Technique is nine separate cards, and the curriculum switch does nothing

- **Nine separate cards.** There are four spiders (1-2-3-4 → 4-3-2-1 → 1-3-2-4 → 1-4-2-3, chained), the
  rhythm pyramid, two string-skipping drills, shifting and enclosures. Each is its own card, with its own
  box, schedule and best tempo.
- **Every deck has all nine.** `buildDeck` adds all of them to every song's deck (`deck.ts:1185`).
  `mergeCurriculumIntoDeck` then skips them as already present, and `foundationIds` is only read by the
  curriculum code and its view. So switching foundations off in the curriculum does not remove them from
  song sessions.
- **No shared progress between spiders.** A newly unlocked permutation starts at its own slow tempo (♩58–64)
  even when 1-2-3-4 is at ♩132.

### 3.10 Thin or unrelated material

- **Near-empty melody cards.** Samba Pa Ti has a 3-note chunk. The owner's screenshot shows "A section in
  time" with 2 notes in a bar at ♩152, and in that bar one beam spans the whole bar with no rests drawn, which
  also suggests a notation bug.
- **No check that the part is a melody.** Nothing tests whether an imported part really is one: its density,
  or long empty stretches.
- **Reading strays from the songs.** It falls back to famous public-domain tunes even when the songs have
  reading lines of their own. The owner wants to keep those tunes.

### 3.11 What works and should stay

- the card box, and scale boxes shared across songs;
- phrase chunking, joins, sections, memory and whole-tune cards;
- song-anchored harmony, ear and improvisation cards;
- spot detection;
- the shadow melody;
- the flowing score;
- the guitar gestures and note-key allocation;
- the one-way pool bus;
- run-throughs with recording and weak bars;
- goals.

**And the background.** The owner rates the background very highly. Evolve it; don't replace it.

---

## 4. The design

### 4.1 Session composition: the curriculum is a promise

**Owner decisions**

- **Everything selected gets played.** Choosing "practice curriculum" means every selected item gets played
  in that session.
- **Length follows from the selection.** A session runs as long as its content needs, not a fixed
  10/25/45-minute budget. Longer sessions are fine. A "short on time" option can play each item briefly.
- **Missed items go first next time.** If the player stops early, whatever was not reached comes first in
  the next session.
- **Side work takes 30–50%.** Ear, reading, fretboard, technique and scales can take 30–50% of the session,
  between the song blocks, as long as getting out of any exercise stays quick.
- **New material is cut into 2-bar units.** A single bar is split out only when the app sees it is needed,
  then joined back. Four bars is too much to start with; single bars too little.

**Intent**

- **The songs carry the session.** Each selected song gets real time. A song still being learned is worked
  at its frontier:
  1. retrieve the phrase learned last time;
  2. learn the next 2-bar unit;
  3. join it to the previous one;
  4. play the section;
  5. later, play it from memory.

  A song already learned gets maintenance: a due section, memory work, or the whole tune at tempo.
- **Plans grow during the session.** When a phrase is cleared quickly, the next frontier unit should follow
  in the same session.
- **Side work serves the songs.** Ear calls, reading lines and harmony cards are drawn from the session's
  songs where possible. Short side cards between song blocks give the interleaving benefit.
- **Alternate head and hands.** A cognitively heavy learning block followed by a physical grind (technique
  or scales) keeps energy up, and puts technique where the player is hungry for it.
- **A closing run is suggested.** Ending with a run of everything learned so far, from bar 1, would be a
  musical close that feeds next session's weak bars. The owner did not decide on this.

### 4.2 Learning versus grinding: when an exercise ends

**Owner decisions**

- **Into the band early and on purpose.** Playing in time with the band soon is how rhythm gets learned. Own
  pace is a fallback, not a gate.
- **New material starts slow in time.** If the player is still working it out, it drops back to own pace,
  and the card returns a few items later in the session.
- **No cap while it's going well.** While progress continues, the exercise continues.
- **The app may end a learning exercise** when it judges the phrase has had enough for today. The owner is
  fine with this: sometimes it really is enough.

**Intent**

There are two kinds of exercise, with opposite exit rules.

- **Learning something new** (a first visit to a phrase). Note that `tunes/learn.ts` currently sets
  `read: true` on `new` steps (which puts the player in own-pace first); flip that intentionally so new
  material starts slow in time (`♩40`) and falls back to own pace when needed. Own pace takes as long as
  needed. Once the phrase holds up in time and further passes add little, the app moves on. A fresh phrase
  consolidates overnight, and ending protects energy for the next item. Staying must still be possible with
  one gesture. **Recommended day-1 "enough" rule (Your call):** conclude a brand-new phrase once it lands
  2 consecutive clean passes at or above ~65–75% of the song's tempo (or after reaching song tempo if the
  song is already slow), unless the player chooses to keep pushing.
- **Grinding speed or fluency** (spiders, scales, a known melody pushed toward tempo). These are open-ended.
  The app never ends one while the player is still setting new highs or playing in the sweet spot. When the
  day's target is reached, the room shifts (§4.6), but nothing stops. The app only suggests moving on when
  progress stalls or fatigue shows, and the player decides.

### 4.3 Tempo

**Owner decisions**

- **Every new phrase starts at ♩40.** If it's easy, a clean first pass moves up quickly anyway.
- **Steps come from how clean the pass was and how close the player is to their ceiling.** The ceiling is
  the best tempo on this card, or the song's tempo for new material. These defaults were agreed; tune them
  with use:

  | Pass | Step |
  | --- | --- |
  | Clean first time | close about 40% of the gap to the ceiling |
  | Minor errors | close about 20% |
  | Rough but holding together | hold for another go |
  | Falling apart twice | step down about 5–10% |
  | Mostly wrong twice | back to own pace; the card returns later in the session |
  | Above the player's best | +2 per clean pass |

- **Slow tempos need a finer pulse.** The pulse must subdivide down to the phrase's smallest note value,
  e.g. a soft 16th shaker under a 16th-note phrase at ♩40. Today only 8ths fill in, below ♩84.

**Why the gap rule.** It answers the owner's observation that 120→124 is harder than 40→44 without separate
zones: steps shrink by themselves as the gap closes.

| Case | Tempo after each clean pass | Passes |
| --- | --- | --- |
| New phrase, song at ♩120 | 40 → 72 → 92 → 104 → 110 → 114 → 116 → 118 → 120 | 8 |
| The same, with a minor-error pass at 92 | 92 → 98 instead of 92 → 104 | — |
| Re-climb after falling to 40, best today ♩124 | 40 → 74 → 94 → 106 → 114 → 118 → 120 → 122 → 124 | 8 |
| Today's fixed +4 | 40 → 44 → … → 124 | 21 |

**Implementation details settled.**
- A tempo reached today is a known ceiling, so re-climbs are fast by construction.
- **Cap single-step jumps** at a reasonable ceiling (e.g., `min(24 bpm, current * 0.35)` or similar) on top of
  the 40% gap rule so a first pass at ♩40 toward a ♩120 song doesn't jump +80% speed (`40 → 72`) in one step
  and cause an avoidable stumble.
- **Orientation grace vs. dropping to own pace (§4.4):** passes 1–3 are free orientation (never recorded as
  misses or failures), *except* "mostly wrong twice" may still drop to own pace early during passes 1–2 if the
  player is clearly lost at ♩40.
- How "clean" and "minor errors" are defined depends on §4.4 and the already-implemented timing contract in §4.5.

### 4.4 Mistakes, orientation and breaking down

**Owner decisions**

- **Missing never ends a card.** There is no fail count. The player leaves when they want, with the mouse or
  the Next gesture; the app only suggests.
- **Orientation is free.** The first ~3 passes of every visit, and the passes after a pause, count for
  nothing. A clean one may still count.
- **Long fights are only a suggestion.** A long fight without progress produces something like "Steady at
  ♩96 today. Move on?", never a forced end, never a fail screen.

**Intent**

- **Mistakes are the normal case.** To steer the tempo, judge a pass mainly against the player's own recent
  passes on this card, with forgiving absolute floors. Roughly 10–15% of notes off should still count as
  minor errors. Recording a best tempo stays meaningful but realistic: around 90% of notes, and time that
  isn't grossly off (see §4.5).
- **Noodling isn't a miss.** A pass that barely resembles the passage means the player isn't attempting
  yet. Ignore it rather than score it.
- **Keep a bar-by-bar picture of what the player understands.** For every bar of every song, track how
  reliably the notes land, how reliably the timing holds (once it can be trusted) and the fastest tempo the
  bar has held up at. It persists across visits. This is what decides which bar to split out, where a
  passage's real ceiling is (its weakest bar), and what the next visit starts with.
- **Breaking down.**
  1. When one bar of a 2-bar unit keeps failing, take that bar alone with the band, lower, using the same gap
     rule.
  2. Once it holds, rejoin it to the 2 bars just under where they were working, and continue the climb.
  3. Still failing at ♩40 means own pace for that bar until it is clean, then back with the band from 40.
     The re-climb is fast because the ceiling is known.
- **Pitch problems and timing problems are different.** Wrong notes call for slower tempos or own pace.
  Right notes with wrong timing call for rhythm work, and the app can already isolate a bar's rhythm on one
  note. But see §4.5: rhythm work should only be prescribed for patterned timing errors.
- **Park and return.** After sustained struggle (minutes, not two drops to own pace), a card can be set
  aside and come back a few items later.
- **The next visit checks first.** It starts with the whole 2 bars once, to see what settled overnight, and
  goes to the weak bar only if it is still weak.

### 4.5 Timing measurement *(Implemented — do not rewrite; consume this contract)*

Already built and verified on this branch. **Do not modify** `src/listen/attackWorklet.ts`,
`src/listen/useInput.ts`, `src/listen/attacks.ts`, `src/listen/timingAudit.ts`, `src/audio/latency.ts`, or
the tolerance math in `src/tunes/scoring.ts`.

- **AudioWorklet capture (`src/listen/attackWorklet.ts`, `src/listen/useInput.ts`, `src/listen/attacks.ts`):**
  `useInput` attaches an audio-thread `AudioWorkletNode` (`piekey-attack-detector`) on its interactive
  `AudioContext`, converts worklet `ctxTime` to `performance.now()` via `createClockAnchor(ctx)` (median/EMA
  filter in `src/audio/latency.ts`), and forwards `frame.attacks` + `frame.timingSource` (`"worklet" | "analyser"`)
  through `createAttacks()` transparently to every consumer, with automatic `AnalyserNode` fallback in `jsdom`
  and older browsers.
- **Speaker-to-mic self-test (`src/listen/timingAudit.ts`, `src/components/Calibrate.tsx`):**
  The calibration screen exposes **test timing pipeline** (`startTimingAudit` / `analyzeTimingAudit`), measuring
  RMS/MAD scatter separately from constant acoustic+hardware delay and persisting the audited noise floor per
  hardware setup (`guitar-timing-audit`). Helpers: `measuredNoiseFloorMs()` and `isTimingTrusted(input.timingSource)`.
- **Verdicts & pattern detection (`src/tunes/scoring.ts`):**
  - `timingTolerance(beatMs, spacingMs, noiseFloorMs)` enforces a realistic human floor (~38–40 ms even for
    fast 16ths) and folds any audited pipeline noise floor in quadrature.
  - `assessTiming(offsets, bpm, spacingMs, { noiseFloorMs, trusted })` returns
    `{ fit, ready, measured, grossError, steeringPass, trusted, scatterBand, limitMs }`.
    When `trusted` is false, `steeringPass` is `!grossError` (only gross rhythm failure steers tempo; fine
    scatter stays informational).
  - `detectTimingPatterns(notes, beatMs, fit)` returns structured `TimingPattern[]`
    (`"early-after-rest" | "rushed-subdivision" | "rushing-drift" | "dragging-drift"`). Use this — never
    random scatter — when deciding whether to prescribe rhythm-on-one-note drills.

### 4.6 Stage, feedback and the background

**Visual layer *(Implemented — do not rewrite; emit via this one-way contract)***

The WebGL/OKLCH visual evolution is already built across `src/pool/stage.ts`, `src/components/AbyssalWater.tsx`,
`src/components/PracticeAtmosphere.tsx`, `src/pool/bus.ts`, `src/pool/params.ts`, `src/pool/host.ts`, and
`.harness/gl.html` (dev scrubber — run `make run` and open `http://localhost:5173/.harness/gl.html`).
**Do not modify** `AbyssalWater.tsx`, `src/pool/stage.ts`, `src/pool/engine/*`, or `.harness/gl.html`.

Wire your new session states in `SongCoach.tsx` exclusively through `PracticeAtmosphere`'s one-way props:

```ts
// From src/pool/stage.ts
type RoomStage = "idle" | "settling" | "climbing" | "struggling" | "cleared" | "push" | "long-fight";
type RoomMoment = { kind: "clean-pass" | "new-best" | "cleared" | "push-start" | "push-return"; serial: number; strength?: number };
```

- `SongCoach.tsx` already derives `idle | settling | climbing | struggling | cleared`, computes `intensity`
  (`0..1`) via `computeRoomIntensity(...)`, and emits `clean-pass` / `new-best` / `cleared` moments.
- When you implement §4.4 (long fight) and §4.7 (30 s push above tempo), simply extend `SongCoach.tsx`'s stage
  mapping to emit `"push"` / `"long-fight"` and `"push-start"` / `"push-return"` moments.
- The visual switch `guitar-room-stage-fx` (`readStageFxEnabled` / `setStageFxEnabled`) allows live A/B
  comparison against the legacy shader.

**Control and moving on *(In scope for implementation)***

- **Keep Next/Leave dedicated and unconditional** on its own note key (never share it with Hold or Push, so
  §1's "always leave quickly" can never misfire). Bind **Hold / Push** to a separate contextual note key; the
  mouse always works for all actions.
- Tempo nudges are announced a pass ahead.
- When progress stalls, a preview of the next item can fade in, so curiosity, not instruction, pulls the
  player on.
- **Your call:** whether the music also relaxes when cleared (a softer click, the band easing back), and
  how much text appears during play. If any, keep it to facts. No kitsch: no text bursts, stars or confetti.

### 4.7 Push above tempo, then return

**Owner decisions**

- **The app offers a push once the player is stable.** The push is about 10% above the stable tempo, for
  30 seconds.
- **Then back down to exactly where they were.**

**Intent.** Mistakes during the push never count. A clean pass afterwards may set a new best; the push passes
themselves never do. The push gets its own burst in the background and the return a clear, calm look, so the
"now it feels easy" contrast is felt.

The evidence for this technique is practitioners' experience rather than controlled studies, which is
another reason to keep it short and penalty-free.

### 4.8 Echo by ear

**Owner decisions**

- **No pitches shown until the call is done.**
- **Distance hints while searching.** A wrong note shows how far, and in which direction, the target is,
  through shape and colour. It never names the pitch.
- **Searching is counted, not punished.** The player wants progress over time measured in wrong notes and
  time to find each note.
- **Track progress with intent.** Track first-note accuracy (finding where the call starts within the key)
  and each interval separately (by direction and size), so practice can target weaknesses deliberately.
- **Song fragments are their own cards.** Short fragments of about 3 notes from the songs become echo
  cards. They are never a gate before learning a phrase; the owner found an ear-first step punishing.
- **Balance ear and sight.** The owner wants to train both equally, so ear slots stay short.
- **Judge pitch only,** no rhythm.

**Intent**

- **What the screen shows.** One dark bead per note of the call, each lighting when found, plus the
  distance hints. At the end, reveal the notation, the neck and the path taken. Hints can fade as the level
  rises.
- **Difficulty adapts.** It starts at a level that is actually challenging, not two notes. Easy calls make
  the next one harder; struggling makes it easier. Possible difficulty axes: number of notes, leap size,
  range, notes outside the key, dropping the tonic chord, fewer replays, and calls aimed at weak intervals
  and weak starting notes. Two-note calls return only if interval trouble shows. The tonic chord underneath
  helps the player work out the scale.

### 4.9 Notes on a string

**Owner decisions**

- **Show the staff, with the name while new.** The prompt is the note on the staff, with its name shown
  while the player is new (fading later).
- **Distance hints, as in echo.**
- **Only notes on strings.** Keep it to drilling notes on strings, with no progression into positions or
  lines; reading cards cover those.

**Intent**

- **Why the staff.** Reading on guitar combines three skills: decoding notation, finding the pitch on the
  neck (the guitar's bottleneck, since each pitch lives in several places), and doing both continuously in
  time. This card isolates the second skill, drilled from notation, untimed.
- **Searching is allowed.** Use a follower that waits on each prompt, counts wrong tries and never advances
  on a wrong note. It never re-runs the same sequence, and has no "went back" detection.
- **Feedback.** Each found note lights its fret with the name, and it stays lit, so the string's map builds
  up over the set. At the end, frets are coloured by time to find, and slow frets come back more often.
- **Acceptance is strict but honest.** Accept the exact pitch, plus an octave up on the E and A strings,
  where the detector often hears high; not any octave anywhere. Be honest about the mono-mic tradeoff: accepting
  +1 octave on E/A means an octave-higher pitch on an upper string will also match, so do not claim physical
  string verification on E/A. Confirm the low-string detection problem with logs first (§3.8), then fix it for
  this card: more stable frames, tolerating alternation between the pitch and its octave, ignoring harmonics of
  the previous answer still ringing.
- **Content.** Prompts come from the songs' keys, favouring notes the melodies actually use on that string.
  8 notes per set unless use suggests otherwise.

### 4.10 Technique, spiders and scales

**Owner decisions**

- **The curriculum is the switch.** Selected foundations appear; unselected ones don't.
- **Spiders become one family with shared progress.** Permutations are rotating variants. A newly met
  permutation starts near the family's level (about 80% of the best spider tempo), not at ♩60. Future
  variants, such as string-skipping or diagonal spiders, join the family instead of becoming new buckets.
- **A plain way to do just technique.** The owner sometimes "just wants to do some technique". A
  technique-only focus mode already exists from Home. It should be quick to reach from the room and plain,
  with no kitschy or sloppy UI.
- **Scales flow in.** The owner enjoys scales and wants them to appear regularly, especially when relevant
  to the song, much like a spider. They are not capped at one per session.

**Your call**

- **Per-session presence.** Whether each selected foundation family appears every session, or families
  rotate.
- **Nothing selected.** Whether a light spider appears when no foundations are selected. The section 1 idea
  suggests technique belongs in sessions; the owner left it open.
- **Keys.** Whether string-skipping, shifting and enclosures play in the key of the song just worked on (for
  carry-over) or in keys the songs rarely visit (for breadth, as now).
- **Placement and mechanism.** Where technique and scales sit; the hungry slot after a learning block is the
  natural place. And how scales are chosen, e.g. like a foundation family that favours the current song's
  key and position.

### 4.11 Material quality

**Owner decisions**

- **Keep the public-domain tunes for reading, and add more.** Build a library of good classical motifs in
  all keys. They need provenance: public domain, transcribed originally, recorded in `ASSETS.md`.

**Intent**

- **A floor on musical content.** A 2-bar unit needs enough notes to be worth a card (roughly 5–6). Thinner
  units merge with a neighbour, and a section with very few notes gets no card of its own.
- **Flag thin parts.** If the imported part is mostly rests, sparse, or silent for long stretches, flag it
  in the Library ("This part has few notes. Choose another part?"), and don't schedule it for learning
  until the player confirms.
- **Check the renderer.** Check rest and beam rendering for bars like the one in §3.10.
- **Reading draws from the songs first** (lines over their chords, melodies with notes moved), then the
  motif library.

---

## 5. Constraints & implementation guardrails

`AGENTS.md` has the full rules. Follow these concrete guardrails so nothing regresses:

- **Played from the guitar.** Any new action needs a played gesture shown on screen, plus a button. No
  command may sit on an open-string pitch class. Note keys are allocated around what the card plays. The D♯5
  menu summon stays as it is.
- **The pool and atmosphere are decoration.** Rooms publish to them one way (`PracticeAtmosphere` props /
  `PoolBus`), and nothing reads pool state back into practice. No CSS `filter` inside the moving score river:
  it repaints the score every frame.
- **Credit must be earned.** Unscored, self-guided play earns no credit. A recorded best tempo comes from the
  actual stable tempo of a clean pass, never from the UI's tempo setting.
- **Data rules & sync/backup coverage (CRITICAL).** This plan introduces five new portable datasets:
  1. Bar-by-bar mastery per song (§4.4)
  2. Missed-item carry-over queue between sessions (§4.1)
  3. Echo first-note & per-interval accuracy stats (§4.8)
  4. Notes-on-a-string per-fret time-to-find stats (§4.9)
  5. Unified spider-family progress & variant rotation (§4.10)

  Every portable field/store **must** be validated in `src/sync/model.ts`, merged deterministically in
  `src/sync/merge.ts`, and round-tripped in `src/tunes/backup.ts`. Storage keys keep their names, and older
  snapshots/stores without these fields must still load cleanly.
- **Two selection stores feed a session.** Selected tunes live in `src/song/sessionSet.ts` (`guitar-session-set`),
  while selected foundations, scales and custom exercises live in `src/song/curriculum.ts`; both are combined
  in `src/components/PracticeRoom.tsx`. Unify how §4.1 consumes both, keep `src/song/resume.ts`
  (`partialSession`) compatible with dynamic mid-session plan growth, and update/preserve Ready-screen `Length`
  (`F` key / "short on time") and its tests cleanly.
- **Chunking migration (§4.1 & §4.11).** `src/tunes/learn.ts` currently slices 2–4 bar natural phrases
  (`MIN_CHUNK = 2, MAX_CHUNK = 4`). Reverting to 2-bar units (and merging thin <5–6 note units) will change
  generated chunk card IDs for tunes with existing progress — inherit/seed new chunk boxes & `bestCleanBpm`
  from overlapping saved chunk cards or bar-mastery data so upgrades never silently erase progress.
- **Keep `src/song/useSession.ts` modular.** `useSession.ts` is already ~1,800 lines. Extract pure,
  unit-tested logic modules under `src/song/` (e.g. gap-tempo calculator, bar-mastery & breakdown reducer,
  30 s push-above-tempo state, search-based echo & notes-on-a-string followers) before wiring them into
  `useSession.ts`.
- **Generated material is seeded,** not random. Log every newly added public-domain classical reading motif in
  `ASSETS.md`.
- **Ship in small verified slices.** Run `make map-update` whenever files are added/moved, update
  `docs/PRACTICE_SESSION.md` alongside behavior changes, and run `make check` before handoff.

## 6. What only the owner can check

You cannot hear a guitar. The owner has to judge:

- low-string detection;
- the timing self-test against how timing feels;
- whether climbs and re-climbs feel right;
- the cleared mood and the push contrast;
- the background experiments, by eye;
- the flow of a full session with four songs.

Say plainly what you could not verify.

---

## Appendix A: the probe behind §3.1

The probe parsed `src/tunes/demos/blue-hour.musicxml` and two staged arrangements of Samba Pa Ti with
`parseMusicXml` (with jsdom's `DOMParser`). It built decks with `buildDeck`, mixed them with `mixDecks`, and
called `planBlocks` for 10/25/45 minutes against two stores:

1. an empty store;
2. a store where every song's opening chunks and joins were at box 3, and technique, ear, fretboard and
   scale cards had been met and were due.

The two Samba arrangements stood in for the owner's other songs. In Vitest, which already provides jsdom,
the core is:

```ts
const sheet = parseMusicXml(readFileSync(path, "utf8"), "Blue Hour");
const deck = buildDeck(sheet, buildTimeline(sheet), { round: "2026-12-05:3", seen: {} });
const plan = planBlocks(mixDecks(deck, guests), store, "2026-12-05", { minutes: 25, tuneId: sheet.id });
```

The repo's `node_modules` are macOS builds, so run it on the Mac.

## Appendix B: where things live

| Area | Where |
| --- | --- |
| Session plan & resume | `song/planner.ts` `planBlocks`; `song/leitner.ts` `planSession`, `applyResult`; `song/resume.ts` |
| Deck and intro order | `song/deck.ts` (technique loop ~1185, streams ~1257, `after = opening` ~1283, ear ~950, fretboard ~1105, `mixDecks` ~1404) |
| Melody plan | `tunes/learn.ts` `buildPlan` (`MIN_CHUNK` / `MAX_CHUNK`) |
| Curriculum & tune set | `song/curriculum.ts`, `song/sessionSet.ts`, `components/PracticeRoom.tsx` `sessionLead` |
| Visit, tempo, verdicts | `song/useSession.ts` (extract pure modules rather than growing inline) |
| Problem bars | `song/spot.ts` |
| Judging and following | `song/judge.ts`, `follow/follower.ts`, `tunes/scoring.ts` *(timing verdicts/patterns done)* |
| Input & timing *(done)* | `listen/attackWorklet.ts`, `listen/useInput.ts`, `listen/attacks.ts`, `listen/timingAudit.ts`, `audio/latency.ts`, `components/Calibrate.tsx`, `pitchDetection.ts`, `tunes/usePlayback.ts` |
| Technique | `song/technique.ts` |
| Room & background *(visuals done)* | `pool/stage.ts`, `components/AbyssalWater.tsx`, `components/PracticeAtmosphere.tsx`, `pool/bus.ts`, `pool/params.ts`, `pool/host.ts`, `components/SongCoach.tsx`, `.harness/gl.html` |
| Note keys | `song/notekeys.ts` |
| Sync & backup | `sync/model.ts`, `sync/merge.ts`, `sync/journal.ts`, `tunes/backup.ts` |

## Appendix C: references

- Duke, R. A., Simmons, A. L., & Cash, C. D. (2009). It's not how much; it's how: Characteristics of practice
  behavior and retention of performance skills. *Journal of Research in Music Education*, 56(4), 310–321.
  Summary: <https://www.musicmark.org.uk/news/8-things-top-practicers-do-differently/>
- Duke & Simmons, *Tips for effective practice*:
  <https://cml.music.utexas.edu/online-resources/intelligent-music-practice/10-tips-for-effective-practice>
- Wilson, R. C., Shenhav, A., Straccia, M., & Cohen, J. D. (2019). The Eighty Five Percent Rule for optimal
  learning. *Nature Communications*, 10, 4646. <https://pmc.ncbi.nlm.nih.gov/articles/PMC6831579>
- Carter, C. E., & Grahn, J. A. (2016). Optimizing music learning: Exploring how blocked and interleaved
  practice schedules affect advanced performance. *Frontiers in Psychology*, 7, 1251.
  <https://pmc.ncbi.nlm.nih.gov/articles/PMC4989027>
- Practising above and below target tempo (practitioner sources):
  <https://practicing-guitar.readthedocs.io/en/latest/part-3-techniques/tempo-variations.html>;
  <https://bulletproofmusician.com/jason-sulliman-on-why-fast-practice-can-be-more-efficient-and-effective-than-slow-practice/>
