# The practice session

How the session in the Play tab (`src/song/`, `src/components/SongCoach.tsx` and its parts in `src/components/coach/`, hosted by `PracticeRoom`) is
meant to behave, and why. The rule behind all of it: the app reacts to what the player does; it
does not tell them what to do.

## The guitar is the controller

| Gesture | Where | Does |
| --- | --- | --- |
| A note held ~0.4 s (shown on screen next to what it works) | exercises | hear it again · your pace · in time · contextual action (stay on a new phrase) · previous exercise (when past the first) · next exercise |
| The same, by note name in any octave | before and after a session | carry on · free play · settings · other tune · shuffle |
| D♯5 (high e, fret 11) struck three times quickly, or held 1.3 s, released into quiet, then held again 0.6 s | exercises, free play, instruments | the six-string menu (tempo, click, tuner, sound output, …) |
| A free note tapped twice | exercises, open drawer | gear, calibration, the drawer's switches |
| F (any octave) held | ready screen | curriculum scope (`everything selected → short on time → just technique`), or session length (`10 / 25 / 45 min`) in focused modes |
| The shown note held, while "Heard … · Keep as shape" is up | scale runs | keep the pass just played as a shape of its own and switch to it |

Note keys (`song/notekeys.ts`) have home notes outside what exercises play (E5 hear, F5 contextual `act`, F2 pace, F♯2 prev, G2 time, G♯2 next). `Next` stays dedicated and unconditional so leaving an exercise never misfires; contextual `act` (F5) stays on a new phrase past its day-1 target. A
card that sounds a key's home note, itself or through its band, gets the nearest free note
instead. Allocation reserves every octave of what the player plays: chord tones, improvisation
choices and, unless the card is exact, melody notes. A note asked for on the neck is searched
for, so every fret (0–15) of its string, or two semitones around a position's answers, stays free
of keys too. Tones a chord scorer only tolerates stay free, so chord cards keep their keys; tone keys use the same pitch classes. In free play,
whole-tune cards and improvisation every note is music; direct held-note and double-tap
shortcuts are disabled. The deliberate guitar menu remains available.
It is called with D♯5 (`SUMMON_NOTE`, high e fret 11): fretted and above the default fret-10
range, because open strings ring on and get tuned. The fast way in is three separate strikes of
it (each ≥70 ms, under 450 ms apart, within 2.2 s); any other pitch between them cancels, and
the coach ignores it while the music itself can sound D♯5. The "Sound & setup" page has a
Settings row that opens the settings drawer. No note key or tone key uses it, and the
coach ignores it while the current or previous target can sound it. Its first hold only arms
it; at least 150 ms of quiet and a fresh second hold within five seconds confirm it. A
different intervening pitch cancels. One sustained musical note cannot open the menu. The menu
waits for the opening note to stop or change before accepting a fresh row hold (0.6 s). Its six
rows are the first fret of each string (F, A♯, D♯, G♯, C, F; any octave, F split by register);
the tune chooser uses the same six notes. A quiet scrim separates the menu from the music; its
rows remain reachable on phone screens.

No command anywhere sits on an open-string pitch class (E, A, D, G, B): open strings ring on and
get tuned. Ready uses A♯ free play, C♯ settings, G♯ mix, F length, E♭ without scoring, F♯ tune
and C instruments (the metronome is a switch inside); the summary uses C, A♯, C♯, F and F♯. On
Ready, playing any short 3-note fretted phrase (three distinct consecutive pitch classes within
about 1.8 s per step) begins the session; exact open-string pitches stay free for tuning and a
single held note never starts the session.
Double taps are off while the six-row menu is open; the paused drawer prefers the card's own
notes to open strings.

**Choose tune** lives inside this room, including from free play. It shows the library as a row
of cards (A♯2/D♯3 move, G♯3 reviews); outside a matched list, F4 puts the highlighted tune in or
out of the **next session** (`song/sessionSet.ts`). A change to that set made while a session runs
applies when the next one starts, so the running deck never changes under the player. The room
sits under the shell's header; fullscreen is only the settings switch. Another tab, the header's
Back or browser Back park the room: input stops reaching it and a running session pauses, then
resumes when the player returns to Play (a dot on Play marks a waiting session). While an
exercise runs and the mouse is still, the header dims with the room's own chrome. Esc (outside
fullscreen) ends the session and closes the room. The tune chooser's optional **Listen to
opening** only listens while explicitly armed. Matching needs at least six fresh attacks and
three pitch classes from an original-key opening; octaves may differ. It offers candidates,
then a separate review and fresh confirmation. Recognition alone never changes music. A change
waits for practice saves and keeps the outer writer boundary. Save failures stay
in the picker for retry. Menus and pickers suspend scoring, clocks and auto wake/reconnect;
closing one only releases a pause it owns.

