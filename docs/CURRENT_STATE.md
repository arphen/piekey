# Current state

This is the authoritative description of what exists, what is only partly built, and what is
broken. Update it when a feature's status changes; dated delivery notes go in
[CHANGELOG.md](CHANGELOG.md) and wishes in [BACKLOG.md](BACKLOG.md). See
[SOL_IMPLEMENTATION.md](SOL_IMPLEMENTATION.md) for delivered boundaries and remaining product work.

**Evidence labels used below**

- **Code-verified** — read from the implementation and covered by tests or direct inspection.
- **Runtime-unverified** — implemented, but not exercised in a real browser with a guitar/audio
  interface during verification. Browser-only checks are described separately.
- **Broken** — currently fails a command or is known not to work.

## Health snapshot

| Check | Result | Detail |
| --- | --- | --- |
| `make check` | **PASS** (2026-12-27) | Typecheck, repository map freshness, AST-based import cycles, ESLint hooks errors (`make lint-check`), and 78 suites / 820 tests, on macOS. |
| `npm run build:quiet` | **PASS** (2026-12-27) | TypeScript + Vite production build. The shell with Home is 0.9 MB of script, the phone's microphone page 0.3 MB, each room its own file (Vite still warns about files over 500 kB); the bundle drops `virtualGuitar.ts` and preserves `sync/journal` recorder registration. |
| Focused iteration checks | **PASS** | Typecheck plus storage, goal/planner, session trust, recording, platform, scheduler, archive and mounted score-browsing suites passed while integrating. Full gate below supersedes individual iteration counts. |
| Current browser preview | **PASS, bounded** | Prior review covered 320×844, 390×844 and 1440×1000. This continuation reviewed the guitar room/instruments at 1280×720 and 390×844: GPU water initialized, meter/count-in/pulse/subdivision/stop and tuner switching worked; manual tune choice moved Free play into the selected tune without showing the shell, and Ready opened embedded instruments. A fresh final load reported no console warnings/errors. Earlier intermediate HMR errors were resolved before this check. Viewport emulation is not a physical phone or instrument test. |
| Offline shell / physical sync | **Code-verified; runtime-unverified** | Worker generation includes local fonts/lazy assets. CI (`.github/workflows/pages.yml`) runs `make check` and the build on each push to `main`, then deploys Pages; every publish of 2026-12-25 passed it. Actual phone HTTPS, install/offline/update, cross-network/TURN and active-window handoff remain unverified. |
| Audio / mic / devices | **Runtime-unverified** | No physical guitar, routing, reconnect, audible balance, recording, tuner, microphone scoring or audio/visual alignment was tested. See [SUPPORTED_SETUPS.md](SUPPORTED_SETUPS.md), whose outcomes remain NOT RUN. |

Continuation review also exercised brief preparation/Copy, selected period, original study notes
and the checked goal counter on desktop and at 390px. No console warnings/errors were observed.
Memory transitions and recording controls were checked in mounted tests, without synthetic
practice/recordings being inserted into the live browser library.
Continuation browser checks also exercised empty tune archives, repeated-bar passage listening
and exact launch. GPU appearance/initialization was observed; battery drain, microphone tuning,
audible click quality and hardware audio/visual alignment were not measured.

## What the app is

A local-first guitar practice application with no accounts or app-data backend. Practice works
locally; optional foreground device exchange uses PeerJS signaling and STUN/TURN to establish
an encrypted WebRTC channel. Transfer files also work without a signaling connection.
React 18 + TypeScript + Vite; Tone.js for transport/synths/backing; VexFlow for notation. Preferences and progress live in `localStorage`;
large imported scores and recorded takes use IndexedDB.

The top bar has **Home, Curriculum, Library, Progress**, then **Practice** (the room every launch leads
to) and **Free play**, then **Tools**, which holds Sing, Looper, Record, Tuner and Metronome. The focused modes are
reached from Home. Every room but Home is loaded when it is first opened:

| Surface | Component | Role |
| --- | --- | --- |
| Home (`tutor`) | `OverviewView` → `useSongSummaries` | The passive tree: current music, goals, Next, focused modes, original first-use studies. |
| Curriculum | `CurriculumView` → `ExerciseRecorder` | Songs and foundations in the session set; recording and editing custom exercises. |
| Library (`tunes`) | `TuneView` → `LibraryGrid` / `Score` | Score-centered listening, phrases and exact passage selection; import and backup tools. |
| Practice (`play`) | `PracticeRoom` → `SongCoach` | The one practice room; kept mounted and parked behind other tabs. |
| Progress | `ProgressView` | Current goals, captured per-exercise history, bounded cross-tune observations and retained audio comparison. |
| Changes / Reading | `FocusView` → `SongCoach` | Same session narrowed to the tune's chord/harmony or reading cards. |
| Scales | `ScalesView` → `FocusView` / `ShapesView` | Tune scale cards and existing shape explorer. |
| Ear | `EarHub` → `FocusView` / `EarView` | Tune echoes and the original chord quiz. |
| Free play | `FreePlayView` | Existing adaptive engine without requiring a tune. |
| Instruments | `GuitarTools` / `GuitarToolsRoom` | Shared-input A440 tuner and heard-clock metronome, embedded in the guitar room or opened from shell Tools. |
| Looper | `LooperView` / `LooperRoom` | Multi-track guitar looper: takes to a click, drums or free, overdubs over several rounds, song parts in an order, a pedalboard per track, tighten and tune, mixdown to WAV; sessions are kept in IndexedDB by themselves. |
| Record (Studio) | `StudioView` / `StudioRoom` | Multi-track PCM recorder, local IndexedDB library, non-destructive trim/mix/tone, and fast-start M4A (AAC) + lossless WAV export. |
| Sing | `SingView` / `SingRoom` | SingStar-style vocal pitch mode on one screen: scrolling pitch bars painted where they were sung, syllable-by-syllable lyrics, a song map for looping lines and sections with a result per pass, key/tempo/part kept per song, 2i2 channel selection, and an optional recording that follows the band clock. |
| Phone mic (`#mic=`) | `RemoteMicControl` / `RemoteMicSender` | Wireless phone microphone via QR code + PeerJS/STUN WebRTC into the shared `useInput` pipeline, with Opus guitar SDP tuning, live route/RTT readout, and dedicated mobile sender screen (Code-verified; runtime-unverified). |

The header keeps real icon-labelled buttons and the existing played cursor. This hierarchy is an
implemented design proposal; improved task finding has not been demonstrated with students.
`MainApp` owns shell Devices/Tools visibility and unmounts the current feature while either is open,
then remounts saved projections on close. Embedded tuner/metronome retain the current guitar
room and its boundary, suspend its engine and return to it. Practice, Free play, the Ear quiz, Tools, Devices and JSON
restore acquire the same exclusive origin-scoped Web Lock before mounting writer hooks. Handoff
waits for async saves and pending recovery; unsupported browsers keep browsing but cannot start
protected operations. Hardware and installed-window behavior still require the
[declared setup checks](SUPPORTED_SETUPS.md).

The browser review fixed overlapping Tools/Devices phone targets and moved selected-phrase
actions into the sticky score transport, where selecting a bar exposes them immediately.
The shared instrument room now uses the practice textures, an engraved weighted metronome dial,
chromatic tuning rail and guitar-operated controls. Optional default-off GPU water is capped at
30 fps and 1,000 pixels on its long edge, pauses in hidden/inactive pages and stays still for
reduced motion. This is a bounded rendering budget, not a measured battery-life claim.
An initial unconfirmed busy lock now stays in Checking while a previous local owner finishes;
the review no longer showed a false claim that another window was practising. Real multi-window
handoff remains a separate hardware/lifecycle check. Progress recordings now have real Play/Pause,
Restart and seek buttons for the played cursor, sharing one routed player per comparison. Controls,
cleanup and late-start cancellation have mounted coverage; physical audio remains unverified.

## Recent delivery

Dated delivery notes moved to [CHANGELOG.md](CHANGELOG.md) on 2026-12-06 so this file stays a
snapshot. Each entry names the modules it touched and what was and was not verified. Add new
delivery notes there, newest first, and change this file only where a feature's status changes.

| Date | Area |
| --- | --- |
| 2026-12-27 | [Looper downbeat sync & Continuity iPhone mic support](CHANGELOG.md#looper-downbeat-sync--continuity-iphone-mic-support-2026-12-27) |
| 2026-12-26 | [Looper and audio pipeline audit fixes](CHANGELOG.md#looper-and-audio-pipeline-audit-fixes-2026-12-26) |
| 2026-12-25 | [Own review of the split](CHANGELOG.md#own-review-of-the-split-2026-12-25) |
| 2026-12-25 | [Large files split](CHANGELOG.md#large-files-split-2026-12-25) |
| 2026-12-25 | [Rooms on demand and a shorter top bar](CHANGELOG.md#rooms-on-demand-and-a-shorter-top-bar-2026-12-25) |
| 2026-12-25 | [Third review pass](CHANGELOG.md#third-review-pass-2026-12-25) |
| 2026-12-25 | [Voice effects, studio takes and levels](CHANGELOG.md#voice-effects-studio-takes-and-levels-2026-12-25) |
| 2026-12-24 | [Microphone on iPhone and iPad](CHANGELOG.md#microphone-on-iphone-and-ipad-2026-12-24) |
| 2026-12-24 | [Playback that is not distorted](CHANGELOG.md#playback-that-is-not-distorted-2026-12-24) |
| 2026-12-24 | [Review fixes: looper, strings, Sing](CHANGELOG.md#review-fixes-looper-strings-sing-2026-12-24) |
| 2026-12-24 | [Looper: loops that come round on the beat, effects that no longer hold up the drums](CHANGELOG.md#looper-loops-that-come-round-on-the-beat-effects-that-no-longer-hold-up-the-drums-2026-12-24) |
| 2026-12-24 | [Sing: fair scoring, loops with results, one-screen stage](CHANGELOG.md#sing-fair-scoring-loops-with-results-one-screen-stage-2026-12-24) |
| 2026-12-24 | [The string is heard, and shown](CHANGELOG.md#the-string-is-heard-and-shown-2026-12-24) |
| 2026-12-22 | [Sessions stay one session long, and learnt songs get played](CHANGELOG.md#sessions-stay-one-session-long-and-learnt-songs-get-played-2026-12-22) |
| 2026-12-22 | [Looper: a control panel instead of labels](CHANGELOG.md#looper-a-control-panel-instead-of-labels-2026-12-22) |
| 2026-12-22 | [Looper: rebuilt guitar effects, stereo loops](CHANGELOG.md#looper-rebuilt-guitar-effects-stereo-loops-2026-12-22) |
| 2026-12-22 | [Looper: takes you can trust, one-row tracks](CHANGELOG.md#looper-takes-you-can-trust-one-row-tracks-2026-12-22) |
| 2026-12-09 | [SingStar-style vocal pitch mode (`src/sing/`)](CHANGELOG.md#singstar-style-vocal-pitch-mode-2026-12-09) |
| 2026-12-08 | [Recording Studio with M4A/WAV export & multi-track foundation](CHANGELOG.md#recording-studio-with-m4awav-export--multi-track-foundation-2026-12-08) |
| 2026-12-06 | [Repository review fixes, cycle/hooks guards & SongCoach split](CHANGELOG.md#repository-review-fixes-cyclehooks-guards--songcoach-split-2026-12-06) |
| 2026-12-06 | [Studio CC0 sample playback & expressive feel](CHANGELOG.md#studio-cc0-sample-playback--expressive-feel-2026-12-06) |
| 2026-12-05 | [Off-guitar Ear interval trainer, felt piano & ghostly HUDs](CHANGELOG.md#off-guitar-ear-interval-trainer-felt-piano--ghostly-huds-2026-12-05) |
| 2026-12-05 | [Session content, pacing & curriculum overhaul](CHANGELOG.md#session-content-pacing--curriculum-overhaul-2026-12-05) |
| 2026-12-03 | [Human-aligned multi-track Guitar Looper](CHANGELOG.md#human-aligned-multi-track-guitar-looper-2026-12-03) |
| 2026-11-29 | [Songsterr & Spotify repertoire scaling](CHANGELOG.md#songsterr--spotify-repertoire-scaling-2026-11-29) |
| 2026-11-26 | [Exercise pacing, flow & song-arc overhaul](CHANGELOG.md#exercise-pacing-flow--song-arc-overhaul-2026-11-26--2026-11-28) |
| 2026-11-24 | [Home, Library and navigation redesign](CHANGELOG.md#home-library-and-navigation-redesign-2026-11-24) |
| 2026-11-18 | [SOL delivery: goals, evidence and recovery](CHANGELOG.md#sol-delivery-goals-evidence-and-recovery-2026-11-18) |
| 2026-11-18 | [Demo repertoire and first use](CHANGELOG.md#demo-repertoire-and-first-use-2026-11-18) |
| 2026-11-18 | [Agent-ready practice brief](CHANGELOG.md#agent-ready-practice-brief-2026-11-18) |
| 2026-11-18 | [Relative timing and alignment](CHANGELOG.md#relative-timing-and-alignment-2026-11-18) |
| 2026-11-17 | [Tutor layer](CHANGELOG.md#tutor-layer-2026-11-17) |

## Product direction

[SOL_OPINION.md](archive/SOL_OPINION.md) (archived) is the 2026-11-18 product review and proposed
roadmap. It separates the current engine from longer-term design, curriculum, assessment, reliability,
platform and agent-bridge proposals. [SOL_IMPLEMENTATION.md](SOL_IMPLEMENTATION.md) records
which engineering slices are implemented and which validation/content work remains.

## Tutor overview

- `overview/summary.ts` projects the canonical deck/store into `SongSummary` and three `UnitPreview`s
  per song. It uses the same box, due-date and unlock rules as `planSession`, so the overview cannot
  drift from the session.
- Optional `excerpt`, `tempo` and `barCount` fields project score data for presentation. The home
  renders the first two printed bars with the shared `Score`, alongside title, key, meter, tempo
  and bar count. An empty library previews Blue Hour with First Steps available as the gentler choice.
- `pickGlobalUnits` returns three deterministic exercises: the current song first, then an overdue
  review from another song, then a different-family exercise. It does not shuffle or mutate boxes.
- `overview/useSongSummaries.ts` reads `guitar-tunes-v2`, parses each sheet, builds and caches its
  deck in memory, then re-reads the per-tune store on mount. Unreadable imports become named repair issues while healthy scores remain available.
- Next is one flat exercise list; Explore uses mode icons and names (`overview/modes.ts`). Tune
  rows show factual metadata, an open action and existing progress. Progress owns recorded takes. They do not
  repeat the exercise list or use monogram cards. `UnitCard` and focused mode lists share the flat
  exercise-row presentation.
- The primary action opens today's planned session; unit clicks open that exact `SongCoach` card.
  An empty library offers the original First Steps study. Free play opens without a tune.
- Performance milestones use demonstrated clean tempo rather than the suggested next tempo;
  clean BPM records survive history trimming. Skill axes report accuracy/timing/clean tempo.

## One learning system

The legacy Practice curriculum (`src/tutor/*`, CoachPanel/SessionPanel, `guitar-tutor-v4`), the
Fretboard Lab and the standalone sight-reading tab were removed when the tutor shell took over. The
canonical system is Tunes/`SongCoach`; Changes, Scales and Reading are the same session run on a
narrowed deck (`FOCUS_FAMILIES` in `song/deck.ts`). Progress for all of them is one Leitner store per
tune (`guitar-song-deck:<tune>`) plus `guitar-skills`. See
[ARCHITECTURE.md](ARCHITECTURE.md#two-tune-models-and-why-they-exist).

## View inventory

### Changes

- Song-aware. `FocusView` (changes) shows the current tune, key, chord symbols and up to three
  chord/harmony exercise rows via `nextUnits`; it starts `SongCoach` with `focus="changes"`.
- The deck is `familiesOnly(buildDeck(...), ["chords", "harmony"])`; guest-tune mixing is off, and
  `needs` links to removed cards are dropped. Boxes, tempo and sessions go to the tune's normal
  Leitner store, so progress is shared with Song mode.
- Typecheck and `overview.test.ts` cover the deck narrowing; the focused landing screens render
  in the production browser preview. Real guitar sessions remain unverified.
- The old abstract ii–V–I drill (`src/changes/*`) was deleted.

**Gaps:** inherits SongCoach's gestures (listen again, tempo, card box), so the old gaps (metronome,
guitar controller, jarring ii–V–I switch) no longer apply to the screen the app shows. No
dedicated "play the progression" card exists yet; a tune with no chord symbols has no Changes cards.

### Reading

- `FocusView focus="reading"`: the tune's `reading` family cards (`song/reading.ts`: fresh notes
  from the tune's range, introduced as earlier ones land) in `SongCoach`. The old standalone
  generator tab (levels, wait-for-me/play-along, `useNoteCheck`) was removed.
- Same gestures, mic scoring and box as the rest of the session.

**Gaps:** no level control (the deck's window/`round` decide new notes); unverified at runtime.

### Tunes

- Import `.musicxml`, `.xml`, `.mxl` by button or drag-and-drop; library persisted in
  `guitar-tunes-v2`, current tune in `guitar-tune`. A legacy `guitar-tunes` key only triggers a
  "load your tunes once more" notice; there is no automatic migration.
- Import previews the melody part/voice, key, sounding range, chord availability and warnings.
  The parser honors forward/backup timing movements, repeats/endings/jumps and optional comping.
  `.mxl` is unzipped with archive checks. New arrangements get independent IDs; exact duplicates
  open the saved score, and replacement explicitly preserves the selected tune's history.
- The selected part uses its first staff. Instrument transposition is warned about rather than
  applied; the existing guitar octave interpretation remains. Check the sounding-range preview.
- Large XML is stored in IndexedDB with safe migration from existing inline entries. Song exports
  and restores tunes/settings/history in one backup file (audio recordings excluded). Save failures
  stay visible; pending progress can be retried or exported before closing the page.
- Song defaults to a large score with tune metadata, a compact listening transport, phrase rows
  and the next exercise from each family. Library/import/backup tools and sound settings are
  disclosed when requested.
- Browsing playback (`tunes/order.ts` + `tunes/usePlayback.ts`) expands repeats, endings,
  D.C./D.S., To Coda and Fine into a `Timeline`; supports count-in, phrase loops,
  melody/chords/click mix and tempo changes. Listening does not score the microphone.
- Clicking a printed bar or phrase selects its existing melody phrase. **Select passage** offers
  exact start/end choices with printed bar, occurrence and playing-order position. Selection is
  reversible and does not autoplay. Listen/Loop and full-screen Practice use those bounds;
  generated phrases also offer one-note rhythm isolation. Custom passage identities include the
  arrangement and do not join the daily introduction or expand goal requirements. Returning from
  practice restores the browse scroll position. The primary action starts the daily plan. No inline Learn,
  Play along or Wait for me mode competes with the full-screen session.
- Full-screen **Practice session** (`SongCoach`) with multi-tune exercise mixing, free play,
  settings, calibration, input/output device choice, and the done-screen summary.
- The old Learn flow (`LearnView`/`useCoach`) was removed on 2026-12-06. Stored `guitar-learn:*`
  data is still accepted by sync and backup for compatibility, but nothing reads it.

**Canonical modern path:** Tunes → Practice session → `SongCoach`. See
[PRACTICE_SESSION.md](PRACTICE_SESSION.md) for behavior and gestures.

### Scales

- `ScalesView`: the tune's `scales` cards via `FocusView`, plus the shape explorer below.

#### Shape explorer (`ShapesView`)

- Root-to-root shape plus seven 3NPS harmonic-minor shapes across the neck, in every key.
- Drills: notes, groups of three, thirds; i(maj7)–V7 vamp generated by `buildMinorVamp`; playback
  with `usePlayer`; degrees or note names; hide-notes memory mode; ←/→ switches shapes.
- Explains the augmented second and the raised 7th's resolution.

**Gaps:** no mic scoring, no guitar controller, no persisted per-shape practice history.

### Triads

- By-heart triad drill (`src/triads/*`, `TriadsView`): "ii of C major", four triads written on a
  treble staff with accidentals and names (German H/B by default, toggle).
- Six layers (`LAYERS`), 728 cards: major (13 keys × 7), major "which degree?" (the triad shown,
  four romans), minor (13 relative minors, i ii° III iv V VI vii°, V and vii° from the harmonic
  minor), minor "which degree?", major inversions (⁶ and ⁶₄), minor inversions. A layer's ring opens
  when its previous ring is known and the layer before knows that ring: a wave down the circle and
  into later layers. Existing major card IDs are unchanged.
- Distractors: the same root in the other quality and the key's degrees either side; inversions
  also offer the same triad turned another way.
- At the guitar, cards in box 4+ (named, root position) are asked without choices: strum it from
  memory; any other three pitch classes ringing together are wrong. Choices return on request or
  after 8 s. Away from the guitar nothing changes.
- Card box (`triads/box.ts`, `guitar-triads-v1`, synced and backed up, merged card by card): a quick
  right answer (≤ 3 s) on a due card climbs a box; slow stays; wrong returns to box 1 and comes back
  after three other cards. The drill never runs dry (due, then new from the earliest open layer, then
  weakest).
- Home is a circle of fifths (`TriadWheel`): major keys on the rim with key signatures, relative
  minors inside, each wedge lit by how much of the key is known and dim until opened. Choosing a
  key turns it to the top and unfolds its seven triads (roman, notes, box) in the middle; a triad
  starts a drill of that key from it, the centre drills the whole key (every layer, whatever has
  opened), relative/parallel swap below. The closed wheel's centre is the progressive drill with its
  due count; the drill's "Circle" button returns. All keys and triads are buttons (shell cursor).
- Answers: tap, keys 1–4, the shell cursor, or strumming the triad (exactly one choice's three pitch
  classes ringing after a fresh attack). The answer's chord sounds after each answer.
- Verified: unit tests for spelling (minor, inversions, E♯/B♯/C♭/double sharps), choices, boxes,
  order and the opening wave; component tests of the loop and play-only; headless renders of named,
  "which degree" and inversion cards (with `navigator.locks` stubbed: headless Chrome leaves the
  practice-window check pending). Unverified: strum answering with a real guitar, a physical phone.

### Ear

**Echo cards (call-and-response, new)** — the `ear` deck family (`song/ear.ts`, `deck.ts`):
- A phrase is played, then you play it back (any octave). Run from the Ear tab, from Song, or from
  the overview's queues: they are ordinary cards in the tune's box.
- Notes come only from each tune's own home scale (`song/ear.ts`), so only keys you play songs in
  come up; a mixed session echoes each tune in its own key. A quiet home triad sounds under it.
- Tiers, each unlocking the next (`needs`): 1 three notes by step, 2 four notes with skips (both with
  the page on screen as a help), 3 four notes and 4 five notes with wider steps (page hidden until
  played: `memory`), then the first two sections' own opening phrases by ear.
- Each visit a new phrase (seeded by tune, card, round and times seen). The note names appear once
  it is played (`secret`).
- Flow: listen (always, even in high boxes) → play it back at your own pace (mic-scored; starting
  over is free) → done. There is no in-time pass for an echo. Neck hints return on a wrong note.
- Verified in headless Chrome with a synthetic guitar: the Ear tab starts the session by played
  notes (see Shell navigation) and the ready screen shows the first tier. **Unverified:** a real
  guitar, and how the phrases feel (length, tempo 76, which notes).

**Chord quiz** (the original trainer, behind the "Chord quiz" button on the Ear tab):

- Two modes: **Hear the chords** (choose the progression's chords) and **Name that progression**
  (multiple choice / famous song match).
- Tracks: jazz/pop/etc. (`ear/theory.ts`), staged vocabulary, mastery per chord, confusion pairs,
  adaptive weak-chord weighting, voice leading, generated audio.
- Side panels: path/ladder, mastery, "your music" (song library and Spotify links), mix-ups to
  drill, settings (keys vs guitar sound, pace, progression length).
- Progress in `guitar-ear-v1`; it picks its own random keys and is not tied to your songs' keys.

**Guitar:** the shell cursor (D♯5 then E5–A5, see Shell navigation) reaches every button, including chord
answers (`F♯5` presses). Three keys act directly: `A♯5` play/stop, `B5` check (or next once
answered), `C6` bass line. The keys go quiet while the trainer is sounding, so its own speakers
cannot press them. Unverified with a real guitar.

**Gaps:** the quiz's answers are still picked, not played, and it is not tied to your songs' keys or
the card box; `ear/engine.ts` still uses unseeded randomness. Echo cards are **T23** in
[BACKLOG.md](BACKLOG.md) (v1 built; next steps listed there).

## The modern practice session

`SongCoach` is the full-screen, hands-on system. The authoritative behavior doc is
[PRACTICE_SESSION.md](PRACTICE_SESSION.md); this section is the implementation summary.

### Flow

```
Ready screen
  └─ held note or Start
       intro → (listen) → (your pace) → in time → result → next card …
                                                   └─ session done → SessionSummary
```

- `useSession` runs the queue; `phase` is `intro | listen | pace | time | result`.
- A card can be a scale run/pattern, arpeggio/guide-tone/chain over changes, voicing exercise,
  melody chunk, or fresh reading line.
- New cards are introduced; long cards may be shortened into a spot (`song/spot.ts`) after repeated
  trouble in the same bar or in two bars side by side (a slip in each), counting takes begun
  part-way for the bars they played. At the player's own pace the spot is taken out at once; in
  time it is offered as **Drill alone**.
- Ready previews the first three planned exercises, separates input connection from starting, and
  shows the held-note gesture beside the start button. Running screens name the phase and exercise
  number; the displayed note actions and guitar menu also have clickable buttons.
- The six-string menu has a quiet scrim and phone-safe rows, pressed on each string's first fret
  (never an open string). It waits for the summoning note to stop/change before accepting a fresh
  0.6 s row hold; free play uses a fixed overlay.
- `PracticeAtmosphere` shares a muted water/leaf background and current lines with free play.
  Existing RMS frames give it small smoothed movements; sustained playing and flow gradually
  reveal colour. It is decorative, performs no pitch analysis, and respects reduced motion.
  `BeatPulse` shares the output-clock beat display. Real-guitar responsiveness remains unverified.
- **Living pool** (room mode Living / Living on power; default Still). Verified in headless Chrome
  on an Apple M3 (ANGLE Metal) with the synthetic free-play player and `window.__pool`: at rest
  the algae photograph is visible and flows (two-phase flow map); notes make ripples on a phrase spiral; groove 0.3/0.6/0.9 marble,
  glow and raise blobs while calm lenses keep text readable; heard-beat stones under the glass
  metronome dial; tuner moiré. Measured against the same harness: input-frame p95 25.9–26.2 ms vs
  25.8–25.9 ms for Still, main-thread busy unchanged (18%), browser CPU while playing 48% (Still
  44–47%, Water 55%), idle 23% at the 20 fps cap (Still 14%), GPU 2.2 ms/frame rising to 2.8 ms at
  groove 0.9 on tier Q2. The dial's beat marks land 6–8 ms (p50) after the click's output-clock
  time in headless Chrome; real speaker latency is not measured. Not verified: real microphone input, real power switching, Safari/Firefox,
  phones, context-loss recovery on real hardware, and GPU numbers outside headless Chrome.

### Tunes by parts, steady tempo, smooth score (2026-11-23)

From play on a ballad: notes played right in the flowing score were gold on ivory, hard to see;
the band dropped out of well-known passages; a tune at 97 % right notes kept slowing down and
came back as "the whole tune" session after session instead of its parts.

- Flowing score: a note played right turns green at once (rust when missed); no colour transitions.
- Band gaps apply to scale drills only; a tune always keeps its band.
- A melody pass with right notes but uneven time holds the tempo (not counted as short); three
  such passes end the exercise as ok, kept in its box. Drills still slow for uneven time.
- The session's focus never picks the whole tune or the run-through (their timing spread is the
  largest because they are longest, which made an "unsteady" arc hold the whole tune for 10 days,
  with time-focus gaps on top).
- A score without rehearsal marks is learned by the parts the form finder names (A, B, A′…):
  chunks, section-in-time and memory cards per part before the whole tune. Card IDs of marked
  scores are unchanged; for unmarked scores the old "The tune in time / from memory" cards (whole
  tune copies) are replaced by part cards, and chunk IDs move only where a part starts off the
  two-bar grid.
- Performance, measured in real-time headless Chrome (M3, 107-bar unmarked solo, Living room,
  band playing): main thread 179 → 81 ms/s, renderer CPU 33 → 19 %, GPU 24 → 13 %, paints
  1,027 → 84 per 3 s, Layerize 140 → 9 ms per 3 s. Causes: the "how it is going" line animated
  width/box-shadow on every note (layout + paint every frame); note fill transitions repainted
  score pieces; an animated `::before` beat wash re-layerized every frame, even hidden under the
  pool; the river was moved from the main thread each frame. The river now glides on the
  compositor (Web Animations re-synced to the heard clock; measured: notes reach the line within
  1 px, speed flat p5–p95), and only score pieces near the view stay on the page.

Verified: `flow.test.ts` (an unmarked AABA plan has A and B section cards before the whole tune),
`tutor.test.ts` (focus skips whole tune/run-through), `session-trust.test.tsx` (tune holds tempo on
uneven right notes, drill still slows), CDP traces above. Not verified: on the user's laptop, by
eye with a guitar, the Water room's GPU numbers.

### Flowing score (2026-11-23)

Long melody cards (the whole tune, the run-through, sections over eight played bars) read as a
flowing score instead of a scrolled page: repeats, endings and D.C./D.S. are unrolled so the eyes
only move forward; a form strip names the parts (rehearsal marks, or parts found from returning
melody/harmony, e.g. A · B · A′ · B′ · C) and lights the current one; notes are spaced by time and
the line flows right to left under a still now-line on the heard audio clock; at the player's pace
it eases to each note found. Zoom is automatic by box (closer as an exercise is known) and moves by
the menu's Score row, Z/X, ⌘/ctrl-wheel or pinch. Gap bars keep it flowing with a dimmed line.
Memory work and parts taken out keep the page.

Verified: `flow.test.ts` (unrolling, target mapping, ties across a repeat, printed and found
sections), a `score.test.tsx` render check, the playback rest-hold assertion, and headless Chrome
screenshots at laptop, phone landscape and portrait sizes plus a real-time CDP capture of playback.
A 107-bar unmarked solo costs about 35 ms/s of main thread while flowing (Still room). Not
verified: on a physical phone, by eye with a guitar in hand, or readability of very dense passages
(beat width is capped, so 32nd runs sit close; tuplet brackets can touch chord symbols).

Also fixed: during every rest of an in-time pass the session's active note fell back to the first
note, so a long page scrolled to the top and back. `usePlayback` now keeps the last struck note
current through rests (the breath between passes still reports none).

### Shell navigation (outside sessions)

`App` owns one shared mic input; `GuitarNav` (`src/nav/useGuitarNav.ts`, `components/GuitarNav.tsx`)
makes every screen outside a session playable. Every action is two clear notes in a row
(`src/nav/leadKeys.ts`): the lead `D♯5` (high e, fret 11) and then the action's exact note from the
12th fret up, each heard ≥150 ms, the second within 1.5 s. A single note, however long, presses
nothing; any other pitch between them cancels. After an action the lead stays armed for 1.5 s, so
fresh strikes of action notes walk the cursor on. Shown as a compact strip at the foot of the
page: the lead lights while armed. Labels
remain in tooltips and accessible names. It is DOM-driven: the cursor
moves over every visible `button`, `select`, link and `role="button"` in reading order, so new
screens are navigable without wiring. It goes quiet while a session (`.ss`) is open.

| Note | Fret | Action |
| --- | --- | --- |
| `D♯5`, then… | high e, 11 | Lead: arms the keys below |
| `E5` / `F5` | high e, 12 / 13 | Cursor back / on |
| `F♯5` | high e, 14 | Press (a `select` turns to its next option) |
| `G5` | high e, 15 | Home (Tutor overview) |
| `G♯5` / `A5` | high e, 16 / 17 | Previous / next mode tab |

The keys are muted while something listens to the guitar or makes sound: open sessions, the Ear
trainer while it plays, Song's listening transport while playing, and the Devices dialog.
The tune's own notes can reach E5 and above.

Verified: cursor stepping/press logic (`nav.test.ts`), and in headless Chrome with a synthetic
guitar (a scripted `getUserMedia` stream through the real input and pitch pipeline): cursor
moves, mode tabs, home, press, starting a Changes session by played notes, and the Scales,
Reading, Ear and Song screens render. **Unverified:** a real guitar and mic. A programmatic click is not a user gesture, so a
session started this way may not go full screen until the page has been clicked once.

### Session gestures

| Gesture | Where | Action |
| --- | --- | --- |
| Hold a fretted note ~0.7 s | Ready | Begin (any note except the reserved action notes and open-string pitches) |
| `E5` (or assigned hear key) | Exercise | Hear it again |
| `F2` (or assigned pace key) | Exercise | Your pace |
| `G2` (or assigned time key) | Exercise | In time |
| `G♯2` (or assigned next key) | Exercise | Next exercise |
| D♯5 (high e, fret 11) hold 1.3 s → quiet release → fresh hold 0.6 s | Exercise / free play / instruments | Six-string menu (tempo, click, tuner, output and session controls) |
| `C3` | Done screen | Carry on |
| `A♯` | Done screen | Free play · metronome |
| `C♯3` | Done screen | Settings |
| `F3` | Done screen | Choose tune, then review and confirm inside the room |
| `F♯3` | Done screen | Toggle shuffle |

Action notes are shown beside their labels. Commands reserve all octave equivalents accepted by
the scorer, plus band pitches. Whole-tune cards (`run` and `step.kind === "tune"`) and improvisation
disable direct held/double-tap shortcuts; the deliberate menu gesture remains. Free play has a
separate confirmation before Leave. The done-screen mapping is `SessionSummary.tsx` (`KEYS`).

Choose tune works from ready, summary, the live menu and Free play without changing the outer
practice boundary or calling fullscreen exit. Optional opening matching must be armed, needs
six fresh attacks/three pitch classes, and preserves ambiguous matches. Review and separate
confirmation precede any change; pending practice saves drain first. Menus, instruments and the
picker suspend scoring/playback/automatic wake and reconnect. Physical guitar and native
fullscreen behavior remain unverified.

### Tempo, scoring and reactions

- **Your pace:** cursor waits per note; going back is followed; a take starts on a fresh attack. A
  clean take forgives the first and last note and one stray in twelve (`song/judge.ts`).
- **In time:** click starts at 88 % of the player's measured tempo; clean passes raise it (4 bpm,
  8 bpm when far below target). Untied repeated notes need separate attacks; tempo increases
  require a steady pulse, including comping. Two short passes lower it; two mostly-wrong
  passes send the band away until a clean at-your-own-pace take.
- **Pass thresholds** are per card: scales 0.85, arpeggios/chains 0.75–0.8, melody/voicings 0.7,
  reading 0.8 (roughly; see `Card.pass` in `song/deck.ts`).
- **Silence:** 8 s → next note sounded quietly; 12 s → passage replayed; 75 s → session rests until
  a note wakes it. The active clock stops after 12 s without a note, so AFK time is not counted.
- **Lost input:** session pauses; `useInput` reopens when a device returns, without reload.
- **"How it is going":** `song/estimator.ts` drives the CSS `--flow` warmth, the run counter and
  pass bars. Scales weight unbroken runs and steadiness; melodies weight right notes.
- **Wrong notes:** `ScoreShadows` writes the played note's name beside a hollow notehead at its
  staff height, and the written note's name below; `Fretboard` ghosts show the likely string/fret.
- **Playback position:** a bar highlight (`playingBar`) plus a cursor column (`cursor`) that pulses
  on a silence nudge; the score auto-scrolls.

### Curriculum and progress

- Deck cards carry `family` (`scales`, `harmony`, `melody`, `chords`, `reading`), `kind`, `rhythm`,
  `needs` (stage gate) and optional `secret`/`spot`/`fresh`.
- Scale stages: run → quarters → thirds → triplets → triads → sixteenths → sevenths. A stage opens
  once its prerequisite reaches box 2 (`unlocked`).
- Five-box Leitner: clean +1 box, ok stays, fail → box 1. Intervals 0/0/1/3/7/21 days. A session
  plans due cards, a few new ones, and a scale warm-up (`planSession`).
- Kinship (`song/kin.ts`): a clean scale pass credits relatives (same scale other pattern 0.34;
  same notes other tonic 0.5; one note apart 0.5; a fifth away 0.25). A whole box of credit moves a
  relative up unplayed.
- Scale cards are shared across tunes (`guitar-skills`); other families are per-tune. A scale card
  in a chosen shape has an `@shape` suffix and its own state.
- The map (`song/tree.ts` + `SkillTree.tsx`) is derived from the boxes and free-play log: circle of
  fifths hubs, relative minors inside, skills growing outward, tunes on the rim. Read-only.

### Done screen

`SessionSummary.tsx` shows:

- Session tiles: minutes, exercises, notes landed %, boxes gained; all-time sessions/minutes.
- Exercise movement: grouped by tune then family, each row from old box to new box, with tempo
  sparkline and verdict; carried relatives listed separately.
- A 14-session "clean exercises per session" trend line.
- The skill tree, lit for cards touched this session.
- Guitar actions (carry on, free play, settings, choose tune, shuffle) and an interlude played under
  the screen.

This is a v1 of the `todo` done-screen vision: movement, axes (tune × family), stats and guitar
actions exist. Captured tune-specific per-exercise history is now available in Progress; a
configurable axis model and shared-scale archive browser remain absent.

## Free play

`FreePlay` + `FreeFretboard` + `useFreePlay` + `song/freeplay.ts` + `song/freeSession.ts` + `song/liveFretboard.ts` + `song/reward.ts` + `song/freeAnalysis.ts`:

- Opens with a weightless listening invitation and direct quick toggles (Click Follows/Steady/Off, Band auto/off, Kokoro Whispers on/off); lifts into the full Drift stage on the first note or click toggle. Shares `PracticeAtmosphere`, the Living Pool (`bloom` on micro-rewards), and the heard-beat `BeatPulse` with the coached session.
- **Live Mind-Hand-Ear Fretboard (`FreeFretboard` + `liveFretboard.ts`)**: visualizes what you are playing on the right strings in real time via hand-position hysteresis + Viterbi/continuity fingering, a glowing wind-ribbon trail across strings, scale constellation (roots, guide tones, chord tones), beat-breathing hand window, CAGED/Open shape pills, clickable fret pinning, and Notes/Both/Degrees labels.
- **Toggleable metronome**: direct on-screen power pill, Follows/Steady/Off mode switch, `−4`/`+4` BPM nudge, Tap Tempo, keyboard shortcuts (`M`, `[`/`]`, `T`, `W`), and the engraved `BeatPulse` dial, alongside the guitar menu (`D♯5`).
- **Multi-exercise recognition & automatic chapter recording (`freeSession.ts`)**: recognizes scales (`run`, `thirds`, `triads`, `sevenths`) with CAGED shapes and rhythm tiers (`triplets`, `sixteenths`), foundations (`tech:spider:*`, `tech:skip:*`, `tech:shift:connect`, `tech:enclose:core`), chord loops, and saved custom exercises; seals each distinct chapter automatically into synced `guitar-freeplay-log-v1` (and mirrors scales to `guitar-freeplay`).
- **Tree, Practice Mode & Progress bridge (`freeAnalysis.ts`)**: Free Play episodes feed graduated fill and tempo directly onto Home tree scale branches and foundation nodes, count toward Progress's 12-week heatmap/streaks, surface a **Free Play · Drift Analysis** card (neck-zone coverage, pocket metrics, 1-click drills), and inform `planBlocks`/`planCurriculum` (skipping redundant warm-ups already played cleanly today and pulling Free Play trouble spots / next rungs into Focus).
- **Variable-ratio micro-rewards & Kokoro whispers (`audio/whisper.ts`, `song/reward.ts`)**: intermittent phrase-landing whispers synthesized with Kokoro-82M (`af_nicole`, bundled in `public/audio/whispers.mp3`) softly name landing notes (with a floating whisper halo over the exact fret) and replace the browser robot speech voice for single-note cues in `cues.ts`, paired with key-aware acoustic overtone shimmers on pocket streaks and personal bests.

## Storage keys

| Key | Writer | Contents |
| --- | --- | --- |
| `guitar-key` | `shell/MainApp.tsx` | Tonic string for the Scales shape explorer, default `A`. |
| `guitar-tutor-v4`, `guitar-roman` | (none) | Written by the removed Practice tab; no longer read or written. |
| `guitar-song-deck:<tune>` | `song/leitner.ts` | Per-tune card box: cards, sessions, settings, history, credit, meta. |
| `guitar-goals-v1` | `song/goals.ts` | Immutable arrangement-bound goals and active selection; portable journaled state. |
| `guitar-skills` | `song/leitner.ts` | Shared scale card states and credit. |
| `guitar-scale-shapes` | `song/shapeBook.ts` | Shape chosen per scale exercise and the player's kept versions; portable journaled state. |
| `guitar-freeplay` | `song/freeplay.ts` | Free-play log (`FreeEntry[]`), capped. |
| `guitar-freeplay-log-v1` | `song/freeSession.ts` | Synced Free Play exercise chapters (`FreeSessionBook`: scales, foundations, chord loops, custom exercises, neck-zone counts, tempo & pocket stats). |
| `guitar-freeplay-prefs` | `song/useFreePlay.ts` | Band on/off, Kokoro whispers on/off, click mode. |
| `guitar-room-render` | `pool/mode.ts` | Room mode `still`/`water`/`living`/`living-power`, default living-power (water on battery); device-local, excluded from sync/backup. |
| `guitar-water-flow` | `components/abyssal/preference.ts` | `on`/`off`: flowing water or the earlier water behind the shell, default on; device-local, excluded from sync/backup. |
| `guitar-pool-tier` | `pool/host.ts` | Living pool's last quality tier (0–3); device-local, excluded from sync/backup. |
| `guitar-score-zoom` | `song/scoreZoom.ts` | The score's size/closeness across flowing, melody, and line cards (via `− / +` buttons, `Z`/`X`, trackpad pinch on flow, or Settings → Score size), as an offset from the box's automatic level; device-local, excluded from sync/backup. |
| `guitar-rendered-room` | (none) | Earlier on/off rendered-water switch; read only to carry "on" over as Water. |
| `guitar-output` | `audio/output.ts` | Chosen output device id. |
| `guitar-input` | `listen/useInput.ts` | Chosen input device id. |
| `guitar-calibration` | `listen/calibration.ts` | Per-string detector profile bound to input device/sample rate. |
| `guitar-ear-v1` | `ear/useEarTrainer.ts` | Ear-training progress/settings. |
| `guitar-triads-v1` | `triads/box.ts` | Triad drill card box and note-name choice; synced, validated by `triads/model.ts`. |
| `guitar-changes`, `guitar-changes-times` | (none) | Written by the removed ii–V–I drill; no longer read or written. |
| `guitar-tunes-v2` | `tunes/library.ts` | Imported tune index: stable id/name, part/voice and small XML or large-XML reference. |
| `guitar-tune` | `TuneView.tsx` | Currently selected tune id. |
| `guitar-learn:<tune>` | (none) | Written by the removed Learn flow; still accepted by sync for compatibility, no longer read. |
| `guitar-latency` | `audio/latency.ts` | Measured input lag bound to input device/sample rate and output route. |
| `guitar-arc` | `song/planner.ts` | The planner's current focus (mistake class, start day, strength). |
| `guitar-recordings` (IndexedDB) | `audio/recorder.ts` | Run-through takes per tune. |
| `guitar-studio-v1` (IndexedDB) | `studio/storage.ts` | Saved Recording Studio projects (metadata, trim/mix settings, waveform peaks) and per-track 16-bit PCM audio. |
| `guitar-tune-files` (IndexedDB) | `tunes/database.ts` | Large imported XML, referenced by the library index. |
| `guitar-sync-v1` (IndexedDB) | `sync/journal.ts` | Immutable transaction log, causal device identity/vector and committed outbox batch tokens. |
| `fretboard-sync-outbox-v1` | `sync/journal.ts` | Pending journal mutations written before materialized state; retried after reload with batch deduplication. |
| `fretboard-focus-devices-v1` | `sync/devices.ts` | Local device name, phone app URL, paired peer IDs/secrets and last successful exchange. Never exported as practice data. |

Access is guarded. Existing library entries and progress IDs remain stable; large inline scores
migrate only after the new score storage and index have both saved successfully.

## Manual device exchange and offline shell

- `sync/model.ts`, `journal.ts`, `merge.ts` and `state.ts` record portable state as immutable
  `device:seq` transactions, with causal vectors and deterministic replay. New attempt/session
  rows have stable identities. Repeating a union does not count the same event twice; devices
  can practise separately and merge later.
- Library XML, selected tune/key, tune/shared-scale progress, free play, ear progress/settings and
  retained legacy Learn state are portable. Recordings carry their existing IDs, metadata, MIME
  types and SHA-256 hashes. Input/output routes, detector calibration, measured latency and pairing
  secrets stay local to the device.
- Concurrent score edits preserve alternate library copies. Different pre-journal history
  snapshots are retained and reported as legacy conflicts, because overlapping old aggregates
  cannot prove which practice was shared. Reset/deletion handling uses causal context. Successful
  backup restores create an explicit restored generation; subsequent practice survives, while
  conflicting older/offline events remain retained in the journal and reported.
- `exchange.ts` compares inventories, sends missing transactions and recordings in both
  directions. Each recording gets a durable-save ACK before the sender proceeds to the next;
  the final saved ACK follows journal/projection.
  Portable `.fretpack` files use a `FRETPK01` prefix, big-endian JSON-header length, checksummed
  snapshot/recording manifest and concatenated audio. All binary hashes are checked before
  applying practice state. Limits are 128 MiB per recording/header and 2 GiB per archive.
- `transport.ts` pairs with one QR/link containing a short-lived fragment secret, then remembers
  the peer after a successful full exchange. PeerJS provides rendezvous; Cloudflare STUN is the
  default. The channel handshake and payloads are AES-GCM encrypted with fresh directional keys
  and replay counters. Logical payloads use 16 KiB chunks with backpressure and a 128 MiB default
  cap. TURN/custom signaling are build-time options described in README.
- Exchange is manual and foreground-only: keep Devices open on both idle screens. Pending
  library saves or backup restores finish before Devices opens, even after switching screens.
  The current feature's listening/scoring hooks are unmounted during transfer and remount saved state on
  close; full-screen practice blocks opening the dialog. There is no continuous/background
  replication. Use one active app window per device for an exchange;
  simultaneous cross-tab editing has not been verified.
- The repository includes a GitHub Pages workflow (`.github/workflows/pages.yml`) that gates on
  `make check`, builds with the Pages base path and deploys `dist/`; the workflow itself has not
  been run or verified here. A phone cannot use a laptop's localhost address. Host the production
  build at a reachable trusted HTTPS origin before phone microphone, install/Add to Home Screen
  and QR flows can be verified. The local dialog can remember that URL; entering it does not
  publish the app. `.fretpack` transfers remain usable between local browsers.
- `pwa.ts`, the web manifest/icons and the build-generated service worker provide a production
  offline shell after a successful cache installation. The worker is disabled in development;
  updates wait for old windows to close and do not reload a session. Sync rendezvous still needs
  connectivity. Physical-device/PWA behavior remains runtime-unverified.

## Audio and input

- **Virtual guitar (dev server only).** `make run`, then open the app with `?virtual-guitar`:
  `listen/virtualGuitar.ts` replaces the shared input with synthesized plucked-string frames that
  the real detector hears (`virtual-guitar.test.ts` checks low E to E5 and attack stamping). Drive
  it with `__virtualGuitar.play(64)`, `.play([52, 56, 59], 1200)`, `.sequence([[64, 400], [null, 200]])`,
  `.hold()`/`.release()`. Verified in unit tests (`virtual-guitar.test.ts`) and an overnight headless-Chromium dev check; not evidence about a real guitar, microphone or room.

- **One shared context.** `audio/context.ts` creates a Tone context lazily (`ensureAudio`), adds a
  compressor + limiter, and starts output-device watching. `play()`/session entry must be called
  from a user gesture.
- **Sound sources.** `audio/samples.ts` pre-renders one-shot buffers (keys, bass, ride, hat, kick,
  click); `audio/pluck.ts` renders a plucked guitar; `audio/backing.ts` generates the older
  Practice-band events; `audio/cues.ts` provides pad/bass/hint/chime/interlude cues; `song/cues.ts`
  wraps them with speech.
- **Playback.** `tunes/usePlayback.ts` schedules a lookahead loop on the audio clock, scores notes
  against the timeline, and supports chord scoring and guide/shadow melody. `audio/usePlayer.ts`
  is the older bar/loop transport used by Practice, Reading and Scale shapes.
- **Visible beat.** Session playback and free play expose a shared `BeatSignal` from the output
  clock. The visual pulse follows heard beats, including count-in, rather than a separate CSS
  metronome; playback gaps and stopped/suspended audio clear the signal. Physical audio/visual
  alignment remains unverified on hardware.
- **Input.** `listen/useInput.ts` owns `getUserMedia`, prefers audio interfaces, reads both channels
  and chooses the louder, remembers the device, and reopens after device loss. `listen/spectrum.ts`
  does FFT/note/chord detection; `pitchDetection.ts` provides pitch/onset primitives.
- **Output.** `audio/output.ts` uses `AudioContext.setSinkId` where supported (Chrome/Edge), persists
  the device, falls back to system output when it disappears, and restores it on return. Only
  `SongCoach` exposes the picker (settings drawer and six-string menu), but routing is app-wide.
- **Calibration & string detection.** `listen/calibration.ts` fits per-string detector profiles and acoustic string-timbre baselines (`listen/stringDetect.ts`: inharmonicity $\beta$ + harmonic brightness); `Calibrate.tsx` is reachable from the session, stores `guitar-calibration`, and includes a live string-detection tester. Confident acoustic string estimates fuse with hand continuity in Free Play (`liveFretboard.ts`) and wrong-note `ghostSpot` placement (`SongCoach`).

## Content and fixtures

- Project-owned code, documentation, visual assets and original music use `AGPL-3.0-only`.
  [ASSETS.md](../ASSETS.md) records content provenance; [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)
  preserves separate dependency/font licenses.
- First Steps (`src/tunes/starter.ts`) is an original eight-bar C major study, added only when
  requested and included under the project license. The older Autumn Leaves model
  (`src/core/tunes/autumnLeaves.ts`) contains harmony data for domain fixtures, not a melody score
  or separate Practice tab.
- No third-party full-score transcriptions are bundled with the release source. Personal
  MusicXML files under `tunes/` are ignored. Imported library scores persist in browser-local `localStorage`
  and IndexedDB across restarts, and travel only through an explicit device exchange or export.
  They are separate from the repository and app build; importing does not change their license.
- Water and leaf textures are derived from the project owner's original photographs. The
  fretboard icon and First Steps study are project assets; see `ASSETS.md` for their scope.
- Reading cards include classical/traditional melodies encoded as scale degrees. The original
  project encoding is AGPL-licensed; underlying public-domain music remains public domain.
- Additional shared fixtures must be original or explicitly redistributable, with provenance.
  Tests must not depend on ignored personal score files.
- `scripts/generate-repo-map.mjs` generates the map. Score acquisition/conversion tools live in
  separate local projects, outside the release source.

## Test coverage

Focused suites in `src/__tests__/` cover:

- Music theory, keys/scales/spelling, patterns, landings, backing (`core`, `roman`, `demos`).
- Harmonic-minor shapes and drills (`shapes`).
- Reading generator invariants, accidentals, pattern conversion (`reading`; used as a `Score` fixture).
- MusicXML parsing, harmony, deck generation, card box, notation (`song`).
- Session kinship, stages, clean takes, note keys, free play, tree (`session`).
- Melody shadow support (`support`).
- Calibration and detector fitting (`calibration`).
- Tone-key assignment (`tones`).
- Practice spots, reading variation, multi-tune sessions (`practice`).
- Ear theory, voice leading, mastery, famous-song matching (`ear`).
- Scoring attacks, octave matching and timing gates (`audio-scoring`); suspended/stale input
  lifecycle (`input-lifecycle`) and device-bound calibration (`calibration`).
- Import cursor/voice/archive handling (`musicxml`); migration, pending saves, backup validation
  and rollback (`storage`).
- Overview and shell navigation (`overview`, `nav`), mounted tab/card/free-play routing (`smoke`),
  selected-card/calibration entry (`coach-entry`), and planner/profile records (`tutor`).
- Score rendering (`score.test.tsx`).
- Encrypted pairing/chunking/replay/cancellation (`sync-transport`) and missing-only exchange,
  archive corruption and pre-ACK validation (`sync-exchange`), using controlled transport/storage
  doubles rather than a real signaling service or IndexedDB device.

The list names the main areas; there are 78 suites in total. `make test-related FILE=...`
finds the suites that exercise a module.

**Not covered on hardware:** real Web Audio output, microphone input, device reconnect, fullscreen,
browser storage limits on large tune libraries, and end-to-end scored sessions. Input/storage
failure paths use controlled test doubles. CI runs `make check` on every push to `main`; there is
no Playwright or other browser automation.

## Known risks and blockers

1. **Docs can drift.** `make map-check` fails on a stale symbol index or a `src/` folder missing
   from the map's navigation, but the status docs are kept by hand.
2. **The chord quiz is still its own engine** (`ear/*`, `guitar-ear-v1`); it does not share boxes
   or stats with the tune session. Echo cards already use the shared deck.
3. **Progress remains bounded.** Tune-specific exercise history can recover captured journal
   attempts beyond the recent view, within the archive query caps. Shared scale archive browsing,
   planner archive integration and a validated overall ability model remain absent. Cross-tune
   observations and agent briefs still use retained recent stores.
4. **Free play chord recognition is untested on a real acoustic**: strum detection and naming are
   unit-tested on pitch-class sets only.
5. **Acoustic string detection is confidence-gated.** `listen/stringDetect.ts` estimates the plucked string from harmonic inharmonicity ($\beta$) and spectral tilt calibrated per guitar. A clearly heard string decides the spot in Free Play and Coach ghosts (uncalibrated, D to high e must be clearer); otherwise hand position does. Measured on recordings of one solid-body guitar, not yet on a live guitar; G against D is unsure without calibration, G against B on wound-G guitars, and notes under about 100 ms fall back to hand position.
6. **Browser storage is still finite.** Large XML, recordings and the transaction journal use
   IndexedDB; private-mode restrictions and quota limits can prevent saving. Export `.fretpack`
   files to include recordings. The journal has a durable pending outbox when localStorage is
   writable; a quota failure can still require keeping the page open until saving finishes.
7. **Unverified runtime behavior.** Audio routing, mic detection, device unplug/replug, fullscreen
   and browser autoplay policies are implemented from code but not verified here. Physical output
   changes behind the browser's system-default route cannot be identified for recalibration.
8. **No verified physical sync yet.** The app is published at https://arphen.github.io/piekey/ from `main`;
   public signaling availability, restrictive NAT/TURN, large real recording libraries, installed
   mobile app storage and active-window handoff need physical end-to-end checks.

## Cleanup candidates (not done)

These modules remain in the source. Review their consumers before removing them.

- `src/reading/*` — only `Score`'s test uses it now (the Reading mode runs on `song/reading.ts` cards).
- `src/core/demos.ts` — only tests use it since the unused lead-sheet hover demos were removed.
- Legacy-only code in `src/core/`: `PathStep` (contract), `landings.ts` (`landingMoves`,
  `LandingMove`, `stepShort`: voice-leading landings for the removed Practice) and the exported
  `buildAutumnLeaves`. Kept as possibly useful logic; only tests and each other use them.
- Dead CSS was pruned (`practice.css`, `styles.css`); what remains unreferenced is dynamic
  (`scale-*`, `role-*`, `kind-*`, `is-*`) or VexFlow's own classes.
- `docs/REPO_MAP.md` must be regenerated after file moves; do not hand-edit it.

## How to verify this snapshot

```bash
npm run typecheck        # strict TypeScript check
make test                # focused unit/component suites
make map-check           # generated repo-map freshness
make lint                # React hooks lint (errors + warnings)
make check               # typecheck + map freshness + import cycles + hooks lint errors + tests
```

For runtime verification, start `make run`, open the Vite URL, and exercise each tab with a guitar
and an audio interface. Record what was actually tested; do not infer it from code.