## The session's shape

In full curriculum mode (`focus === "all"`), Ready plans the whole selected curriculum (`song/planner.ts` `planCurriculum`): every selected song (excluding unconfirmed thin parts flagged by `partDensity` until confirmed in Library), every selected foundation family (one least-seen variant per family so spider permutations rotate), every selected standalone scale and every recorded custom exercise gets played, and session length follows from what is selected rather than a fixed minute cap. Holding `F` on Ready cycles **Session · everything selected → Session · short on time** (each item briefly) **→ Session · just technique**. Unplayed items left when a session ends early are persisted to `guitar-carry-v1` (`song/carry.ts`, synced across devices) and placed first next time. They take their own item's place in that next session rather than adding to it: a song's leftovers count towards its three passages (one when short on time), a leftover spider is that family's variant for the day, and leftover side work comes out of the same 30–50% share. What does not fit is dropped from the queue, not lost: it is still new or due, so later plans find it again. A session is therefore always about one session long, however often the last ones were stopped early.

Each song still being learned is worked at its frontier (2-bar units, merging units under 5 notes with a neighbour; existing progress on older 2–4 bar chunks is migrated by `seedUnits` in `song/leitner.ts`): retrieve the recent phrase, learn the next unit, then join/section/memory as they open. When a phrase clears early in a session, the plan grows mid-session with the next frontier unit (up to 4 per tune). The first of them follows at once; any more wait until the session's other songs have had their turn (`growthIndex`), so one song going well never costs another its place. Once a song's parts are learnt, the whole tune (and, when that is known, the run-through) has a place in its block whenever it is new or due, beside one due part; it does not wait for the parts to stop being due. Side work (ear, reading, fretboard, harmony, technique, scales) takes 30–50% of the session and serves the session's songs where possible, placing a physical grind (spider or scale) in the slot right after a heavy learning block. Focused modes (`changes`, `scales`, `reading`, `ear`, `technique`) still use `planBlocks` with 10 / 25 / 45-minute budgets: key- and position-anchored warm-up, bounded focus (at most 3 cards), review, mid-session pattern-breaker reset, and music. A new tune opens directly on Bar 1 (its opening phrase), while **Hear the tune** remains an optional one-click listen on Ready. Clicking any previewed exercise on Ready starts the planned session from that card, and a lightweight neck-region pill lets the player target a fret window (e.g. frets 5–8 or 10–13) without policing fingerings. Quick tuning on Ready is a single-pass, non-blocking helper: open strings check tuning while a 3-note fretted phrase or **Begin session** starts right away. The focus is the mistake the player's history shows most (`song/profile.ts`), kept for up to ten days and dropped once it has halved; without one, the last run-through's short bars or a skill left alone for a week. The focus is always a part: the whole tune and the run-through show every mistake most, being the longest, but they stay music and never become the focus. It is named as one fact ("Leaps · 41 % missed"), never as advice.

The opening three exercises are visible before starting. Input status and connection/reconnect
actions sit beside the held-note start gesture; the option notes are shown separately. During a
session the phase and exercise number stay visible. The displayed note actions and guitar menu
also work as buttons.

All blocks, including focus work, fit the selected estimated budget; a melody is reserved for
the ending when one fits. The estimate is not a countdown: retries and time spent on a passage
can extend it. If nothing fits, the ready screen offers a longer length or free play. Mixed-tune
attempts are ordered by timestamp (day/order for older data) before adapting the new-card count.
From Practice or a focused mode, choosing an exercise opens that exact card on the ready screen.

A selected musical goal fixes a short arrangement-specific route and personal start/target tempo.
The planner favors its relevant tasks while retaining due review and a musical ending. New goals
never rewrite the imported score tempo. Goals appear in Practice, Songs and Progress; their
completion evidence is distinct from lifetime review boxes and historical milestones.

Ready offers **Practise without scoring** before a fresh microphone request. This starts the same
session engine with playback and manual actions, without listening-based verdicts. Activity is
saved with source `self`; it earns no automatic box, kinship, accuracy or clean-tempo credit. A
failed or denied microphone therefore leaves a useful practice route available.

**Finish after this pass** is reachable through the shown time-note action and its button. During
a timed pass it waits for that pass to finish, then opens the summary; elsewhere it finishes at the
next safe boundary. **Stop now** remains available. Neither action awards an unfinished pass.

## Scale shapes

A scale exercise is played where the player chooses: the deck's own line, one of the key's five
CAGED shapes, or a version of their own. The shape sits under the card title (click for the
list) and on the guitar menu's Session page (the Shape row cycles through them). A chosen shape
is new music: the visit starts over and the shape keeps its own box and tempo. On a scale run,
a whole pass up and back that is not the score (another turnaround, no notes under the root,
notes added or left out; a couple of slips do not count) shows what was heard,
"Heard C3 → A4 → C3 · 17 notes", with a note to hold to keep it. Nothing changes unless it is
kept; × or simply playing on leaves it.

## One exercise

`intro → (listen) → in time (own pace on fallback) → result`, driven by the pure visit engine (`song/visit.ts`) wired in by `song/session/judgePass.ts`. Transitions are snappy (`intro` 0.8 s / 1.4 s new, guitar-woken after a 280 ms ringout guard), while real `result` outcomes stay on screen until the player clicks Continue, presses Space/Enter, or holds the `Next` note key after a 1.5 s settle guard (stray trailing notes never dismiss results; explicit skips still advance in 0.5 s). New melody phrases enter straight into slow time with the band at **♩40** (own pace is a fallback rather than a gate, reached automatically after two mostly-wrong passes or anytime via its note key). Asking for in time while a pass is already playing changes nothing: the pass carries on.

- **Your pace.** The cursor waits for each note. Going back is followed, not punished. A take
  starts on a fresh attack, so a string still ringing is not its first note. A take is clean when
  the notes landed first time, forgiving the first and last note and one stray mark in twelve
  (`song/judge.ts`): detection is least reliable at the edges of a phrase. When the same bar comes
  out short in two takes running (by itself, or with a slip in the bar beside it each time), that
  part is taken out straight away (`song/spot.ts`): there is no band to keep going. A take begun
  part-way, after going back to the hard part, counts for the bars it played.
- **In time (Orientation → Gap-rule climb → Cleared / Push).**
  - **Orientation & no fail count.** The first three passes of every visit (and two after a pause)
    are free orientation: rough or missed passes count for nothing, while a clean one still counts.
    Noodling passes (under 15% resemblance) are ignored rather than scored. Missing **never** ends
    an exercise; there is no fail count. The player leaves whenever they want via `Next` or mouse.
  - **Gap-rule tempo & accuracy focus.** New phrases start at **♩40**; returning cards warm in under their ceiling
    (the card's best clean tempo, today's best, or a passage's weakest-bar ceiling from `song/bars.ts`).
    A **Target accuracy** slider in Settings (`75%–98%`, default `90% balanced`, synced via `settings.targetAccuracy`)
    sets the clean threshold and tunes the order-versus-chaos edge:
    - Clean passes close ~20% of the gap to the ceiling, strictly capped at `min(6 bpm, bpm × 0.10)`.
      Above the ceiling, each clean pass adds +2 bpm.
    - Minor-error passes hold tempo rather than pushing into unstable territory. After any non-clean
      scored pass or an automatic step-down, consecutive clean passes are required before climbing
      again (2 in balanced mode, 3 in strict `≥94%` precision mode).
    - **Manual slow-downs stay respected.** Lowering tempo by hand pulls the visit ceiling down and
      holds at the chosen speed for 3 consecutive clean passes (4 in precision mode, 2 in stretch)
      before nudging gently (+2 bpm), never snapping back to an uncomfortable fast speed.
    - **Brief stumbles absorbed; sustained discomfort eases down.** Falling apart twice or playing
      rough missed-note passes in a row (3 balanced / 2 precision / 4 stretch) quietly eases tempo
      down ~8% with no mid-exercise "Move on?" prompt; mostly wrong twice drops back to own pace.
    Engine-decided tempo changes are announced ahead as `"next ♩N"` and land cleanly where the loop
    comes round (`usePlayback` `tempoOnLoop`); manual −/+ steps still apply immediately.
  - **Learning vs. grinding.** A brand-new phrase (*learning*) concludes for today once it lands
    two clean passes at ~70% of the song's tempo (or at song tempo when ≤ ♩72); holding the
    contextual `act` key (**Stay**) keeps working on it. Known melodies, scales and technique
    (*grinding*) are open-ended: once the day's target is reached the room shifts to its `cleared`
    stage without interrupting the music, and the player leaves whenever they choose via `Next`.
  - **Organic stretch bursts.** When cruising cleanly at or above the ceiling outside strict
    precision mode (`<94%`, 4 consecutive clean passes in balanced mode, 3 in stretch), the engine
    naturally weaves in a brief 2-pass stretch (+6–8%, capped at +8 bpm) with `push-start` /
    `push-return` atmosphere moments and zero interrupting questions. Mistakes during the stretch
    never penalize: nailing both passes keeps and banks the new speed, otherwise the tempo returns
    seamlessly to the clean groove.
  - **Bar-by-bar mastery & breakdown (`song/bars.ts`).** Every bar of every song tracks its recent
    note landing share, trusted timing share and fastest held tempo (`Store.bars`, synced). When
    one bar of a short unit keeps failing while the others hold, that bar is taken out alone with
    the band (`Spot.band`), climbed with the same gap rule, and rejoined at 95% of where the unit
    was. The next visit checks the full 2-bar unit first and only splits out a previously weak bar
    if it is still weak. Longer passages continue to offer a non-yanking **Drill alone** pill.
  - Right notes with unsteady timing are distinguished visually in amber/yellowing (`pulse unsteady`,
    amber pass bar) rather than misleading green; missed notes accent in ochre/rust decay.
    The Result overlay reports the concrete unit delta (tempo climb, new/matched best, newly
    unlocked exercises). The first note may come early, the last may land late, and a finished pass
    keeps its colours for a moment.
  Untied repeated notes need separate attacks; ties remain a single target. Scale, melody and
  comping passes must also establish steady timing before the tempo rises. A bounded constant
  early/late alignment is separate from unevenness or accumulating drift; distinct attacks for at
  least 60% of the middle notes must establish steadiness (an attack the onset detector misses,
  such as a slur or ringing repeat, is a detection gap rather than a timing error). Drift counts
  only beyond its own measurement noise (twice its standard error from scatter around the fitted
  line), so noisy short phrases are not failed by chance. Alignment does not earn a larger increase. Held
  voicings and improvisation keep their own acceptance rules.
- **The beat.** Hearing the passage and playing it in time both carry a pulse when no click is
  asked for: a soft kick and hat on every beat, subdividing at slow tempos down to the phrase's
  smallest note value (`phraseGrid` in `usePlayback`, down to soft 16ths under 16th-note phrases),
  so rests and subdivisions are heard as time. In a gap only a soft hat stays. When a phrase enters after
  an 8th-, 16th- or triplet rest (for example an 8th or 16th rest on beat 1), the lead-in beats of
  the count-in and loop wrap and the opening rest itself subdivide at that grid, and the beat rail
  notes the entry beat.
- **Coming round.** Looped phrases use an **adaptive** loop by default (configurable via the guitar
  menu's `Loop` row or Settings: `adaptive`, `turnaround`, `continuous`): short phrases (up to
  4 bars, such as 2-bar chunks and 4-bar joins) and scales/harmony drills cycle continuously in a
  circle with no break; longer sections (over 4 bars, melody/reading/ear) play a live-band
  turnaround bar while learning (Box 0–2, before a clean pass lands) with a gentle 2-beat pickup
  click and a top-edge return pill, then tighten seamlessly into a continuous loop once a clean pass
  lands (or from Box 3 up).
- **Gaps (opt-in).** By default, the full band, bass, kick/hat pulse and click stay on throughout
  every scale and technique drill. Players who want gap-click internal-time training can opt in via
  **Settings → Band dropouts on scales** (`settings.gapClick`), which drops out the band for two
  bars in four (four in eight in box 5) with a visible `"band dropout"` tag while notes are still
  judged. A tune always keeps its band.
- **Accept & exclude.** Any blocking exercise (e.g. an unplayable 16th/tuplet phrase in an imported
  score) can be explicitly accepted and excluded (**Accept as done** in the exercise header,
  Settings drawer, or Guitar menu's Tune & session page). This marks `CardState.excluded = true`
  with `due = NEVER`, immediately unlocking downstream phrases/sections and removing it from future
  sessions without fabricating measured accuracy or clean-tempo history; excluded pieces remain
  restorable from Settings. A collapsible **Symbols ?** guide sits beside score exercises for quick
  rhythm/rest reference.
- **Timing.** After each pass in time a strip shows every note against its beat and how scattered
  they were (ms), with raw reference alignment separate from scatter. A pass accommodates constant
  phase within the smallest of 200 ms, 30% of a beat and 45% of nearby attack spacing; realistic
  human scatter limits (~38 ms floor even on fast 16ths, folding any audited pipeline noise floor in
  quadrature) and drift limits still apply. Calibration's play-along supplies effective compensation,
  including the player's response to the reference; it does not isolate hardware latency. Calibration
  also includes a speaker-to-mic timing self-test (`listen/timingAudit.ts`) that measures pipeline
  jitter separately from constant acoustic delay; until timing is trusted (AudioWorklet active or a
  tight self-test ≤ 12 ms RMS), sessions steer tempo only on gross timing breakdown and keep fine
  scatter informational.
  A note is timed where its string was struck: when supported, an audio-thread `AudioWorkletNode`
  (`listen/attackWorklet.ts`) stamps every 128-sample pick transient on the input `AudioContext`
  clock bridged through a smoothed clock anchor (`audio/latency.ts`), falling back transparently to
  the analyser-block scanner (`listen/attacks.ts`) when worklets are unavailable. The same pitch
  struck again (triplets, repeated notes) is a new attack even when the level hardly moves. A
  calibration measured before this (or the 50 ms output guess it absorbed) no longer applies; until
  the play-along runs again the input lag is a 30 ms guess.
  Tuning/noise calibration belongs to the opened input and sample rate; measured lag also belongs
  to the selected output. Changing that setup makes lag a guess until measured again.
  Assessed BPM comes from the completed pass's actual scheduled tempo, not its final control value.
  Changing tempo invalidates the current pass immediately. A varying run-through is at most `ok`
  and cannot certify a new clean speed; adaptive lessons need a fresh, stable complete pass.
  A suspended
  input pauses the session until it resumes.
- **Silence.** 8 s without a note at the player's own pace: the next note sounds quietly and the
  cursor calls. Twice that and the passage is played again. 75 s: the session rests until a note
  wakes it. Only time spent playing is counted.
- **Devices.** A lost input pauses the session and resumes when one is back (`listen/useInput.ts`
  reopens it without a reload). Sound output is chosen in the drawer or the menu
  (`audio/output.ts`, Chrome/Edge) and falls back to the system's output while its device is away.
- **How it is going** is one number (`song/estimator.ts`) that warms the room and widens the line
  under the material: right notes for melodies; right notes, unbroken runs and sitting on the
  click for scales.
- **Ghost playhead.** In time a faint line glides through the score where the music being heard
  is, from one note toward the next (`playback.beatAt`, read from the device clock on each frame).
  It is absent in count-ins, breaths and gaps. A note that lands right flares and throws a few
  sparks; a missed one dims like an ember. Reduced motion shows neither.
- **Tempo by hand.** Wherever the tempo dial shows (an exercise, free play), quiet − and + steps
  beside its number move the tempo 4 bpm, as the guitar menu and the − / + keys do. At the
  player's own pace the dial then shows the tempo set, not the measured pulse.
- **Flowing score.** The whole tune, a run-through and sections longer than eight played bars are
  read as they are played (`tunes/flow.ts`, `components/ScoreFlow.tsx`): repeats, endings and
  jumps are unrolled into one forward line, so nothing sends the eyes back; the parts of the form
  are named in a strip above it (the file's rehearsal marks, or parts found from what comes back
  in the melody and the chords: A, B, A′…) with the current one lit. Notes are spaced by time and
  the line flows right to left under a still line where the music is, on the heard output clock;
  every note reaches the line as it sounds, and a note played right turns green at once (one
  missed, rust). While the band plays at a steady tempo the line's motion is handed to the
  compositor a few seconds at a time, re-synced to the heard clock, so it glides even while the
  page is busy; only the pieces of score near the view are on the page. At the player's own pace
  the line eases on to each note they find. Round to
  the top for another pass, the paper fades back rather than rewinding. It sits closer as the exercise moves up the
  box; the guitar menu's **Score** row (Tune & session page, in place of Return to playing), Z / X,
  a trackpad pinch or two fingers move it (`guitar-score-zoom`, this device only). Memory work and
  parts taken out keep the page.
- **Visible beat.** The pulse follows the beat being heard from the audio output clock, including
  count-in. That clock is the device's own (`heardTime`, read from the browser context behind
  Tone's wrapper, which reports none), shown a paint ahead so it lands as it sounds; scoring and
  calibration read the same device clock (`ctxToPerf`). Each heard beat also lights the whole room
  from its edges (warm on the bar's first
  beat, cool while counting in), so the beat is felt while the eyes stay on the music. It rests
  with paused/stopped audio and gap practice; no separate animation clock supplies time to the
  player.

## The practice room

The session and free play share a decorative water/leaf texture, the WebGL `AbyssalWater` surface,
and quiet current lines (`PracticeAtmosphere`). Input loudness gives them a small, smoothed
movement; sustained active playing, the existing flow measure, and one-way `RoomStage` /
`intensity` / `RoomMoment` signals (`src/pool/stage.ts`, toggleable via `guitar-room-stage-fx`)
steer perceptual OKLCH trajectories (deep shadows with white-hot green crests and beat-accent
cyan/gold ridges at peak intensity; relaxed oceanic teal with a warm highlight when cleared;
expanding liquid-medium waves on clean passes, new bests, cleared, and push transitions). Waiting,
listening to a demo, or leaving a menu open does not earn warmth. The decoration performs no extra
pitch analysis and has no effect on scoring or tempo. Reduced motion removes drift and beat ripples
while keeping the current beat marker and readable state.

Tuner and metronome open from the visible instrument controls or the guitar menu without leaving
the room. The current practice engine holds still; Return restores it. The tuner reuses the
shared input at concert A440 and shows chromatic cents, a centered tuning rail and standard
string targets. Tuning notes are music until the deliberate menu gesture is completed.

The metronome uses the existing playback engine: 2–7 quarter-note beats per bar, an accented
first beat, subdivisions, one-bar count-in and tap tempo. Changing meter stops it so the next
Start begins a fresh bar. Its engraved dial, weighted sweep, beat markers and room resonance
follow heard beats, including count-in; no presentation timer supplies musical time.
The **room** has four device-local modes, chosen from the instruments' guitar pad ("Room"), the
instruments footer or the session settings: **Still** (default, the photographic room),
**Water** (analytic GPU waves, capped at 1,000 pixels and 30 fps), **Living** and **Living on
power** (Living only while a charger is reported; otherwise Water). The living pool floats the
algae photograph on a fluid simulation, flowing gently from the moment it opens: notes make ripples on a sunflower spiral of the phrase,
the heard beat lights the metronome's glass dial on the same frame, sends a ring out from its rim
and sloshes with its sweep (the dial's dot is fastest into the ends of its arc, on the click), the
tuner shows the string's real beating as moving rings that freeze within ±3 cents, and over about
half a minute of steady, in-key pitched playing the algae marble, glow and grow rising blobs.
Over minutes the pond itself changes: it turns, place by place, into the next of the owner's pond
photographs, the old algae streaming away as the new shapes grow out of them, and on to the next;
playing hurries the turn a little, an open menu holds it. Every
heard beat also throws the spiral eddies one way and the next swings them back, more as the groove
builds, so the poison-green algae sway on the pulse against the dark water. With nothing chosen the
room is Living on power (Water on battery). It
uses the shared per-frame pitch cache and free-play onsets (no second detector or audio context),
reacts to onsets and heard beats only, and never predicts a beat from the player's notes.
Intensity is earned only by the player's pitched playing during their turn: enabling the mode,
the click, a demo, waiting or an open menu earn nothing, and menus calm the pool. Calm lenses keep
text at its resting contrast. Reduced motion draws one still frame; hidden pages draw nothing;
GPU denial, a second context loss or an overloaded lowest tier rest the room as Water. The pool
never influences scoring, tempo, scheduling, evidence, boxes or goals.

## Other kinds of exercise

- **Run-through.** The whole tune once with the band; nothing stops for a wrong note and the tempo
  holds. The result shows it bar by bar, the short bars come back in the next sessions, and the take
  is recorded so retained takes can be compared in Progress. Recording/saving/saved/failure states
  are distinct. Failed audio stays in memory with Retry and Save audio; keep the page open until
  rescued. A stopped microphone may produce a visible unsupported/failed outcome, not a saved take.
- **Rhythm on one note.** Select a phrase in Songs, then choose this exercise. Its existing note
  durations, rests, ties and order become a single comfortable pitch. The next card returns to the
  same phrase in context. This is pitched-attack timing, not muted-strum or expressive-rhythm grading.
- **Echo by ear (`follow/search.ts`, `song/echoStats.ts`, `EchoStage`).** Pitch-only searching
  with nothing revealed until the last note is found: one bead per note lights as found, and a
  wrong pitch shows directional/distance cues (higher/lower and roughly how far) without ever
  naming the note. Searching is counted rather than punished (wrong tries and ms per note),
  first-note accuracy and per-interval accuracy are tracked in `guitar-echo-v1`, and call
  difficulty adapts across 8 levels (starting at 4 notes, level 3; 2-note `ear:int` cards appear
  only when a specific weak interval emerges). Short ~3-note song fragments (`ear:tune:*`) stand as
  their own cards with no prerequisites. A goal's BPM names the call tempo; success never claims
  the response was performed at that BPM.
- **Memory.** Existing section memory cards start with the page, move to the first note of each
  bar, then hide the notes. Each automatic fade follows a complete steady pass at the visit's
  target and starts a fresh pass/count-in. Chord symbols remain; pitch-revealing labels, links,
  automatic melody support and wrong-note overlays do not. Restore the page with its button or
  use the D♯5 hold/release/hold menu gesture, then D. Hear again remains an explicit option. A previously successful
  card due on a later day starts hidden only for the same known arrangement. Same-day rehearsal
  stays repeated exposure; restoring help stays visible/faded provenance for the whole visit.
  This is a later section review, not an independent retention or alternate-start transfer claim.
- **Comping.** A section's or cadence's voicings struck on 2 and 4, then the Charleston, with the
  bass. Every hit must be struck again.
- **Improvising.** Any notes over a section; the chord's notes are lit, a chord tone on one and
  three lands. Nothing is written, so there is no support melody and no part is taken out.
- **Fretboard / Notes on a string (`follow/search.ts`, `song/neckStats.ts`, `StringStage`).**
  Notes-on-a-string prompts appear on the staff (with note name shown while new and fading with
  box) over the highlighted string, using the search follower with directional/distance hints and
  no "went back" jump detection. Each found fret lights on the string map and stays lit through the
  set; per-fret find times and wrong tries persist in `guitar-neck-v1`, weighting slow frets and
  melody-used pitches to return more often. Acceptance requires the exact sounding pitch, plus an
  octave up only on the low E and A strings (with 3 stable frames and previous-note overtone
  guard; `localStorage["guitar-debug-neck"] = "1"` logs low-string detections). Accepting +12 on
  E/A means an octave-higher pitch on an upper string also matches, so physical string verification
  is not claimed on E/A. Thirds and chord-tone prompts keep their existing drill rules.

## The curriculum

Exercises live in a five-box card box per tune (`song/leitner.ts`). On top of that:

- **Melody by parts & 3-stage song arc** (`tunes/learn.ts`, `song/deck.ts`). Melodies are sliced
  into 2-bar units (merging units under 5 notes with a neighbour up to 4 bars, and skipping
  near-empty sections under 6 notes), joined across seams, then played per section in time, from
  memory, and whole. Imported parts that are sparse, mostly rests, or silent for long stretches are
  flagged by `partDensity` in the Library ("This part has few notes. Choose another part?") and
  kept out of the session plan until the player clicks **Keep this part** (`TuneEntry.thinOk`).
  Stage 2 anchors each section's arpeggios, guide tones, voicings, comping and reading lines
  (drawing from the session's songs first, then `KNOWN` and the public-domain classical `MOTIFS`
  library in `song/reading.ts`). Stage 3 unlocks improvisation proposals (`improv` and
  `improv-motif`) from knowing the section's melody.
- **Technique & spider family** (`song/technique.ts`). Curriculum `foundationIds` is the switch:
  only selected foundations appear in sessions (a technique-only focus plays all when none are
  chosen). Spider permutations share one family (`familyBest` / `familyStartBpm` starting new
  variants at ~80% of the family's best tempo) and rotate by least-practised variant.
- **Decay-to-bloom visual accents** (`PracticeAtmosphere`, `AbyssalWater`, `src/pool/`). Strictly
  decorative: luminous emerald/teal bloom accompanies locked-in groove and tempo climbs, while
  yellowing amber signals timing drift and muted ochre/rust/umber decay tints the water and algae
  subtly on mistakes before blooming back on recovery.

- **Stages.** A scale opens in steps: its notes, then the same notes on other grids (quarters,
  triplets, 16ths) and in patterns (thirds, triads, 7th arpeggios). A step joins the box once the
  one it builds on has reached box 2 (`Card.needs`).
- **Kinship** (`song/kin.ts`). A clean pass also counts for related scale exercises: the same
  scale in another pattern (0.34), the same seven notes from another tonic (0.5), one note apart
  on the same tonic (0.5) or a fifth away (0.25). A whole box of credit moves a relative up
  unplayed; credit on an exercise not yet met gives it a head start.
- **Shared scales.** Scale exercises belong to the player, not the tune: their boxes are kept
  under `guitar-skills` and every tune that asks for the scale sees them.
- **The map** (`song/tree.ts`, shown between sessions). The circle of fifths: each major key a
  hub, its relative minor inside it, skills growing out of each hub in the order they open, tunes
  on the rim by key. It is derived from the boxes; nothing extra is stored.

## Free play

The Tutor tile opens free play directly without a tune. It runs the same engine and guitar menu
as free play inside a session; tune-specific exercise suggestions appear only with a tune's deck.
It opens with a listening invitation and input control. Notation appears after three notes;
timing and best-tempo measures appear once measured. Enabling a steady click from the menu shows
its pulse before any notes are played. The shared pulse follows the heard click. The guitar menu
remains visible as a button, reports whether the band is playing,
waiting or off, and offers Leave on its first page when there is no matching exercise.

`song/freeplay.ts` (pure) and `song/useFreePlay.ts`. Whatever is played is written down; the key
(Krumhansl profiles, line turns weighted), the pattern (run, thirds, triads, 7ths) and the grid
are read off it. The click joins once the notes come evenly, a little under the player. Steady
playing on a bounded phase-aligned grid earns +4 bpm; constant early/late alignment is neutral.
At least six distinct contiguous attacks, enough coverage, low scatter and stable alignment across
readings are required. Accumulating late drift costs tempo; earlier drift cannot earn a rise;
notes falling apart send it away until the playing is steady again. What was
practised is logged (`guitar-freeplay`) and shows on the map; if the box holds an exercise for
exactly that scale and pattern, the menu offers it.

## Storage

`guitar-song-deck:<tune>` (box, `bars` bar-by-bar mastery, history of attempts, sessions, settings,
title and key), `guitar-skills` (shared scale, foundation and custom boxes and credit),
`guitar-carry-v1` (missed-item carry-over queue), `guitar-echo-v1` (adaptive echo level, first-note
and per-interval tallies), `guitar-neck-v1` (per-fret find times and wrong tries), `guitar-freeplay`,
`guitar-output`, `guitar-input`, `guitar-calibration`. Keep these keys stable.

Save failures remain visible. Failed progress writes stay in memory for retry and are included
in a backup exported from Song. Do not close the page before saving or exporting that progress.
Song's JSON backup excludes audio; Devices → Save file exports a full `.fretpack`, including
pending recoverable audio. New JSON exports and full transfers keep input/output/calibration and
latency local to each device; older JSON hardware settings are ignored on restore. New tune identities are independent of titles and
arrangements; existing identities and their history stay unchanged.

The overview reports measured note accuracy, clean scale tempo relative to its goal, timing and
historical task milestones. New goal evidence needs microphone-checked clean attempts of the same
arrangement since goal creation; timed targets need real timing samples. Support, notation,
tempo mode, exposure and interruption travel with new attempts/takes where known. Older evidence
remains unknown, and detector confidence is currently unknown. A suggested next BPM is not an achievement; the fastest clean tempo is
kept on the card even after detailed history is trimmed. Whole-tune, section, memory and run-through
milestones are independent of how many technique variants the deck contains.

Practice, Free play, Tools, the Ear quiz and Devices reserve one writer window per browser origin.
An explicit handoff unmounts listening hooks and waits for pending saves before another window
starts. If those writes fail, ownership stays with their recovery window. JSON restore also needs
an idle writer lock. Browsers without Web Locks keep score browsing but cannot start these
protected operations. Installed/mobile behavior needs the physical checks in
[SUPPORTED_SETUPS.md](SUPPORTED_SETUPS.md).

## Not there yet

- Free play recognises a strummed loop and offers its voicings card, but does not log it yet.
- Which string a note was played on is heard only on sustained single notes; short or unclear ones are placed by hand position. Nothing is scored on it.
- Kinship covers scale exercises; arpeggio, guide-tone and voicing cards do not share progress.
- The map is read-only: it shows what is there, it does not yet choose what comes next.
