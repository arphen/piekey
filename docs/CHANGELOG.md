# Changelog

Dated delivery notes, newest first. Each entry records the modules touched and what was and was
not verified at the time. Feature status lives in [CURRENT_STATE.md](CURRENT_STATE.md); these
entries are history and are not kept up to date afterwards.

Entries up to 2026-12-06 were moved here verbatim from CURRENT_STATE.md.

## Tuner → Guitar Calibration feed & Phone Mic gain lift (2026-12-28)

- **Tuner feeds guitar calibration (`src/tools/tunerCalib.ts`, `src/tools/useTuner.ts`, `src/tools/GuitarTools.tsx`, `src/tools/TuneCheck.tsx`, `src/tools/tools.css`)**:
  - Tuning each open string (`E2 A2 D3 G3 B3 E4`) cleanly within `±12¢` in either Tools → Tuner or the Ready-screen `TuneCheck` now captures its pitch frames, ambient floor, and sustain harmonic timbre (`extractHarmonicSignature`), automatically fitting and saving the full guitar `Profile` (`fitProfile` + `saveProfile`) once all six strings are tuned.
  - Strings learned during a tuning pass light up in the Tuner row with live `N/6 strings calibrated` / `Guitar calibrated` progress, so Practice/Coach no longer re-prompts "Let me hear your guitar" after tuning.
- **Phone Mic input & recording gain (`src/listen/useInput.ts`, `src/audio/capture.ts`, `src/looper/{engine,useLooper,dsp}.ts`, `src/looper/actions/{core,takes}.ts`, `src/studio/{engine,useStudio}.ts`)**:
  - Added a zero-latency float32 preamp (`+10 dB` in `useInput.ts` for tuner/practice/meters, `+9 dB` in `MicCapture` for Looper and Studio recording) whenever Piekey's raw non-AGC WebRTC Phone Mic is active, plus clean post-take auto-level makeup (up to `4×` / `+12 dB` toward `0.68` peak, skipping silence) in `cleanRawLoopTake(..., autoLevel)`.
- **Verified:** `make map-update`, `make check`, and `npm run build:quiet`. **Not verified:** physical acoustic guitar / iPhone WebRTC mic levels or by ear.

## Phone Looper Remote & flat-on-guitar mic conditioning (2026-12-28)

- **Phone-side Looper Remote (`src/listen/remoteMic.ts`, `src/listen/useInput.ts`, `src/components/RemoteMicSender.tsx`, `src/listen/remote-mic.css`, `src/components/Glyph.tsx`, `src/looper/LooperRoom.tsx`, `src/looper/useLooper.ts`)**:
  - Extended Piekey's WebRTC Phone Mic DataChannel with bidirectional `looper-state` sync (live phase, primary action label, beat lamps, bar/track/BPM readout, active part, and placement state) and low-latency remote commands (`pedal`, `stop`, `undo`, `drums`, plus `placement` toggle).
  - When Looper is open on the computer, the phone screen switches into a large, guitar-top-friendly remote deck (instant `touch` `onPointerDown` primary Rec/Loop/Overdub/Lock pad, Stop/Play, Undo, Drums, beat dots, and On-guitar toggle) while keeping Mute/Disconnect separated below.
- **Flat-on-guitar acoustic conditioning & screen-tap thump suppression (`src/looper/dsp.ts`, `src/looper/presets.ts`, `src/looper/actions/{core,rig,takes,index}.ts`, `src/looper/SetupDrawer.tsx`)**:
  - Added `MicPlacementMode` (`auto` | `on-guitar` | `room`, persisted in `guitar-looper-mic-placement`, defaulting to `auto` so it engages automatically on both Piekey QR Phone Mic and macOS Continuity iPhone Mic).
  - When active, `cleanRawLoopTake(..., onGuitar = true)` applies a loop-seamless 24 dB/oct 92 Hz high-pass (sub-rumble/handling cut), a −4 dB 185 Hz body-contact boom dip, a +2.5 dB 3.8 kHz off-axis presence shelf, and a fast-attack soft transient tamer for close-miked strums.
  - Added `dampPhoneTapThumps` in `src/looper/dsp.ts` and recorded phone remote command timestamps in `useLooper.ts`, temporarily blending a 260 Hz high-pass over a 70 ms raised-cosine window around phone screen taps so wooden body thuds vanish without cutting ringing guitar chords.
- **Verified:** `make map-update`, `make check`, and `npm run build:quiet`. **Not verified:** physical iPhone resting flat on an acoustic/electric guitar or by ear.

## Six-agent forensic audit fixes (2026-12-28)

Follow-up fixes from a full-codebase audit of the 2026-12-22–25 refactor wave (`ea2f167..7a2a704`) plus verified pre-existing defects in `HEAD`.

- **Studio, Input, RemoteMic & Ear (`src/studio/{model,encode,engine,useStudio}.ts`, `src/listen/{useInput,remoteMic}.ts`, `src/ear/engine.ts`)**:
  - Aligned Studio mono-to-stereo pan law across live playback, offline export, and pure-JS fallback via `studioPanTrim` (0 dB centered and 0 dB hard-panned, removing the +3/+6 dB stereo-upmix boost in `renderProjectMix`/`renderMixPureJs`).
  - Padded forward `startFrame` dropout gaps in `StudioAudioEngine.ingestChunk`, disconnected EQ/pan nodes on stop, added generation/re-entry guards to `useStudio.startRecording`/`bookBacking`/`stopRecording`, and expanded untrimmed `trimEndS` when track `offsetS` lengthens a project.
  - Stopped `openStream` from silently falling back to default `{ audio: true }` on `NotReadableError` (busy audio interface), deferred `remoteMic.ts` connection close by 50 ms so `{ type: "reject" }` flushes, and guarded `EarEngine.play`/`playNotes` with generation/disposal tokens across `await Tone.start()`.
- **Practice Session, Coach & Shared Skills (`src/song/leitner.ts`, `src/song/session/course.ts`, `src/components/SongCoach.tsx`, `src/components/coach/{useRoomPanels,useShellLink}.ts`)**:
  - Tracked loaded shared card states in `Store[LOADED]` so explicitly restoring or re-excluding a shared exercise from another tune is no longer overwritten by stale per-tune `excluded` state.
  - Marked pending shell cover requests before `useHeldSession` runs so unparking Play straight into a tool/panel never transiently unpauses the session; kept Free Play open when a tool request is blocked by calibration or the tune chooser; preserved `paused` inside `session.swap()` while suspended.
- **Looper lifecycle & persistence (`src/looper/actions/{core,autosave,sessions,songParts,tracks,recording,syncCheck,exporting}.ts`, `src/looper/{engine,library,useLooper,SongPartsBay,SetupDrawer}.ts*`)**:
  - Rolled back active session pointer/dirty tracking on failed `saveSessionCopy` and reported failure honestly; blocked deleting the active part while busy recording; shared full empty-part teardown between `undoLayer` and `removeLayer`; switched `listenForSwitch` cut guard to `!core.job?.finishing`; guarded async recording/part/calibration continuations with `actionGen` + `alive`/`active`; passed `s.bpm` into chained WAV export; prevented `listLoopSessions` from overwriting newer in-memory sessions with stale IDB rows; aligned SetupDrawer Trim knob max (`450 ms`) with the model clamp.
- **Sing (`src/sing/{useSing,backingAudio,phrases}.ts`)**:
  - Kept scoring through the trailing latency window at the end of loop passes before calling `endPass()`, guarded `BackingAudioPlayer.stopAt()` against already-ended sources, excluded count-in beats from the no-mic `allSung()` fallback timer, preserved loop position on mid-loop transpose, added `Fm` to flat-key chord spelling, and trimmed hyphen checks in `buildVocalPhrases`.
- **Shell, PracticeWindow & WebGL Water/Pool (`src/shell/{MainApp,transition}.ts*`, `src/platform/practiceWindow.ts`, `src/components/abyssal/{FlowingWater,renderer,shaders}.ts*`, `src/pool/engine/renderer.ts`)**:
  - Dropped empty/still-loading `PracticeRoom` when opening standalone Tools so two `PracticeWindowBoundary` instances never compete; cleared `view-transition-name` in `transitionScreen`'s `clear()`; removed unbounded microtask retry in `subscribePracticeRecovery` when no storage/recording writes are pending.
  - Fixed `FlowingWater.degradeToFallback()` removing `webglcontextlost` before `loseContext()`, making `LagoonRenderer.dispose()` idempotent, cleaning up partial constructor allocations, falling back to `ClassicWater` on GPU failure/slowness, checking `R16F` completeness in both `LagoonRenderer` and `PoolRenderer`, clamping `uSlot[id]`, and computing `dFdx`/`dFdy` before the `SURFACE` shader branch.
- **Verified:** `make check` (78 suites, 825 tests) and `npm run build:quiet`. **Not verified:** physical guitar/mic/audio-interface hardware, Safari/iOS WebGL2 drivers, or by ear.

## Looper downbeat sync & Continuity iPhone mic support (2026-12-27)

- **Heard-clock beat LEDs (`src/looper/engine.ts`)**: `setBeatListener` now delays `Drummer.onBeat` until `atS - heardTimeS - PAINT_LEAD_S` (clearing pending timers on stop/reanchor) instead of firing 320–400 ms early at book time.
- **Clicking Loop without missing Beat 1 (`src/looper/presets.ts`, `trackRack.ts`, `actions/recording.ts`, `actions/takes.ts`)**: widened `DEFAULT_BAR_SNAP_BEATS` to `1.1` (clamped to 40% of a bar) so clicking Loop during the final beat finishes the bar and pre-books Beat 1; upgraded `TrackRack.queueOpening` + `launchOpeningIfReady` to join in-phase immediately (~8 ms) when clicking Loop right on or just past Beat 1 instead of waiting a full wireless round-trip in silence.
- **Wireless / macOS Continuity iPhone mic sync (`src/looper/switchDetector.ts`, `dsp.ts`, `actions/syncCheck.ts`, `presets.ts`, `engine.ts`, `useLooper.ts`, `LoopDial.tsx`, `SetupDrawer.tsx`, `TrackLane.tsx`, `actions/tracks.ts`, `actions/tempo.ts`)**: detected wireless/Continuity mics (`isWirelessInput`), raised uncalibrated wireless input floor, surfaced a 1-click inline **Calibrate sync** prompt right on the Loop dial, slowed Sync Check to 75 BPM and widened round-trip measurement/storage to 600/650 ms (Trim to +400/450 ms, track Shift to ±250 ms), and allowed `Auto-Align` to align Layer 1 to the drum grid when drums/click are active.
- **Verified:** `make check` (78 suites, 820 tests) and production build. **Not verified:** physical Continuity Camera / iPhone mic hardware.

## Looper and audio pipeline audit fixes (2026-12-26)

From an end-to-end review of the looper and shared audio capture/playback pipeline.

- **Capture and clocks (`src/audio/capture.ts`, `src/audio/ceiling.ts`, `src/looper/engine.ts`, `src/studio/engine.ts`, `src/looper/actions/recording.ts`, `src/looper/actions/takes.ts`, `src/looper/actions/readouts.ts`, `src/looper/loopClock.ts`, `src/looper/presets.ts`)**:
  - Recording completion now waits for `engine.capturedUntil` (the AudioWorklet's actual delivered frame) instead of `currentFrame`, preventing up to ~37 ms of silence at the end of takes when the final 2048-sample chunk is still buffered.
  - Accounted for the 12 ms look-ahead of `buildMaster`'s two `DynamicsCompressorNode`s (`MASTER_BUS_DELAY_S`) in `LooperAudioEngine.heardTimeS`/`heardFrame` and uncalibrated round-trip estimates (without double-counting calibrated `inputLag()`).
  - Unified recording beat readouts (`getTakeProgress`), phase transitions, and dynamic cut-snap boundaries onto `heardFrame` so the dial counter, ring needle, drums, and cut points share one clock.
  - Fixed quantized On-Strum double-applying `latencyFrames` (chopping the opening strum) and unquantized Free mode cutting before the stop audio/chunk arrived; fixed `LoopClock.moveTo`/`countOnto` shifting drummer steps by the loop's exact fractional `this.bpm` instead of rounded UI `loop.bpm`; stored looper round-trip calibration per hardware setup (`rememberPerSetup`).
  - Flushed partial chunks in `Capture.process` on mid-chunk dropouts so post-gap samples keep their true frame, added a fast-attack envelope to `"auto"` channel switching so first attacks are not chopped, and tightened `Drummer` late-hit cutoff from 40 ms to 15 ms.
- **Monitor, effects, and playback parity (`src/looper/pedalboard.ts`, `src/looper/fxBlocks.ts`, `src/looper/fxDsp.ts`, `src/looper/vocalboard.ts`, `src/looper/dsp.ts`, `src/looper/workspace.ts`, `src/looper/trackRack.ts`, `src/looper/mixdown.ts`)**:
  - `LiveGuitarRig` now follows top-bar Master Volume & Mute (`directMonitorGain`/`subscribeAudioVolume`), adds a post-pan/post-gain soft safety ceiling before `ctx.destination`, and trims explicit-stereo mono panning with exact constant power (`monoPanTrim`, also applied in `TrackRack` and `mixdown.ts`).
  - Fixed ping-pong delay topology (`buildEcho`) so each L→R and R→L bounce passes through its own lossy feedback stage (`1, f, f², f³…` instead of doubled equal-loudness repeats, and 1 repeat at 0% feedback).
  - Preserved `inputGainDb` headroom before offline pedalboard/vocalboard printing (`limitPeak = false`), matched offline Dry/FX blend to `LiveGuitarRig`'s equal-power curve, inverted `TONE_PRESETS.clean` during printed guitar render (and set Butterworth `-3.01` dB Q on track HPF/LPF), respected explicit `rigTarget: "guitar"` on Ch 2, and removed the dry-DI flash when cutting back dynamically.
  - Scheduled `TrackRack` master-gain transitions at Beat 1 for pre-booked openings and part switches (`replaceAt`), reused measured drive latency in `vocalLatencySamples`, and removed the 12 ms end fade on dry seamless WAV loop exports.
- **Verified:** `make check` (78 suites, 819 tests) and production build. **Not verified:** by ear, real guitar/mic/interface hardware, or Safari/Firefox.

## Own review of the split (2026-12-25)

The three entries below, checked by running old and new code next to each other on the same random input, and comparing what is shown, played and saved.

- **Practice room (`coach/useRoomPanels.ts`, `useShellLink.ts`, `SongCoach.tsx`)**: four slips of the split, none in the version before it. An exercise whose guitar was unplugged while something lay over it went on without listening when that closed; it waits for the guitar again. Changing the tune from Free play, or going from another tab straight to an instrument, started the held exercise for a moment. Calibration that the app asks for by itself closed the settings that were open.
- **Loading (`App.tsx`, `shell/RoomBoundary.tsx`)**: if the app itself cannot be fetched, the page says so and offers to open it again. It stayed dark.
- **What was compared**: the session, 360 random runs of 90 steps (356 identical; in the other 4 a tempo change during the introduction no longer restarts its countdown); the looper's functions, 140 runs of 80 steps, and its screen, 60 runs of 80 (identical); the practice room, 124 runs. What still differs there is meant: "Practise this bar" goes on playing, a lost guitar is waited for after another tab too, opening settings puts the guitar menu away, and after an exercise begun from Free play the lobby offers today's session instead of an exercise chosen earlier.
- **Verified:** `make check` (78 files, 813 tests), the production build, Chromium as in the entry below. **Not verified:** as below. The comparison used stand-ins for sound and the microphone.

## Large files split (2026-12-25)

Third part of the review pass below. The six files it named were 1,300 to 3,900 lines long, and most of the bugs found sat in them.

- **Looper (`src/looper/`)**: `useLooper.ts` (3,509 → 369 lines) keeps the state; what happens is in `actions/`, as plain functions over one object. `LooperRoom.tsx` (1,702 → 312) is one component per part of the screen. `engine.ts` (2,134 → 422) wires a clock, a track rack, a drummer, gates, the capture and the mixdown. A take to the tempo and a free one end in the same function (`actions/takes.ts`).
- **Capture (`src/audio/capture.ts`, new)**: the looper and Record had each their own copy of the recording worklet and of picking the live channel; now they share one.
- **Session (`src/song/session/`, new)**: `useSession.ts` (2,450 → 523) works the same way as the looper.
- **Deck (`src/song/deck/`, new)**: `deck.ts` (1,515 → 100), whose `buildDeck` was one function of 1,000 lines, is one file per family of exercises.
- **Practice room (`components/SongCoach.tsx`, 1,279 → 420)**: its hooks are in `coach/`. Four separate notes of who had paused the session are one rule (`useRoomPanels.ts`): while settings, the guitar menu, calibration, Free play, the tune chooser, an instrument or another tab lies over an exercise it is held, and goes on when the last of them closes, unless the player had paused it.
- **Fixed on the way**: a tune without section marks but with a repeat lost the chord exercises of its first stretch, because the second had the same ID; "Practise this bar" from the guitar menu left the session paused; Escape with settings open over Free play closed Free play instead of the settings.
- **Verified:** `make check` (78 files, 810 tests), the production build. Old and new side by side: the looper engine over 400 random runs (397 the same to the last call, 3 apart by rounding), the deck of 55 tunes with 14 settings each (identical, tunes with the repeat above left out). Chromium with a synthetic microphone: a session with everything that can lie over it, another tab and a reload; a looper take, its export and reopening it; Record with an overdub; Sing; starting offline. **Not verified:** by ear, a real guitar, voice, microphone or interface, a phone, Safari or Firefox.

## Rooms on demand and a shorter top bar (2026-12-25)

Second part of the review pass below.

- **Loading (`src/App.tsx`, new `src/shell/`)**: the app was one file of 3.2 MB. The shell with Home is now 0.9 MB, and each room (with the notation library) is fetched when it is opened; once Home is up they are fetched in the background. The page a phone opens to be a microphone loads 0.3 MB instead of all of it (91 kB on the wire), and no longer stores the app on the phone. `App.tsx` only decides between the two; the shell is `shell/MainApp.tsx`, with the route, the top bar and the screen transitions in files of their own.
- **Styles (`shell/styles.ts`)**: all stylesheets load with the shell in the order they had, so no rule depends on which room was opened first.
- **Offline (`vite.config.ts`)**: the water's textures (1.9 MB) come after the rest, in a store of their own that an update of the app leaves alone. The app is ready offline without waiting for them.
- **A room that fails** shows that and a button to open it again, instead of a blank app.
- **Top bar**: Sing, Looper, Record, Tuner and Metronome are behind one Tools tab, which carries the name of the open one. Eleven tabs did not fit: Metronome was cut off at 1024 px and a phone showed none of the instruments.
- **Free play**: its Listening and Phone mic buttons have their shape back (same cause as Record below).
- **Hook dependencies**: every warning outside the looper and the session is fixed, or says why it is meant.
- **Verified:** `make check` (75 files, 799 tests), the production build; Chromium: twelve screens compared before and after, a session, looper, Record with overdub, Sing, the living pool, rooms opened for the first time while offline, the phone's page up to its Start button. **Not verified:** a real phone, Safari or Firefox.

## Third review pass (2026-12-25)

From a pasted review of the whole app, each finding checked against the code first. This entry has the bugs; loading, the top bar and the split of the large files follow in their own.

- **Exchange and backup (`src/sync/merge.ts`, `model.ts`, `tunes/backup.ts`)**: triads merge (they were left out); two devices' first exchange adds up echo and neck counts instead of failing; lists such as the curriculum and the session's songs merge by entry and keep their limits. A backup is checked with the same rules as an exchange before anything is overwritten.
- **Practice lock (`platform/practiceWindow.ts`, `App.tsx`)**: a parked room makes way for restoring, updates, Scales, Ear, Triads and Free play, and is reopened afterwards. The lock no longer waits on itself, forgets an owner that is gone, and the open attempt is saved when the page is closed.
- **Sessions**: choosing another song in the Library no longer replaces the live session; Back does not interrupt a device exchange and reopens the instrument that was open; the loop on a hard spot survives leaving and is cleared when an exercise ends; the last card's result is counted once; a band mix set by hand stays.
- **Looper (`src/looper/`)**: right sample rate before the engine has started; no doubled drum hits when the tempo changes or a groove is re-anchored; a session that cannot be read says so instead of opening empty and being overwritten, and one with sound missing names the tracks.
- **Record (`src/studio/`)**: count-in, click and backing are booked on the audio clock from one Beat 1, which is stored with the take. The AAC encoder waits when it falls behind and hands over to WAV when it fails.
- **Storage of sound (`platform/idb.ts`, new)**: saves and deletes of one session happen in the order they were asked for, and decoded sound kept in memory is bounded.
- **Input**: calibration and latency belong to the input they were measured on; the phone microphone reconnects after a drop and waits for a working route; "interrupted" on iOS is recovered from; choosing an output starts no audio.
- **Free play, Triads, water**: Free play shows notes while audio is suspended; an exercise of your own is recognised anywhere in what you play; one strum answers one triad; the water comes back after the graphics chip was lost.
- **Sing (`src/sing/`, `tunes/usePlayback.ts`)**: the summary comes at every tempo, chords over the text are transposed, jumping inside a loop stays inside it, an import that could not be saved says so, and keys do nothing behind a dialog.
- **Curriculum (`song/planner.ts`)**: a melody of your own is not taken for one more song.
- **Imports (`musicxml.ts`, `guitarpro.ts`)**: a note tied over the bar line gets no new sign, and the next one struck does; a broken tempo is ignored; a Guitar Pro ending of several bars is one bracket, so repeats play in the right order.
- **Library (`tunes/library.ts`, `database.ts`)**: files of large scores are deleted when the tune is replaced or removed.
- **Record, its look (`studio.css`)**: a general rule had stripped its buttons of their borders, colours and spacing; they are back.
- **Screens**: opening Ear writes nothing; All/None in Curriculum is one change; a demo tune that could not be saved says so; the drift drawer shows earlier weeks from the start; the score follows a window that only gets taller.
- **Verified:** `make check` (75 files, 797 tests), the production build, and Chromium with a synthetic microphone: a session, a recording with count-in and click and one on top of it, Sing playing, a looper take and its export, the living pool, starting offline. **Not verified:** by ear, a real guitar, voice, microphone or interface, a phone (also as microphone), Safari or Firefox. Reconnecting a phone, the count-in of Record and a lost graphics chip have no test.

## Sound review follow-up (2026-12-25)

From a pasted review of the entry below; each finding was checked or measured first.

- **Levels (`ceiling.ts`, `context.ts`, `volume.ts`)**: the looper still took out the old 6 dB of make-up gain and played 2 dB too quiet. Browsers also add gain of their own to a compressor, 1.1 dB here (2.25 by the formula without the knee); it is now taken out exactly. A quiet tone comes out of the master 5.02 dB louder with 5 dB set, about what it was. Takes play at their recorded level in every room, and direct monitoring is as loud as the take will be (it was 2 dB under).
- **Tighten (`dsp.ts`)**: the last grain of a stretch could cancel the one before it: a held 220 Hz tone dropped by 27 dB for 39 ms before the next pick. The grain is now matched in phase and the rest made good in the last 4 ms, right under the pick; the worst 5 ms in the same tests are 2 dB down on a pure tone and 5 dB on a rich one. Swing is judged over the whole loop, so one dragged eighth is pulled in again. The stretch across the loop's seam has the same limits as the others.
- **Finding picks (`onsets.ts`)**: hears down to 40 Hz and soft notes 32 dB under a loud strum, and spans the same time at every sample rate; bad input finds nothing instead of failing. On a harder set of 36 phrases, with drop D, soft notes after loud strums and bass guitar added, 247 of 257 notes were found, with 5 false ones, all on a bass guitar. A clear pick near Stop counts for more than a faint one again when a free loop closes.
- **Recordings (`scripts/build-samples.py`)**: the loudness filter is worked out for 44.1 kHz; clicks that towered over their own note are rounded off (a high piano note peaked at +5.5 dBFS, now all at +1.2 or less); the two ride takes match within 1.5 dB; the drums' offset is gone and the shakers are equally long. The nylon's soft layer from B-flat 4 up is the pick stroke, darkened, instead of the same clip twice.
- **Small**: accents no longer alternate in step with two-take drums; autotune's octave check holds at every sample rate and keeps the note when unsure; strings stay in order when the sixth is tuned as high as the first; reverb tables are not kept in memory.
- **Checked and not bugs**: the room on one speaker has no more notches than each ear has by itself, and is 3 dB quieter, as any stereo room is (the comment claimed more). The two kicks rise and fall together within 2 dB; only which wave of the drum is highest differs. The faint sound before a hat shifts nothing: both takes strike 2.2 ms in.
- **Verified:** `make check` (74 files, 785 tests) and the production build; Chromium: level through the master bus, a session, a looper take and its export, starting offline, the instrument files loading. **Not verified:** by ear, a real guitar, voice, microphone or interface, a phone, Safari or Firefox.

## Sound: instruments, room, master and looper timing (2026-12-25)

From a pasted list of sound findings. Each was measured first (offline renders in Chromium, loudness K-weighted, old against new).

- **Instruments (`scripts/build-samples.py`, `public/audio/`, `spriteManifest.ts`)**: rebuilt from the CC0 sources. Notes of one instrument differed by up to 10 dB in loudness, the soft layer was louder than the firm one, notes were up to 27 cents off, and the bass stopped at D#2. Now every note is tuned, within about 0.3 dB of its neighbours in its loudest 400 ms (over its whole length, high notes die sooner), encoded at a higher quality and rings longer; the bass reaches G3 and comes from Meta Open Sound. The drums sit where the synthesised ones do, which the grooves were balanced with (the kick was 8 dB too quiet, the hats 6 dB too loud). 2.2 to 4.2 MB in all, still loaded on demand.
- **Room (`room.ts`, `volume.ts`)**: a small room instead of a two-second dark tail (RT60 1.97 to 0.64 s, early against late -4 to +7 dB). Room sends follow their bus's level; cues had 6 dB, Tunes 2 dB and Ear 1.5 dB too much.
- **Master (`context.ts`)**: gentler compressor and less make-up gain. A full band at 100 % is about 1 dB quieter and swells less after each beat. Finished recordings keep their level (`MAKEUP_TRIM`).
- **Cues, Ear, Tunes**: chords in an interlude make way for each other, count-in ticks use the measured clock, the bass under a piano chord no longer starts 4 ms late, the count-in without a band is as loud as the one with it.
- **Looper, finding picks (`onsets.ts`, new)**: the old detector took the ringing of low strings for new notes and missed strums over a ringing chord. On 24 phrases built from real guitar recordings (192 picks and strums) it found 108 with 95 false ones; now 183 with none (a harder set in the entry above has a few), most between 3 ms early and 7 ms late. The length of a free loop was 53 ms off in the middle case and 0.4 s at worst; now 2 and 17 ms. And everything else built on it (Tighten, tempo estimate, latency check) gets better hits. Loops are read as loops, so a note on Beat 1 counts.
- **Looper, Tighten (`dsp.ts`)**: swung eighths stay swung (at fast tempos they were pulled straight). The stretch compares grains more closely (its last grain left a hole: entry above).
- **Looper, autotune (`autotune.ts`)**: marks follow the whole waveform instead of its highest sample, which jittered and buzzed (noise between the harmonics 13 to 20 dB lower on most test vowels, 3 dB on a low one). It no longer mistakes a loud second harmonic for the note, stays on one note through vibrato, and cannot spike between grains.
- **Looper, small**: with the effects folded away `Shift+1`-`8` does nothing; exports ring out as long as the reverb does and fade out.
- **Imports**: strings keep their order in Nashville and other re-entrant tunings; C7add13 is read as such.
- **Small**: a repaired history also recognises names written with spaces; closing a dialog twice cannot take another one's keys.
- **Checked and left**: the ceiling is not oversampled (that filter overshoots the ceiling). Saving never adds the same credit twice; saving an older copy is not an undo. Dither on 16-bit exports would sit below the noise of any recording. Autotune after Tighten works on finished audio either way.
- **Not done**: splitting the 3 MB main bundle, and the `pond-flow` edge cases.
- **Verified:** `make check` (74 files, 781 tests) and the production build; Chromium with a synthetic microphone: a session, a looper take and its export, the living pool, starting offline, the new instrument files loading in Free play. **Not verified:** by ear, a real guitar, voice, microphone or interface, a phone, Safari or Firefox.

## Second review pass (2026-12-25)

From a pasted review of the entry below; each finding was checked against the code first.

- **Checks**: `make check` failed with copies of the source in `Claude outputs/` (now ignored by git and the map; `vitest.config.ts` only runs tests under `src/`) and on Node 26, whose own empty `localStorage` hid the test page's (`kit/browserStorage.ts`).
- **Output device (`src/audio/output.ts`)**: with two choices in quick succession, the slower first one was remembered. The last one is now.
- **Devices and practice (`App.tsx`)**: closing Devices calls off an opening still waiting for the room to save; the open tool and the chosen tune change only once the room has let go.
- **Exchange history (`src/sync/`)**: an unreadable outbox entry is repaired without needing free storage, also an empty one, and a deletion it names stays deleted. A score that is missing without being named there is kept. Preserved copies always get a valid id.
- **Headphones (`pedalboard.ts`, `vocalboard.ts`)**: a mono signal came out 3 dB quieter than a stereo one, so switching on the doubler jumped. Recorded tracks were level already (Tone's panner works in stereo). Voice reverb in the headphones ends where a track's does; above about 58 % it used to be more than the recording could have.
- **Shared exercises (`leitner.ts`)**: credit earned in two windows adds up, an exercise accepted in another window stays accepted, and Progress also counts exercises no tune has.
- **Phone microphone**: a lost acceptance no longer locks the phone out after the code has expired. Reloading the page on the phone still needs a new code: the secret is kept in memory only, on purpose.
- **Sessions**: more playing on an exercise already counted keeps its result when skipped, and a miss no longer chimes as clean.
- **Dialogs**: with one over another only the top one takes Tab and Escape; hidden controls are skipped.
- **Imports**: a capo with another tuning counts frets from the nut; an added ninth is read as Cadd9, not C9 (goals keep their arrangement).
- **Small**: sample banks retry per audio context, the screen may sleep while practice is parked, muted whispers load nothing, the stop timer of a recording is cleared, a changed chart tempo moves the recording under Sing, unused pool shaders are gone.
- **Checked and not bugs**: `resumeCounted` cannot reach the next exercise (ending a session clears the open card, so carrying on always runs the reset); it is now tied to its exercise all the same. A faster pass after a counted visit is not added to the history, because another device may have the attempt already; the tempo itself is kept.
- **Verified:** `make check` and the production build on Node 22, all tests on Node 26; panner and voice reverb levels measured in Chromium; Chromium with a synthetic microphone: a session, Devices opened over a parked session and closed with Back, a looper take and its export, the living pool, starting offline. **Not verified:** by ear, a real guitar, microphone, interface or phone, Safari or Firefox.

## Whole-app review fixes (2026-12-25)

From two pasted code reviews; each finding was checked against the code first.

- **Sessions (`src/song/useSession.ts`, `resume.ts`)**: playing a finished exercise again is a second attempt on top of the first instead of rewriting it. A visit that was counted before leaving is not counted again on resuming. The best pass is logged with its own tempo. Chords heard in a memory exercise count as help. The plan no longer changes under a running exercise.
- **Shared exercises (`leitner.ts` `sharedProgress`)**: a tune opened earlier no longer overwrites newer scale and technique progress when it saves; the home map, the summary and Progress read the same copy.
- **Storage and sync (`src/sync/`)**: baselines stay out of the small synchronous outbox, damaged entries are set aside and repaired, two windows' changes keep their order, excluded cards are not promoted, concurrent ear attempts are kept, and pairing derives its secret from both devices.
- **Imports (`musicxml.ts`, `guitarpro.ts`, `unzip.ts`)**: string, fret and ties of a chord come from the note that is kept; capo, tuplets, 64ths, tempo limits and more chord names are read; unpacking is limited to 64 MB. The strings of a printed fingering are no longer one off.
- **Phone microphone (`remoteMic.ts`)**: one phone at a time, and an expired code can only be used again by the phone that had it.
- **Looper (`src/looper/`)**: a take whose opening was already playing could stay without its effects for good. An early pick at the loop's end is cut, a long take's opening no longer rings into itself, exports wait for effects and autotune, one failed autotune no longer blocks the rest, and a loop asked for earlier no longer opens over a later one.
- **Sing recordings**: a file chosen during the song comes in at the right place.
- **Strings (`stringDetect.ts`)**: without clear evidence, calibration keeps every plausible reading instead of only those near a guess.
- **Home and Progress**: a curriculum without songs can be started from the centre; a foundation's card counts free play as the map does; the zone meter shows the planner's real limits (55, 70, 85 %); days without a finished session count in the totals.
- **Screens**: the screen lock is asked for again on returning to the page; dialogs hold keyboard focus and give it back (`nav/useDialogFocus.ts`); browser Back closes what is open first; Campfire's slow scroll moves in every browser; the tuner and the Still room rest when nothing happens.
- **Living pool**: photographs, textures and shader passes that nothing drew are gone.
- **Offline (`vite.config.ts`)**: caches are named by content, so an unchanged deployment downloads nothing, instruments keep their own cache, and a missing license text does not stop the installation. Behind a server that sends `Vary: Origin` the app did not start offline at all; it does now.
- **Checked and left**: `seen: 0` cards and the timing-trust check (tests require them), journal before write, the lock held until a failed save recovers, the arrangement fingerprint (changing it would orphan saved goals), oversampling the ceiling (its filter overshoots the ceiling).
- **Verified:** `make check` (72 files, 767 tests) and the production build; Chromium with a synthetic microphone: every room, a practice session, a one-bar looper take with effects, its WAV export and reopening, the living pool, and starting offline. **Not verified:** by ear, a real guitar, microphone, interface or phone, pairing two devices, Safari or Firefox.

## Voice effects, studio takes and levels (2026-12-25)

From a second code review; each finding was measured before anything was changed.

- **Voice board (`src/looper/vocalboard.ts`)**: warmth starts from nothing instead of jumping at 1 %, and lifts quiet singing by 6 dB at most (was 12). The doubler bends both sides by 9 cents (was 24 and 36). The compressor's automatic make-up gain is taken out: normal singing sat on the safety ceiling in the headphones. The gate runs in the audio graph, the same live and printed. Switching a module mid-phrase no longer clicks.
- **Printed voice takes** used to be folded to mono, which cancelled doubler, ping-pong and spring. The tone is still printed, while doubler, echo and reverb become the track's own effects (`printedVocalFx`), as for guitar, and balance as they do in the headphones. The slap echo stays in the take. Older takes are unchanged.
- **Studio (`src/studio/engine.ts`)**: opening the input twice at once doubled a take, and in that case overdubs landed 72-180 ms late (now under 0.1 ms with a known round trip). Playback was 5.5 dB hot. Click and count-in follow the click balance. An export has the same room as playback (`encode.ts`).
- **Looper engine**: a track with drive on played 4 ms behind the others, live and in exports. Hard panning is as wide in exports as live. Direct monitoring follows master volume and mute without added delay.
- **Effects (`fxBlocks.ts`, `fxDsp.ts`)**: ping-pong echo fades like the tape echo, auto-wah is as loud as bypass, and the hall is no louder than the other reverbs. In the live rig, a dry/effect blend no longer combs.
- **Shared audio (`src/audio/`)**: takes play back 6 dB lower, at their recorded level. Sound could stay off after unmuting just as the music ended. The player's display ran about 70 ms ahead of the sound, now 12. Whispered note names in Free play threw an error every time and were never heard; they are now, and are on by default (W). A chosen output device is no longer lost at start. Recordings without a stated type are labelled mp4 or webm, and saving gives up waiting after 4 s. Audio that failed to open is tried again.
- **Recordings under Sing**: a tempo change before the recording's first note moves its start as well; stop also silences a source that was let go.
- **Checked and not bugs**: tube-stage DC shift, echo wow on one side, power stage aliasing, the od pedal's dry blend, the cabinet at 96 kHz, `linearRampTo(-Infinity)`, the global Transport.
- **Left**: the filters' 1.7 dB corner lift (the amp voices were set with it; flat corners would thin the low E), the compressor's lift of hiss at 100, chorus depth instead of level in a blended guitar print, and the Studio click against older takes, which is off by about a round trip.
- **Verified:** `make check`; Chromium with a real electric guitar and a synthetic voice, live against looper for all 14 presets: within 2 dB once the looper's own 7 dB is allowed for. **Not verified:** by ear, a real voice, microphone or interface, Safari, iPhone or Firefox.

## Microphone on iPhone and iPad (2026-12-24)

- **Opening the input (`src/listen/useInput.ts`)**: when the browser refuses the raw-audio settings, simpler ones are tried in turn, ending with a plain microphone; a refused permission stops at once. The audio is woken inside the tap that asks for it, and a tap or click anywhere wakes it again when the browser has paused it. The tuner shows the reason when the input fails.
- **Verified:** `make check` with new tests in `input-lifecycle.test.tsx`. **Not verified:** a real iPhone or iPad.

## Playback that is not distorted (2026-12-24)

- **The output was cut off at full scale (`src/audio/context.ts`, new `ceiling.ts`).** `Tone.Limiter` keeps the browser's 30 dB knee, so it hardly limited: one loud take peaked at 1.13 times full scale, a riff doubled at 1.73 and tripled at 2.13, and the sound card clips the rest. The limiter now has no knee, its automatic make-up gain is taken back out, and a soft ceiling at 0.98 follows it. This is the shared output, so it applies to the whole app.
- **The clean amp was not clean (`src/looper/fxBlocks.ts`).** Every guitar take passes through it unless the speaker is set to No amp. Two notes at a normal level came back with 11-30 % added tones that were not played; now 1-3 %. Loudness is the same.
- **Verified:** `make check`; Chromium with a real electric guitar (Karoryfer Emilyguitar samples, not in the repository) recorded into the looper, one to three takes with and without drums and at 150 % volume: samples above full scale up to 22,978 per loop before, 0 after. Stacked takes were the same riff, the loudest case. **Not verified:** by ear, or with the player's own guitar and interface.

## Review fixes: looper, strings, Sing (2026-12-24)

From a code review; each finding was checked against the code first.

- **Looper takes (`src/looper/engine.ts` capture worklet).** Chrome sometimes gives an audio block the number of the block before it. When that hit the first block of a chunk, 43 ms of the take were filed 3 ms early with a hole after them. The recorder now counts along.
- **Looper sound**: reverb on the tracks went straight into the master, 6 dB louder than in exports and over the dry sound; it now shares the bus trim, and room has its pre-delay. Chorus and doubler work together, and chorus fades in from 0 instead of jumping at 1 %. Quick effect changes no longer restart a crossfade halfway. Stopping a count-in silences the clicks already booked.
- **Looper workspace (`useLooper.ts`)**: New, Clear and opening another loop save first and stay put, with a message, when saving fails; asking again goes ahead. Undoing a removal is refused before anything changes if it cannot fit, and puts the track back in its song sections. A second pickup-switch flip while a take is finishing is ignored. Folding the effects panel no longer pins it to guitar or voice.
- **Strings (`src/listen/stringDetect.ts`)**: a string whose stiffness could not be heard was filled in with a guess and counted as calibrated. It stays uncalibrated now, and a reading is only called calibrated when every string that could play the note was measured. Wound G strings are considered. A window cache that grew with every new length is gone. **Recalibrate** if a calibration was done in noise.
- **Coach**: calibrating or opening the menu from Free play no longer restarts the paused exercise behind it. Calibration with the input off says so and offers to turn it on.
- **Sing recordings (`src/sing/backingAudio.ts`)**: silent in the bar between two loop passes, a newly chosen file is heard at once, a slow-loading one no longer lands on the next song, and playback is 6 dB lower (it got the make-up gain meant for the band).
- **Sing scoring and screen**: notes never sung counted as "too short to judge", so stopping after one note of a line gave it full marks. A stalled frame no longer scores the time it missed. The lead-in lamps count the count-in, Skip intro goes away when the intro is over, the song map is drawn only while playing, and a guitar part called "Melody" is no longer raised an octave. Saved tempo and key are kept within range.
- **Left as they are**: `DRIVE_LATENCY_SAMPLES` is right at every sample rate (measured 192 samples at 44.1, 48, 88.2 and 96 kHz). The string detector's tuning constants were set on recordings and were not changed without them.
- **Verified:** `make check`; the new tests fail on the previous version. Chromium: reverb at the master equals the export (room -3.4 dB, hall -1.5 dB), takes and repeats within 0.1 ms of where they were played, no drum hits lost during autotune, a recording under a looped section stopping for the bar and returning on the beat for five passes. **Not verified:** a real guitar, voice or interface, or Safari/Firefox.

## Looper: loops that come round on the beat, effects that no longer hold up the drums (2026-12-24)

- **Two recorders in one take (`src/looper/engine.ts` `attachInputStream`).** Opening the input was started twice at once, and both capture worklets wrote 46 ms slices into the same buffer. When their delays differed the take came out chopped. Seen on every start on the dev server, not in the production build. Only one can open now, and an overtaken or closed one stops.
- **Autotune off the page (`src/looper/tuner.ts`, `tuneWorker.ts`).** It froze the page for about 1.7 s per 20 s sung, up to four times per take, while the drums are booked only a fraction of a second ahead. It runs in a worker; the track plays on until the result is ready, and export waits for it. Unchanged takes are not tuned again.
- **The loop comes round on Beat 1 (`useLooper.ts` `followOpening`, engine `queueTakeStart`).** The end of a take arrives a round trip after it was played, so the first repeat used to miss its own downbeat. The first bars are now prepared, with effects, while recording and booked ahead; the finished take is faded in under them. Ending a take after the bar line still joins mid-bar, in time.
- **Swapping a track's audio**: old and new now crossfade. Both used to play at full level for 12 ms and end in a click, several times after each take. A take with printed effects is also no longer heard dry in between.
- **The loop point (`dsp.ts` `wrapLoopBuffer`)**: playing on into the next round no longer doubles the first note; a first note picked up to 45 ms early keeps its attack; the filters no longer leave a step there.
- **Timing**: vocal takes with printed effects were 6-10 ms late (compressor and preamp delay). Drums run from the loop's real length instead of the rounded tempo shown, which let them creep away from freely timed loops. The uncalibrated round-trip estimate is a median instead of one reading.
- **An overdub started right after a take** no longer frees the first take's audio before its final version is built.
- **Verified:** `make check`; Chromium with a synthetic player on an exact 60 ms round trip, old and new side by side: first repeat 117 -> 0 ms late, every note of the take and of each repeat within 0.2 ms of where it was played, level during a swap 2.0x -> 1.0x, beats lost from a 16-beat take when overdubbing at once 14 -> 0, drum hits missing while a sung take was tuned 7 of 29 -> 0, printed vocals 6-10 -> 0.1 ms late. **Not verified:** a real guitar, voice or interface, by ear, or Safari/Firefox. Without a Sync Check the round trip is still a guess.

## Sing: fair scoring, loops with results, one-screen stage (2026-12-24)

- **Judged where it was sung (`src/sing/useSing.ts`, `vocalPitch.ts` `pitchAgeMs`).** A pitch reading is about a tenth of a second old (input lag, analysis window, smoothing) but was judged against the note sounding now, so every note began with the last one's pitch. It is now judged and drawn at the beat it was sung on.
- **Scoring (`src/sing/scoring.ts`)**: slides into a note, consonants up to 150 ms and vibrato around the note are no longer misses; the grace is in seconds, not beats. The 10,000 points cover the stretch being sung, so a clean take can reach them. Bars are painted where the pitch was right. Only a take from the first line counts as a best; before, singing just the last line could set the best accuracy. A run without a voice is not scored.
- **Octaves**: a voice from a notation program was shown and played an octave too low (the importer reads everything as guitar notation); `vocalOctaveShift` raises it. Any octave now counts by default. Older saved settings are switched to it once, because they stored the old default whether or not it was chosen.
- **Loops**: a line or section leaves a bar to breathe between passes and shows how each pass went; the result used to be thrown away when the loop came round. Loops, Skip intro and bar numbers no longer assume 4/4.
- **Recordings never played** (connecting to the output threw). They now follow the band's schedule through `PlaybackMix.track`, so they start on the beat, come round with a loop, follow the tempo (which also moves their pitch) and can be nudged while playing.
- **Kept per song** on this device: key, tempo, part and recording offset. Changing key no longer resets tempo, loop and place, and the song goes on from the same bar. Stop after the last line gives the result without sitting through the outro.
- **Screen (`SingRoom`, `LyricLine`, `SongMap`, `SingSetup`, `SingResults`, `sing.css`)**: fits the window without scrolling. Lyrics fill syllable by syllable with lamps before an entry; the song map shows sections, melody and results; microphone and judging moved behind Setup; the separate tuning gauge is gone, since the highway shows the same. Buttons had lost their borders and padding to a room-wide reset.
- **MusicXML words** split over notes are joined ("ri-ver" was "ri ver"), here and in the bar lyrics; lines also break at breaths.
- **Verified:** `make check`; Chromium with a synthetic voice through the microphone path: the same sung take scored 7,816 before and 9,898 after, 60 cents flat 3,297 and 5,518, 250 cents flat 329 and 14. Also a loop with two passes, a key change while playing, 3/4, a recording's start, nudge and loop times, and widths 390 to 1440. **Not verified:** a real voice, microphone, 2i2 or speakers; with the guide on and no headphones, the microphone hears the guide too.

## Calibrate from Settings (2026-12-24)

- **Settings, under Guitar input, has a Calibrate guitar button (`src/components/coach/Drawer.tsx`).** Before, calibration could only be started by hand from the guitar menu during an exercise. It opens the existing calibration; a running session waits and resumes afterwards. Free play no longer listens while calibration is open.
- **Verified:** `make check`; Chromium with the virtual guitar, opened from Home, during an exercise (six strings taken, string check, back to the exercise) and in Free play. **Not verified:** a real guitar.

## The string is heard, and shown (2026-12-24)

- **Why it was wrong.** On real recordings the first eight or nine partials of a fretted low E are covered by near-exact harmonics. The detector followed partials upwards one at a time and stopped at the 14th, so it locked onto those and read the low E as an A. Calibrating did not help.
- **Detector (`src/listen/stringDetect.ts`)**: every spectral peak up to the 26th partial is collected, and each possible stiffness is scored by how many peaks it explains; exact harmonics from the 7th up count half. Each string is judged only near the stiffness it predicts. `createStretch` joins the input's overlapping 85 ms frames into up to 8192 samples of the note, and listening stops after 230 ms, where accuracy peaked. Uncalibrated, two stock string sets are considered side by side, measured on a solid-body with a plain G and an archtop with a wound one; the averaged set before took every plain G for a D. A look costs about 1.6 ms (0.9 before), at most every 35 ms while a note is new.
- **Fretboard (`src/song/liveFretboard.ts`, `src/components/coach/shared.ts`)**: a clearly heard string (`clearlyHeard`) now decides the spot; the hand position only ranks what is unclear. Before, it overruled the detector whenever the hand had last been at the other string's spot. Without calibration, D to high e decide only when the runner-up is far behind (margin 0.75).
- **Calibration (`src/components/Calibrate.tsx`, `fitStringModel`)** listens the same way. Saved calibrations keep working for E and A; calibrating again also improves the D string.
- **Measured** on 219 single notes with two or more possible strings, from the IDMT-SMT-Guitar recordings (one solid-body, three pickup settings, frets 0-12, 44.1 kHz), through the real attack, pitch and tracker code at three frame offsets, calibrated on a different pickup setting: all strings 84 -> 100 %, low E from fret 5 65 -> 100 %. Uncalibrated 78 -> 100 %, G 0 -> 100 %. Uncalibrated E and A notes on the live fretboard with the hand last at the other string's spot: 3 of 63 -> 62 of 63; D to high e 3 of 156 -> 89 of 156 uncalibrated, 11 -> 147 calibrated (same new detector, old and new placing rule). Shifting the stock stiffness of each string at random by about 20 %, as a stand-in for other guitars, the uncalibrated best guess fell to about 50 % on G and 80 % on D and stayed at 98 % or more elsewhere; 0.3 % of the sure readings were wrong. With added noise (30 dB), a dull microphone or another string ringing, low E stayed at 92-100 % calibrated. An archtop's unlabelled samples read consistently as E and A strings. The settings were chosen on the same solid-body recordings, so expect somewhat less on another guitar. No audio is included in the repository.
- **Verified:** `make check`, new tests in `string-detect.test.ts` that fail on the old code. **Not verified:** a live guitar, microphone or room; a flat-top acoustic; chords; notes shorter than about 100 ms. On a wound-G guitar, G and B are nearly equally stiff at the same pitch, so those two often stay undecided and the hand position places them.

## The lagoon flows (2026-12-23)

- **Real current behind the shell (`src/components/AbyssalWater.tsx`, new `src/components/abyssal/`)**: the seven pond photographs were wobbled in place by fixed noise; they are now carried by a small fluid simulation, steered by the algae's own contours, and drawn out into threads. The pond regrows endlessly from new places in the photographs. The pointer drags the water and leaves it glowing, clicks turn it, notes stir it softly, and tab changes and scrolling pull the lagoon along. Colour treatment, stages, wounds, healing and moments are unchanged.
- **Reading centre**: the light has a soft ceiling where scores and dials sit, scaled by each scene's `calmCenter`, because the current now brings bright algae through the middle.
- **Pace and cost**: flowing water draws at 30 fps (was 16 idle, 32 playing) and at 60 under a hand or a tab change (was 32). Quality starts at the middle tier and moves with GPU timer queries. Needs WebGL2 with renderable half floats; elsewhere the earlier water is drawn.
- **Switch**: Settings → Session → **Flowing water**, next to Room (`src/components/abyssal/preference.ts`, `guitar-water-flow`, device-local, on by default). Off draws the earlier water unchanged (`ClassicWater.tsx`).
- **Verified**: `make check` and the build; headless Chrome on a software renderer, filmed with a stepped clock against the previous water (Home at rest, Practice playing and pushing, pointer strokes, Home to Library). While playing, contrast behind the score measured lower than before. **Not verified**: frame times on a real GPU, battery use, Safari and phones.

## Sessions stay one session long, and learnt songs get played (2026-12-22)

- **Leftovers no longer pile up (`song/planner.ts` `planCurriculum`).** What a session did not reach was put in front of the next day's full plan, side work was then sized as a share of both, and the rest was left over again. Stopping early a few evenings running made the plan grow to over 100 exercises and several hours, with the songs behind a queue of side cards. Leftovers now take their own item's place (a song's three passages, a foundation family's variant, the side share) and still come first. A queue that is already overgrown shrinks at the next plan; no stored data is changed.
- **The whole tune is offered once its parts are learnt.** It was only planned when no part of the song was due, which with a song's worth of cards in the box could take weeks. It now has its place beside one due part, and the run-through after it.
- **Growing the plan leaves room for the other songs (`growthIndex`, `song/useSession.ts`).** A cleared phrase is still followed by the next one at once; further ones wait until the other songs have been played.
- **How it was found and checked:** a simulated player (45 minutes a day, five days a week, six weeks, four songs) run through the real deck, planner, box and tempo rules, over eight random seeds: peak plan 422 → 81 estimated minutes, time on the songs 41 → 64%, passages learnt 86 → 148. The player model is an assumption, so read these as before/after comparisons, not predictions. Regression tests in `composition.test.ts`. The same overgrown saved state, opened in headless Chrome, read "116 · ~349m" on Ready before and "19 · ~51m" after. **Not verified:** a real guitar, or how a session of this shape feels.
- **2026-12-24:** a song passage played since and not due any more is no longer owed, and a goal stays inside the song's three passages.

## Looper: a control panel instead of labels (2026-12-22)

- **Shared parts (`src/looper/panel.tsx`)**: `Knob` (drag up or right, arrow keys, double-click resets; the name turns into the value while in use, and a real range input underneath keeps keyboard and screen-reader use), `Lcd` (a native select styled as a display), `Pips` and one set of icons.
- **Page (`src/looper/LooperRoom.tsx`)**: sliders are knobs, rows of word buttons are one display each, small transport and mode buttons are icons with lights. `Drums` and `Record` are two large labelled keys side by side. The full wording and shortcuts moved to tooltips and `aria-label`s. The bar setting `Dyn` is now `∞`. The dial shows one word for the state, and the main key shows what the next press does.
- **Drums first (`src/looper/engine.ts`, `src/looper/useLooper.ts`)**: with drums already rolling, `Record` keeps them playing, counts one full bar over them and starts the take on the next 1. Before, they cut to clicks and the take could start 1.25 beats after the press. Calling off the count leaves the drums on; Stop silences them.
- **Effects (`src/looper/EffectsPanel.tsx`)**: one key with a one-word name per preset; `Shift+1`-`8` picks one without the mouse. A preset you have adjusted stays outlined. The guitar and mic keys in the left rail choose the pedals; pressing the lit one folds them away (the separate FX button is gone).
- **Tracks (`src/looper/TrackLane.tsx`)**: opening a track's sound shows all of it at once.
- Dead rules removed from `src/looper/looper.css`. Effect sounds, existing shortcuts and saved loops are unchanged.
- **Verified:** `make check`; Chromium at 1280, 1100, 820 and 390 px with a synthetic guitar as microphone (record, overdub, new part, both pedal boards, setup, library; knob drag, arrow key, double-click). Drum hits and count clicks logged while pressing Record at four points in the bar: no gap in the drums, a counted bar each time (its first click is skipped if the press lands just after the 1). **Not verified:** a touch screen, Safari or Firefox.

## Looper: rebuilt guitar effects, stereo loops (2026-12-22)

- **One set of effects (`src/looper/fxBlocks.ts`, `src/looper/layerFx.ts`)**: the live board, loop tracks and both WAV exports build from the same stages; before, four copies differed (the chained-song export had no chorus, ping-pong or radio filter). Native Web Audio only: levels are followed inside the graph, so the wah and compressor are sample-accurate and render offline as heard.
- **Stereo loops**: Print FX used to render to mono, so chorus, ping-pong and reverb lost their width on playback. Tone (compressor, wah, amp, EQ, tremolo, phaser) is still baked in; chorus, echo and reverb become the track's own effects (`printedTrackFx`) and stay editable. A printed phaser is mono. The 4 ms drive delay is taken back out of printed takes.
- **Stages, measured on a synthetic DI guitar in Chromium, before and after**:
  - Compressor: no lookahead (was 6 ms), +1.4 dB louder at 42% (was +7.6), and rests get quieter instead of up to 20 dB noisier. At full amount it still lifts hiss by 14 dB.
  - Amp: input stage, coupling filters and output stage, minimum-phase 1x12 and 4x12 speakers. The amp now runs without drive too: `Amp: 1x12 | 4x12 | No amp`, using the stored `drive.cab`. Each voice is level-matched across its gain range (`levelDb`, measured).
  - Chorus: 5-20 cents of bend at any speed (was 74 at the default, up to 300).
  - Echo: every repeat is quieter than the last (above ~60% feedback they used to grow).
  - Phaser sweeps evenly in pitch with left and right a quarter turn apart; wah is driven by the pick, not by screen refresh; switching a pedal crossfades.
  - Reverbs: plate and hall fade per frequency band; the spring is a dispersive two-spring tank (`src/looper/irSynth.ts`). One wet law, `reverbWetGain`, everywhere.
  - Presets retuned: 3-8 dB above a dry guitar (were 5-24) and clear of the safety limiter.
- **Compatibility**: printed loops keep their baked sound. Tracks that use their own effects will sound different.
- **Verified:** `make check`; offline measurements above; Chromium run with a synthetic guitar as microphone (all presets, every pedal toggled live, record, track effects, WAV export). **Not verified:** by ear, on a real guitar or interface, or in Safari/Firefox. Vocal board effects are unchanged and still print in mono.

## Looper: takes you can trust, one-row tracks (2026-12-22)

- **No lost takes (`src/looper/useLooper.ts`, `src/looper/parts.ts`)**:
  - `Lock` / Space during an overdub keeps it whatever the bar setting. With a fixed length it used to cancel the take. A second tap while a take is finishing is ignored; Stop (`S`) still cancels.
  - A removed track or part can be brought back with `Restore` (`R`), in its place, with its mix. The last 8 removals are kept in memory until the loop is cleared or another one is loaded; a new first take drops those it makes unusable. `restoredPartBars` picks the length at which every track repeats whole.
  - `Clear` finishes a pending auto-save first, and auto-resume survives StrictMode's double mount on the dev server.
- **Page (`src/looper/LooperRoom.tsx`, `src/looper/looper.css`)**:
  - Each track is one row (name, wave, level, mute, solo, sound); tone, pan, timing and FX open from its sound button.
  - Shortcuts keep working after a slider is dragged. A fixed-length first take now labels its Space action `Cancel`. The current part is renamed in the transport card; repeats, chain drums and delete appear on parts once there are two.
  - The right column no longer changes width with the transport state, tracks and FX fit a phone screen, and the turret icons draw at full size.
- **Header (`src/shell.css`)**: the compact topbar starts at 1540 px, because eleven labelled tabs overlapped the brand and settings below that.
- **Verified:** `make check`, plus a Chromium run with a synthetic microphone: record, two locked overdubs, delete, undo, restore, reload, clear, at 390, 820, 1100, 1280 and 1440 px. **Runtime-unverified:** a real guitar, interface or pickup switch, and Safari/Firefox.

## Compact single-screen Guitar-first Looper hardware deck (2026-12-21)

- **Single-screen Sternenherz-inspired hardware layout (`src/looper/LooperRoom.tsx`, `src/looper/looper.css`)**:
  - Consolidated the top strip into one compact row holding `⚙` Setup, 1-click **`▶ Drums` (`D`)** + style + volume, BPM/Tap/meter, **`Dyn 1 2 4 8 12 16`** bar-length pads, **`Library` (`L`)**, and **`WAV`**.
  - Added a slim left vertical I/O rail (`MON` 1-click Live toggle + volume slider, **`GTR`**, **`VOC`**, and `FX` collapse toggle) and docked the iconic circular phase dial, Beat LEDs, compact footswitches (`■`, `Rec Space`, `↶`, `×`), and **`PARTS`** launcher in a dedicated right turret.
  - Opened **Guitar Effects ONLY** by default right in the center workbench (1-row presets + compact 4×2 stompbox grid + 1-line `EQ` + 1-click `Hear FX` when monitor is off), keeping Vocal Effects one click away (`VOC` / `Vocal` tab) and tucking infrequent I/O, pickup-switch, fine monitor gain/mix/pan, and sync calibration controls neatly into the `⚙` Setup drawer.
- **Verified:** `make check` (`60/60` suites, `696/696` tests), `npm run build:quiet`, and live browser inspection at desktop (`1280×900`, entire deck fits above the fold at ~630 px height) and mobile (`390×844`, clean 1-column stack) with 0 console errors. **Runtime-unverified:** physical guitar/mic live audio playback.

## Local Loop Library with auto-save, auto-resume & hardware management drawer (2026-12-21)

- **Hybrid local-first Loop Library storage (`src/looper/library.ts`)**:
  - Added durable local loop persistence matching Piekey's storage split: lightweight `LoopSessionSummary[]` index (`guitar-looper-library-index-v1`) and active session pointer (`guitar-looper-active-session-v1`) live in `localStorage` for instant 0 ms library listing without risking `localStorage`'s ~5 MB quota, while full multi-part sessions and compact 16-bit PCM lossless native base blocks (`nativeRawBuffer` at `nativeBars`) live in IndexedDB (`guitar-looper-v1`, object stores `sessions` + `audio`) with automatic orphaned-track cleanup, sample-rate resampling (`resampleLoopBuffer`), metadata-only star/rename updates (never touching PCM audio), and graceful in-memory fallback.
- **Seamless auto-save, cold auto-resume & non-destructive session workflow (`src/looper/useLooper.ts`)**:
  - Auto-resumes the last active saved loop on mount directly into `"stopped"` state (zero autoplay blast; restores BPM, meter, groove style/gain, all Song Parts, Chain mode, tracks, per-track FX/autotune/pocket, and lossless `nativeBars` for `Restore Xb` / `Undo`), lazily syncing audio buffers into `LooperAudioEngine` on first Play or WAV export and guarding against clobbering fresh recordings if the player starts immediately.
  - Auto-saves active sessions (~450 ms debounce with dirty-layer PCM tracking so mix/FX/part edits skip audio re-encoding, plus synchronous flush on close/unmount); `Clear` and `+ New Loop` cleanly detach into a fresh workspace without destroying saved loops in the Library.
- **Hardware Loop Library drawer UI (`src/looper/LooperRoom.tsx`, `src/looper/looper.css`)**:
  - Added the `Library · N` button (with live save-status LED dot) to the top studio rail (shortcut `L`, closes on `Escape`), clickable active-session name chip above tracks, and the dark-anodized `LOOP LIBRARY` drawer with editable active title, live save badge (`Saved`/`Saving…`), search, `All | ★` filter, `+ New Loop`, `Save Copy`, and 2-column saved loop cards supporting star/pin (`★`), 1-click `Load`, inline `Rename`, `Copy`, and inline-confirmed `Delete? Yes / No`.
- **Verified:** `make check` (including new `fake-indexeddb` cold-restart persistence and mounted `LooperRoom` auto-resume/management tests in `src/__tests__/looper.test.tsx`), `npm run build:quiet`, and live browser inspection of the Looper console & Loop Library drawer with 0 console errors. **Runtime-unverified:** recording live microphone/interface audio into real browser IndexedDB across a browser restart.

## Looper 3-bay hardware console, independent drums, multi-part Song Sections, lossless base blocks & unity FX gain staging (2026-12-20)

- **Unity-matched loop gain staging & calibrated FX DSP (`src/looper/dsp.ts`, `src/looper/fxDsp.ts`, `src/looper/pedalboard.ts`, `src/looper/vocalboard.ts`, `src/looper/engine.ts`, `src/looper/presets.ts`, `src/looper/useLooper.ts`)**:
  - Eliminated saved-loop distortion (+17 dB accidental gain stack): replaced the pre-FX `3.5×` `conditionLoopTake` boost with unity-gain `cleanRawLoopTake` matching live monitor `inputGainDb` + linear `blendDryWet` respecting `fxMix`, and trimmed `LooperAudioEngine.masterGain` to `-6 dB` (`0.50`) with smooth multi-track headroom scaling so 1 layer matches `LiveGuitarRig` 1:1 without hitting Tone's `+6 dB` makeup / brickwall limiter.
  - Fixed the Overdrive double-multiplication gain explosion (+20 to +49 dB clipping): recalibrated `makeAmpDriveCurve` and `makeVocalWarmthCurve` to realistic zero-centered guitar/mic saturation headroom (`0.25–0.38`) at unity loudness, and removed accidental overdrive from clean presets (`Clean Studio`, `Phaser Swirl`, `Studio Clean`, `Surf Spring`, `Lush Stereo`, `Tape Echo`, `Dreamy Hall`).
  - Made every non-drive Guitar & Vocal FX stage immediately audible and expressive: rebuilt Phaser as a 4-stage unison resonant allpass chain with regenerative feedback (`1.5 ms` feedback delay), upgraded Auto-Wah to a quacky resonant bandpass Mu-Tron filter with hybrid peak/RMS envelope tracking, boosted Reverb wet return (`2.35×`) with dynamic dry-bus dipping at high mix, deepened stereo Chorus & optical Tremolo (`0.49` depth), brightened Delay (`4.4 kHz` LPF, `1.12×` wet), and lowered Compressor thresholds (`-14..-40 dB`) for real DI guitar levels.
- **Independent Drum Groove Jam Mode (`src/looper/engine.ts`, `src/looper/presets.ts`, `src/looper/useLooper.ts`)**:
  - Added `startGrooveJam`, live `updateJamTempo`, `nextBarBoundary`, `attachToRunningGroove`, and persisted `grooveGain` (`guitar-looper-groove-gain`) so players can start drums (`D`), noodle freely with live BPM/style/volume controls before recording, and punch directly onto Beat 1 seamlessly without restarting the beat.
- **Multi-Section Song Parts & lossless base-block retention (`src/looper/parts.ts`, `src/looper/engine.ts`, `src/looper/useLooper.ts`)**:
  - Added `SongPart` sections (`Part A Verse`, `Part B Chorus`, `Part C Bridge`...) with independent chords, layers, and bar lengths, sample-accurate Beat 1 live part switching (`swapToPartAtBoundary`, preserving drum phase), one-click `+ New Part` (`N`) live transition straight into recording the next section on Beat 1, automatic `Chain A→B` sequential song playback with per-part repeats & drums toggle, and chained multi-part stereo WAV export (`exportPartsWavWithFx` / `exportPartsWavPcm`).
  - Added lossless base-block retention (`nativeBars`, `nativeRawBuffer`, `tileNativeBlock`, `requiredPartBars`): every track preserves its original recorded bar block even when tiled across `×2`/`×4` expansions, so undoing or deleting an accidental long overdub automatically restores the loop back to its original bar length with zero beat jump, and manual `×2 Bars` can be cleanly undone (`U`) or reverted (`Restore Xb`).
- **3-bay hardware studio console UI (`src/looper/LooperRoom.tsx`, `src/looper/looper.css`)**:
  - Rebuilt the looper face as a cohesive 3-bay console (`DRUMS` | `TRANSPORT` | `SONG PARTS`) under a compact top utility strip with inline `MON` (`Off | Live | Rec`) + quick volume slider, moving the collapsible `Monitor & FX` studio directly below the 3-bay console.
- **Verified:** `make check` (20/20 looper tests + full repository suite), `npm run build:quiet`, and live browser inspection at desktop (`1280×900`) and mobile (`390×844`) with 0 console errors. **Runtime-unverified:** physical guitar/vocal microphone audio quality and real-interface headphone playback.

## Looper control-panel overhaul, fixed live monitor & upgraded Guitar/Vocal FX studio (2026-12-20)

- **Studio-grade shared DSP (`src/looper/fxDsp.ts`)**:
  - Added deterministic multi-mode stereo convolution reverb IRs (`Room`, `Plate`, `Spring`, `Hall`), short ~21 ms synthesized guitar speaker cabinet IRs (`1×12` open-back combo and `4×12` closed-back stack), 4×-oversampled multi-stage amp saturation curves (`Warm`, `OD`, `Crunch`, `Fuzz`) with post-shaper DC blocking, analog tube mic-preamp warmth, magnetic tape saturation, and a transparent soft-knee safety limiter (1:1 linear below 0.76).
- **Fixed low-latency headphone monitor & dedicated Vocal Effects rig (`src/looper/pedalboard.ts`, `src/looper/vocalboard.ts`, `src/looper/useLooper.ts`)**:
  - Fixed `LiveGuitarRig` race conditions and dropouts: wired the full AudioContext routing graph synchronously before async `setSinkId`/`resume`, added user-gesture wake recovery and runtime state reporting (`off`/`standby`/`suspended`/`active`), moved headphone monitor volume/gain/mix/pan to dedicated `MonitorSettings` (`guitar-looper-monitor-v1`, decoupled from printed track levels), switched all monitor & FX knob drags to click-free `AudioParam.setTargetAtTime` updates (zero AudioNode teardown), made channel routing mono-safe on 1-channel mics with Auto channel-follow on stereo interfaces, synced output device selection with `useOutputs`, and fixed built-in mic confirmation so user-enabled monitoring stays live after mic initialization.
  - Added dedicated `VocalBoardState` (`guitar-looper-vocalboard-v1`, 6 studio presets, live + offline print): plosive cut, envelope noise gate, 4-band tone & de-esser (Warmth, Presence, Air, De-Ess), LA-2A style optical compressor, formant-preserving Pitch/Autotune carry-over to recorded vocal takes, stereo Haas/micro-pitch Doubler, tube preamp & radio filter, Slap/tempo Ping-Pong Echo, and pre-delayed Plate/Room/Spring/Hall reverb.
  - Upgraded guitar stompboxes (4×-oversampled Drive + real speaker cab IR, fat lowpass Auto-Wah, mono-compatible 6-stage stereo Phaser, quadrature dual-voice stereo Chorus, optical Tremolo, saturated Tape / Ping-Pong Delay, multi-mode stereo Reverb).
- **Upgraded per-track FX engine & hardware control-panel UI (`src/looper/engine.ts`, `src/looper/presets.ts`, `src/looper/LooperRoom.tsx`, `src/looper/looper.css`)**:
  - Upgraded `LooperAudioEngine` per-track playback and `exportMixWavWithFx` with shared multi-mode stereo reverb sends, speaker cab IR on drive, Vocal Air/De-Ess, stereo Chorus/Doubler, and Tape/Ping-Pong Delay, plus guarded AudioWorklet re-registration against HMR/remount errors.
  - Rebuilt `LooperRoom` as a compact, dark-anodized hardware control panel (scoped under `.looper-room` so `.ss button` and global `input`/`select` rules never strip button caps or box range sliders) with illuminated fader tracks, live IN/OUT VU meters, a 4-fader Monitor console, dedicated **Guitar Effects** (4×2 grid) and **Vocal Effects** (3×2 grid) racks, and split Guitar/Vocal FX inside each recorded track.
- **Verified:** `make check` (including expanded `src/__tests__/looper.test.tsx`), `npm run build:quiet`, and live browser inspection at desktop and mobile viewports (0 console errors). **Runtime-unverified:** physical guitar/vocal microphone audio quality and real-interface headphone latency.

## Acoustic string detection via inharmonicity & per-guitar timbre calibration (2026-12-15)

- **Mono-signal acoustic string detector (`src/listen/stringDetect.ts`)**:
  - Added high-resolution zero-padded Blackman-windowed FFT harmonic tracking (`extractHarmonicSignature`) with Theil-Sen + Huber IRLS regression over $(k^2, (f_k/k)^2)$ to measure per-note string inharmonicity ($\beta$) and upper-to-lower harmonic brightness (`hiLoDb`), resisting acoustic body resonances and sympathetic partials.
  - Built physics-based per-string prediction ($\beta(s, n) = \beta_0(s) \cdot 2^{n \cdot \gamma / 6}$ plus fret damping roll-off), posterior scoring over valid `(string, fret)` candidates (`classifyString`), and a multi-frame sustain aggregator (`createStringTracker`) that skips noisy pick impact and locks onto the true string during the 25–260 ms golden sustain window.
- **Per-guitar calibration & live verification UI (`src/listen/calibration.ts`, `src/components/Calibrate.tsx`, `src/song/song.css`)**:
  - Automatically measures each open string's $\beta_0(s)$ and brightness baseline during the existing 6-string calibration flow (adapting to wound-G acoustic vs plain-G electric gauges) and stores `stringModel` on the local calibration `Profile`.
  - Added a live **Check string detection** mode inside `Calibrate` so players can pluck unisons across strings (e.g. E4 on e·0 / B·5 / G·9 / D·14) and inspect live string posteriors, confidence, and measured $\beta$.
- **Hybrid Bayesian fusion in Free Play & Practice Coach (`src/song/liveFretboard.ts`, `src/song/useFreePlay.ts`, `src/components/FreeFretboard.tsx`, `src/song/freeplay-room.css`, `src/components/coach/shared.ts`, `src/components/coach/stages.tsx`, `src/song/useSession.ts`, `src/listen/virtualGuitar.ts`)**:
  - Fused acoustic string posteriors into `resolveLiveSpot` / `stepLiveBoard` and added in-place sustain refinement (`refineLiveSpot`) so Free Play's live fretboard locks onto the actual string plucked (with a `heard <string>·<fret>` badge) while gracefully falling back to hand-window continuity on fast or noisy notes.
  - Wired acoustic string tracking into Practice Coach wrong-note `ghostSpot` placement (`useSession.heardString`) and added optional physical string synthesis (`playOnString`) to `virtualGuitar`.
- **Verified:** `make check` (including new `src/__tests__/string-detect.test.ts`) and `npm run build:quiet`. **Runtime-unverified:** live acoustic/electric guitar accuracy across different pick positions and gauges (verifiable directly via Calibration → Check string detection).

## Free Play "Drift": live fretboard, automatic attribution, Practice Mode bridge & Kokoro whispers (2026-12-13)

- **Kokoro-82M whisper voice sprite (`public/audio/whispers.mp3`, `src/audio/whisper.ts`, `src/song/cues.ts`)**:
  - Synthesized 26 breathy, close-mic whisper clips (all 17 chromatic note spellings, harmonic resolution degrees, and subtle flow cues) with Kokoro-82M (`af_nicole`), packed into one compact lazy-loaded MP3 sprite routed through Web Audio with alternating subtle pan and studio room air.
  - Upgraded `cues.ts` `say()` to speak single note names through Kokoro whispers instead of `window.speechSynthesis`, and added key-aware acoustic overtone `shimmer()`.
- **Multi-exercise recognition, attribution & automatic chapter recording (`src/song/freeSession.ts`, `src/sync/model.ts`, `src/sync/merge.ts`)**:
  - Added real-time detection for chromatic spiders (`tech:spider:1234/4321/1324/1423`), string skipping (`tech:skip:adjacent/octave`), position shifting (`tech:shift:connect`), chord-tone enclosures (`tech:enclose:core`), saved custom exercises, chord progression loops, and scales with CAGED shapes and rhythm tiers.
  - Built `createEpisodeTracker` to automatically segment and seal each distinct exercise chapter into a synced, validated journal (`guitar-freeplay-log-v1`) with per-zone neck distribution, tempo, pocket tightness, spread, and alignment, while keeping `guitar-freeplay` mirrored.
- **Live Mind-Hand-Ear fretboard & variable-ratio micro-rewards (`src/song/liveFretboard.ts`, `src/components/FreeFretboard.tsx`, `src/song/reward.ts`)**:
  - Added stateful hand-window tracking with hysteresis, CAGED shape matching, one-tap fret/shape pinning, scale constellation glow, beat-breathing hand window, luminous wind-ribbon motion trail across exact strings, and floating whisper halos over landing frets.
  - Built `reward.ts` for tasteful variable-ratio phrase-landing Kokoro whispers and pocket-milestone blooms wired into Living Pool `bloom` events.
- **Skill Tree, Practice Mode & Progress integration (`src/song/freeAnalysis.ts`, `src/song/tree.ts`, `src/overview/map.ts`, `src/overview/homeTree.ts`, `src/song/planner.ts`, `src/components/SongCoach.tsx`, `src/overview/dashboard.ts`, `src/components/ProgressView.tsx`, `src/overview/progress.css`)**:
  - Free Play episodes now attribute graduated fill & tempo onto Home tree scale branches and foundation nodes, count toward Progress's 12-week heatmap & streaks, display a dedicated **Free Play · Drift Analysis** card, and feed `planBlocks`/`planCurriculum` (skipping redundant warm-ups already played cleanly today and pulling Free Play trouble spots / next rungs into Focus).
- **Redesigned Free Play room (`src/song/useFreePlay.ts`, `src/components/FreePlay.tsx`, `src/song/freeplay-room.css`)**:
  - Placed `FreeFretboard` as the centerpiece above a direct toggleable metronome bar (Click On/Off, Follows/Steady/Off, BPM `−4`/`+4`, Tap Tempo, Band, Whisper, keyboard shortcuts), captured chapter pills, toggleable Score strip, and expandable in-room Drift Analysis drawer.
- **Verified:** `make check` (including new `src/__tests__/freeplay-drift.test.ts`), `npm run build:quiet`, and live browser preview with `?virtual-guitar`. **Runtime-unverified:** physical guitar microphone input and real-speaker Kokoro whisper balance.

## Wireless phone microphone via QR + WebRTC (2026-12-10)

- **WebRTC phone microphone transport (`src/listen/remoteMic.ts`)**:
  - Added ephemeral PeerJS signaling + STUN/TURN WebRTC audio streaming so a phone (e.g. iPhone) can serve as a wireless acoustic guitar microphone for the laptop browser without macOS Continuity Camera.
  - Secures pairing with a 256-bit secret kept strictly in the URL fragment (`#mic=...`), rejects `localhost` and non-HTTPS phone URLs, runs a mutual HMAC-SHA256 handshake over the control DataChannel before accepting a single-use call token, tunes Opus SDP for acoustic guitar (`usedtx=0`, `maxaveragebitrate=128000`, `minptime=10`, `a=ptime:10`), configures low-latency WebRTC receiver hints, and reports live ICE route (`Local Wi-Fi` / `Direct (STUN)` / `Relayed (TURN)`) and RTT.
- **Shared input integration (`src/listen/useInput.ts`)**:
  - Wired the incoming remote `MediaStream` into the existing shared `AudioContext`, high-pass filter, `AnalyserNode`, `AttackWorklet`, and `input.stream()` pipeline (including a muted `<audio>` sink to keep Chromium's WebRTC audio pull graph active without speaker feedback), with its own `InputSetup` (`remote-mic`) so calibration and latency compensation stay separate from hardware interfaces.
  - Preserves a primed `AudioContext` across QR scanning, never silently falls back to the laptop mic on disconnect, and allows seamless phone-side reconnection after mobile interruptions.
- **Setup & phone sender UI (`src/components/RemoteMicModal.tsx`, `src/components/RemoteMicControl.tsx`, `src/components/RemoteMicSender.tsx`, `src/listen/remote-mic.css`, `src/components/coach/Drawer.tsx`, `src/components/InputBar.tsx`, `src/components/coach/Ready.tsx`, `src/components/Glyph.tsx`, `src/App.tsx`)**:
  - Added Phone microphone QR setup in the Settings drawer Listening section and `InputBar` across tools/rooms, plus a dedicated lightweight mobile sender view on `#mic=...` with raw `getUserMedia` capture, live volume ring, Screen Wake Lock, mute toggle, and reconnect recovery.
- **Verified:** `make check` (including new `src/__tests__/remote-mic.test.tsx`) and `npm run build:quiet`. **Runtime-unverified:** physical iPhone Safari → laptop WebRTC audio stream, Wi-Fi latency/jitter, and acoustic guitar pitch/attack detection over the wireless link.

## SingStar-style vocal pitch mode (2026-12-09)

- **Vocal pitch & scoring engine (`src/sing/vocalPitch.ts`, `src/sing/phrases.ts`, `src/sing/scoring.ts`, `src/sing/history.ts`, `src/sing/backingAudio.ts`)**:
  - Added voice-tuned NSDF pitch detection (`70–1200 Hz`, ignoring guitar calibration profiles) with 3-frame median smoothing, octave-glitch suppression, adjustable noise gate (`Sensitive`/`Normal`/`Tight`), and per-channel selection (`Auto` / `Ch 1` / `Ch 2`) for 2-input audio interfaces like the Focusrite Scarlett 2i2.
  - Built automatic vocal `<part>` detection (`findVocalPartId`), key/octave transposition with synthesized fallback guitar comping and root bass, lyrical phrase segmentation, and a 10,000-point continuous SingStar scorer (`Relaxed`/`Standard`/`Strict`, optional octave-free matching, per-note fill, phrase streak multipliers `×1`–`×4`, intonation cents bias/stability diagnostics, weakest-phrase reporting, and `guitar-sing-v1` high-score history).
  - Added optional beat-synced external backing audio playback (`.mp3`/`.wav`/`.m4a`/`.ogg`/`.flac`) with millisecond sync offset and volume controls.
- **SingStar highway & room UI (`src/sing/PitchHighway.tsx`, `src/sing/useSing.ts`, `src/sing/SingRoom.tsx`, `src/sing/sing.css`)**:
  - Implemented a high-DPI 60fps canvas pitch-bar highway driven by `usePlayback`'s heard beat clock, featuring adaptive pitch framing, glowing fill bars, live vocal pitch ribbon + directional flat/sharp cues, live cents alignment gauge, dual-channel 2i2 meters, synchronized syllable lyrics, clickable section/phrase loop map, direct `.gp`/MusicXML drag-and-drop import, intro skip, and post-song summary with one-click weak-phrase looping.
- **GP/MusicXML lyric precision & shell wiring (`src/tunes/guitarpro.ts`, `src/core/contract.ts`, `src/tunes/musicxml.ts`, `src/tunes/order.ts`, `src/listen/useInput.ts`, `src/App.tsx`, `src/components/SongCoach.tsx`, `src/components/TuneView.tsx`, `src/components/Glyph.tsx`, `src/components/AbyssalWater.tsx`, `src/song/resume.ts`, `scripts/generate-repo-map.mjs`)**:
  - Preserved consecutive-space melisma beats in Guitar Pro `<Lyrics>` tokenization and carried per-note `lyric` onto `ReadingNote` and `Target`.
  - Exposed raw per-channel buffers/RMS (`channels`, `channelRms`) on `InputFrame` for channel locking without affecting existing guitar listeners.
  - Added **Sing** to the topbar tool rail, `SongCoach` surfaces, and `TuneView` song header.
- **Verified:** `make check` (including `src/__tests__/sing.test.tsx` and `guitarpro.test.ts`) and `npm run build:quiet`. **Runtime-unverified:** physical 2i2 microphone input, live singing pitch tracking, and real-time audio/backing balance.

## Recording Studio with M4A/WAV export & multi-track foundation (2026-12-08)

- **Multi-track recording studio (`src/studio/model.ts`, `src/studio/storage.ts`, `src/studio/engine.ts`, `src/studio/encode.ts`, `src/studio/useStudio.ts`, `src/studio/StudioRoom.tsx`, `src/studio/studio.css`)**:
  - Added a dedicated **Record** (`StudioRoom` / `StudioView`) surface in the topbar tool rail beside Looper and inside `SongCoach`'s practice boundary, sharing Piekey's microphone/audio-interface stream and `AudioContext`.
  - Captures uncompressed PCM via an `AudioWorklet` (`piekey-studio-capture` with `ScriptProcessorNode` fallback) that automatically detects the active channel on 2-input audio interfaces (with `Auto` / `Input 1` / `Input 2` / `Mix 1+2` override), live input level/clip metering, scrolling live waveform, optional headphone-only click & 1-bar count-in, and optional direct monitoring.
  - Persists projects locally in IndexedDB (`guitar-studio-v1`) as multi-track projects (metadata + cached waveform peaks + per-track 16-bit PCM) with in-memory rescue fallback on storage error, inline renaming, non-destructive trim bounds, per-track tone presets (`Raw`/`Clean`/`Warm`/`Bright`/`Room`), volume, pan, mute/solo, latency-compensated overdubbing, and external audio-file import.
  - Built an offline mixdown renderer (with optional `-1 dBFS` auto-leveling & soft-limiting for phone speakers) plus a zero-dependency fast-start ISO BMFF `.m4a` (AAC-LC via WebCodecs `AudioEncoder`) exporter for compact Discord/iOS/Android inline playback (~1 MB/min), lossless 16-bit `.wav` export, and Web Share API file sharing where supported.
- **Shell & room wiring (`src/App.tsx`, `src/components/SongCoach.tsx`, `src/components/coach/shared.ts`, `src/components/coach/Ready.tsx`, `src/components/AbyssalWater.tsx`, `src/song/resume.ts`, `scripts/generate-repo-map.mjs`)**:
  - Wired `"studio"` across `ShellTool`, `RoomSurface`, `RoomRequest`, `RoomTool`, `WaterScene`, persisted room state, and repo-map navigation.
- **Verified:** `make check` (including new `src/__tests__/studio.test.tsx` covering model/mixdown/WAV/M4A muxer/IndexedDB/mounted `StudioRoom`), `npm run build:quiet`, and macOS CoreAudio `afinfo`/`afconvert` binary validation of fast-start `.m4a` output (`m4af`, `optimized`, clean round-trip decode). **Runtime-unverified:** live guitar microphone/interface recording, WebCodecs `AudioEncoder` in a physical browser, and uploading to Discord/iOS/Android.

## Prevent 1-note / thin standalone lessons & fix chord accidental spacing (2026-12-06)

- **Lesson chunking floor (`src/tunes/learn.ts`, `src/song/deck.ts`)**:
  - Enforced `MIN_UNIT_NOTES` (`5`) in `buildPlan`: isolated 1-note resolving bars (such as a 1-bar `2.` second ending holding a single tonic note) are never emitted as standalone `Learn bar X` cards, while remaining included inside the section-in-time pass and whole tune.
  - Multi-note thin 2nd endings (`2–4` notes) isolated after a repeat borrow 1–2 lead-in bars from the same section so the player practices entering the ending as a real phrase; lone 1-bar leftover tails in `deck.ts` section chunks absorb into the preceding chunk, and `lineCard` requires at least 3 notes.
- **Chord symbol spacing (`src/components/Score.tsx`)**:
  - Updated `measureChordText` to use `Math.max(m.width, m.actualBoundingBoxRight)` (avoiding italic overhang collisions and stale pre-webfont cache entries) and nudged `♭`/`♯` glyph offsets (`dx: 2.5`) so chords like `B♭m7` and `A♭7` never overlap.
- **Verified:** `make check` (including 1-note and 3-note 2nd-ending regression tests in `src/__tests__/song.test.ts`), `npm run --silent build:quiet`.

## Key-consistent song exercises & context-aware enharmonic spelling (2026-12-06)

- **Context-aware enharmonic spelling (`src/song/harmony.ts`, `src/song/notation.ts`, `src/song/staffShadow.ts`, `src/components/coach/shared.ts`, `src/components/coach/stages.tsx`, `src/components/coach/marks.tsx`)**:
  - Added `spellInChord` / `spellForContext` and upgraded `spellIn` so chord tones spell from their chord root (`A♭`/`E♭` on `Fm7`, `C♯` on `A7`, `B♭`/`A♭` on `B♭7`, `G♭` on `Cm7♭5`) and minor leading tones spell as raised 7ths (`C♯` in D minor, `F♯` in G minor) instead of falling back to mismatched flat/sharp tables.
  - Added `nameOfVexKey` so `wantName` labels under missed notes and spot cards always match the exact enharmonic spelling printed on the staff (eliminating contradictions like `A♭` printed under `G♯` or `B♭` under `A♯`).
  - Updated `analyzeWrongNote` to accept contextual `playedSpelling` so coral ghost noteheads, `MistakeFlash` micro-staves, and `"Played ..."` labels agree enharmonically.
- **Song-wide key consistency & unset-key normalization (`src/song/harmony.ts`, `src/song/deck.ts`, `src/tunes/guitarpro.ts`, `src/tunes/musicxml.ts`, `src/components/coach/stages.tsx`)**:
  - Fixed `analyze()` on chordless songs to infer `home` from `sheet.keySignature` and melody notes (via `inferKeyFromNotes`) rather than hardcoding C major, populated fallback `homeScale` context on melody/reading cards, and used circle-of-fifths-preserving `relativeKey` on `read:known:*` cards.
  - Updated `LineStage` (and `StringStage` / `ScoreShadows` / `MistakeFlash`) so scale, cadence, ear, foundation, and unset-C cards engrave in the exercise's actual key signature instead of clashing with an unset or mismatched `sheet.keySignature`.
  - Extended Guitar Pro import and `parseMusicXml` to infer the true key and respell sharp-only notes cleanly when a file left its header at unset default 0-accidental C major (with or without chords), fixing already-imported library tunes on load too.
- **Verified:** `make check` (new tests in `song.test.ts`, `musicxml.test.ts`, `guitarpro.test.ts`, `staff-shadow.test.ts`; full Vitest suite, typecheck, map-check, cycle check, hooks lint) and `npm run --silent build:quiet`.

## Crisp dark-mode score engraving, visible ledger lines & larger default score size (2026-12-06)

- **Staff lines, ledger lines & unstroked noteheads (`src/components/Score.tsx`, `src/components/ScoreFlow.tsx`, `src/practice.css`, `src/song/score-flow.css`, `src/song/song.css`)**:
  - Raised staff-line contrast and thickness (`rgba(..., 0.56)` at `1.25px`, barlines `0.72`) and added a subtle `.score-staff-band` / `.flow-staff-band` strip behind the 5-line grid over calmer, deeper score backdrops so line-vs-space positions stand out immediately on dark themes.
  - Set VexFlow's `defaultLedgerLineStyle` and CSS ledger-line styling (`rgba(214, 236, 224, 0.78)` at `1.45px`) so off-staff guitar notes no longer inherit VexFlow's near-invisible `#444` ledger lines.
  - Stopped applying `stroke` to filled notehead/accidental/flag glyphs (`stroke: none` on `:not([fill="none"])`, keeping strokes only on `.vf-stem` and ledger lines) so space notes stay cleanly separated between staff lines instead of bleeding over them.
- **Larger default score scale & consistent zoom controls (`src/song/scoreZoom.ts`, `src/components/coach/stages.tsx`, `src/components/SongCoach.tsx`, `src/components/coach/Drawer.tsx`, `src/components/TuneView.tsx`)**:
  - Raised default `SCALE` (`[1.1, 1.38, 1.65, 1.95]`), horizontal note breathing room (`MIN_GAP = 42` in `ScoreFlow`, `+15% + 22` min bar width in `Score`), and `ScoreFlow` vertical fit; wired `MelodyStage` to `useScoreZoom` + `useLineZoom` (previously stuck at `1.0x`) and `TuneView` to `1.25x`.
  - Added `− / +` zoom buttons on `LineStage` and `MelodyStage`, enabled `Z`/`X` shortcuts across all score cards, and added a **Score size** control (`wide / even / close / closest`) to the Settings drawer.
- **Verified:** `make check` (including new ledger-line and staff-band regression test in `src/__tests__/score.test.tsx`), `npm run build:quiet`, and live browser inspection of `MelodyStage` (`16.0px` staff spacing), `LineStage` (`14.5px` spacing, visible ledger lines with no `#444`), `ScoreFlow` (`--z: 1.38`, `13.8px` spacing), and Settings drawer (`?virtual-guitar`).

## Calmer accuracy-driven tempo flow, manual slow-down respect & prompt-free running bar (2026-12-06)

- **Tempo climb & order-vs-chaos tuning (`src/song/visit.ts`, `src/song/useSession.ts`, `src/song/leitner.ts`, `src/sync/model.ts`, `src/tunes/backup.ts`)**:
  - Calmed gap-rule climbs from 40% (capped at `+24 bpm` / `35%`) down to 20% strictly capped at `min(6 bpm, 10%)`; minor-error passes now hold tempo instead of climbing on mistakes, and any non-clean scored pass or automatic step-down requires consecutive clean passes (`2` balanced, `3` precision) before climbing again.
  - Added `manualTempo()` so lowering tempo by hand pulls the visit ceiling down and holds at the chosen speed until proven clean (`3` clean passes in balanced mode, `4` in precision) before nudging gently (`+2 bpm`), instead of snapping back toward a high ceiling on the first clean pass.
  - Absorbs brief stumbles while easing tempo down ~8% on sustained missed-note discomfort (`rough`/`falling` streak: `3` balanced / `2` precision / `4` stretch), while preserving hold-on-uneven-timing rules for tunes and untimed passes.
  - Added a synced **Target accuracy** slider (`settings.targetAccuracy`, `75%–98%`, default `90% balanced` with `82% stretch` / `90% balanced` / `95% precision` presets in `Drawer.tsx`) that sets the live clean threshold and tunes climb confirmation, ease-down sensitivity, and organic stretch bursts.
- **Prompt-free organic flow & footer layout fix (`src/components/coach/Running.tsx`, `src/components/coach/Drawer.tsx`, `src/components/SongCoach.tsx`, `src/song/coach-flow.css`)**:
  - Removed the intrusive mid-exercise `"Move on?"` (`Keep at it`) and `"push +10% for 30 s?"` (`Push +10%`) prompts and buttons; replaced the push prompt with automatic 2-pass organic stretch bursts (`+6–8%`, capped at `+8 bpm`, off in `≥94%` precision mode) when cruising cleanly at/above ceiling, returning safely if messy or banking the new tempo if both passes land cleanly.
  - Fixed `.ss-run .ss-foot` grid sizing and responsive stack breakpoint (`1220px`) plus `.ss-coach-row` centering so footer controls and the tempo/beat-meter cluster never collide or clip.
- **Duplicate section cards & smooth playback tempo transitions (`src/tunes/learn.ts`, `src/tunes/usePlayback.ts`)**:
  - Stopped `buildPlan` from emitting redundant `section` and `memory` cards for single-chunk sections (e.g. a 3-bar opening section no longer repeats the exact same 3 bars under Learn → A section in time → A section from memory).
  - Replaced the abrupt 84 bpm binary cutoff on slow-tempo shaker/hat subdivisions with a smooth gain taper (`slowFillGain`: 16ths/triplets fade over 60–84 bpm, 8th shaker over 72–104 bpm) and split lookahead scheduling cleanly on tempo-segment boundaries so speeding up never abruptly changes the beat or cuts percussion mid-bar.
- **Verified:** `make check` (`visit.test.ts`, `session-trust.test.tsx`, `song.test.ts`, full Vitest suite, typecheck, map freshness, cycle check, hooks lint) and `npm run build:quiet`. **Runtime-unverified:** live guitar playfeel and audio loop turnarounds in a real browser.

## Center-centric Ready HUD, directional visual tuner & multi-song curriculum fixes (2026-12-06)

- **Multi-song curriculum launch & planner (`src/App.tsx`, `src/components/OverviewView.tsx`, `src/components/PracticeRoom.tsx`, `src/components/SongCoach.tsx`, `src/components/TuneView.tsx`, `src/song/planner.ts`)**:
  - Added explicit `curriculum` launch intent so Curriculum → Practice (and Home's full-mix launch) always blends the active session set instead of being silently disabled by a prior solo-tune `settings.mix === false`.
  - Fixed `planCurriculum` so `frontier` skips cards already pulled into `carried` (preventing a song's block from collapsing to empty when its opening chunk carried over) and fills gentle prerequisite-free side work (`ear`/`reading`/`scales`/`fretboard`) on brand-new songs when nothing else is open.
  - Surfaced any active curriculum songs held out by `partDensity.thin` (`skipSongs`) directly on Ready with a one-click **Include** action that persists `thinOk: true`.
- **Directional visual tuner & center-centric Ready HUD (`src/tools/TuneCheck.tsx`, `src/components/coach/Ready.tsx`, `src/song/coach-flow.css`)**:
  - Upgraded `TuneCheck` with a precision horizontal pitch gauge (`↑ Up` / center lock zone / `Down ↓`) and per-string vertical pitch rails + animated directional chevrons so flat (`↑ Tune up`), sharp (`↓ Tune down`), and locked (`✓ In tune`) states read visually at a glance.
  - Restyled `Ready` into a ghostly 3-column center-centric HUD over the lagoon: listening orb and tuner dead center, up to 6 session preview cards on the left wing, direct-play & session controls on the right wing, multi-song `"Today’s session"` header with song chips (instead of showing only the lead song's title), and trimmed redundant instructional copy.
- **Verified:** `make check`, `npm run build:quiet`, new unit/UI tests in `composition.test.ts`, `coach-entry.test.tsx`, and `tune-check.test.tsx`, plus live headless browser visual inspection of the 1440×900 multi-song Ready HUD (`0` console errors). **Runtime-unverified:** live guitar microphone pitch sweeps through `TuneCheck` in a real browser and narrow-viewport responsive stacking after the final CSS specificity fix.

## Repository review fixes, cycle/hooks guards & SongCoach split (2026-12-06)

- **Structure & dead code (`src/components/SongCoach.tsx`, `src/components/coach/*`, `src/components/ChordSymbol.tsx`, `src/tunes/arrangement.ts`, `src/storage.ts`, `src/sync/journal.ts`, `src/main.tsx`)**:
  - Split `SongCoach.tsx` (~3,680 lines → ~1,200) by extracting `Ready`, `Running`, `stages`, `marks`, `Drawer`, and `shared` into `src/components/coach/`.
  - Removed unreachable legacy modules (`LearnView`, `useCoach`, `LeadSheet` view, `HoverDemo`, `audio/demo.ts`, `audio/exportMidi.ts`) and uninstalled unused `@tonejs/midi` (+ transitive `array-flatten`, `midi-file`) along with their entries in `notices/` and `THIRD_PARTY_NOTICES.md`.
  - Broke all runtime import cycles (`storage.ts` uses `setStorageChangeRecorder` registered by `sync/journal.ts`; `arrangementIdentity` moved to `tunes/arrangement.ts`) and added an AST-based `scripts/check-cycles.mjs` guard (`make cycles`) to `make check` and `.githooks/pre-commit`.
- **Hooks lint & bug fixes (`eslint.config.js`, `src/components/EarView.tsx`, `src/components/coach/Running.tsx`, `src/song/useSession.ts`)**:
  - Installed hooks-only ESLint (`eslint`, `eslint-plugin-react-hooks`, `@typescript-eslint/parser`) and wired `make lint-check` (errors only) into `make check`.
  - Fixed 5 real conditional-hook (`react-hooks/rules-of-hooks`) violations in `EarView.tsx` (`IntervalArena`, `ChordArena`, `NameArena`) and `coach/Running.tsx`, plus removed 1 unused `eslint-disable-line` directive in `useSession.ts`.
- **Virtual guitar, test kit & docs (`src/listen/virtualGuitar.ts`, `src/__tests__/kit/input.ts`, `src/__tests__/virtual-guitar.test.ts`, `docs/README.md`, `docs/CHANGELOG.md`, `docs/HANDOFF.md`, `docs/archive/`, `scripts/generate-repo-map.mjs`)**:
  - Added dev-only `?virtual-guitar` (`window.__virtualGuitar`, stripped from production builds via `import.meta.env.DEV`) with cancellable `sequence()` playback, plus shared test input doubles in `src/__tests__/kit/input.ts`.
  - Enforced per-folder navigation coverage in `scripts/generate-repo-map.mjs`, moved dated notes from `CURRENT_STATE.md` to `CHANGELOG.md`, added `docs/README.md`, and archived `PLAN.md`, `SOL_OPINION.md`, and `todo.md`.
- **Verified:** `make check` (typecheck, map freshness, AST import cycles, hooks lint errors, 54 test files / 630 tests), `make lint` (0 errors, 32 exhaustive-deps warnings), and `npm run build:quiet` natively on macOS. **Runtime-unverified:** real guitar/mic/audio output and physical phone behavior.

## Studio CC0 sample playback & expressive feel (2026-12-06)

- **Multi-sampled CC0 studio instrument bank (`public/audio/*.mp3`, `src/audio/spriteManifest.ts`, `src/audio/sampleBank.ts`, `src/audio/tone.ts`, `src/audio/voices.ts`)**:
  - Added 5 compact lazy-loaded MP3 sprites (**2.06 MB total**) compiled from public-domain **CC0 1.0 Universal** acoustic recordings (Meta Open Sound `meta-steel-guitar`, `meta-nylon-guitar`, `meta-piano`; FreePats `electric-bass-YR`; Versilian `VCSL` percussion), with full license texts and pinned provenance in [ASSETS.md](../ASSETS.md), [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md), and `notices/samples/CC0-1.0.txt`.
  - Runtime slicing (`sliceSpriteClip`) trims leading MP3 priming silence so onset timing stays sample-accurate across browsers; any note triggered before a sprite finishes decoding—or when **Synth** mode is selected—falls back seamlessly with zero latency to the built-in procedural DSP engine. `sw.js` caches `audio/*.mp3` on first fetch for offline playback.
  - Added device-local switchable **Guitar tone** (`guitar-audio-tone`: **Steel**, **Nylon**, **Jazz**, **Synth**) in `VolumePanel` (topbar popover & Practice Settings drawer) with live strummed chord preview.
- **Expressive phrasing, strum physics, string/fret warmth & acoustic groove (`src/audio/humanize.ts`, `src/audio/samples.ts`, `src/audio/pluck.ts`, `src/audio/context.ts`, `src/tunes/order.ts`, `src/tunes/usePlayback.ts`, `src/ear/engine.ts`, `src/song/cues.ts`, `src/song/useFreePlay.ts`, `src/audio/usePlayer.ts`, `src/audio/demo.ts`, `src/looper/engine.ts`)**:
  - Extended `OneShots` with per-voice `playbackRate`, micro-detune (`roundRobinDetune`), and dynamic low-pass filtering (`guitarFilterHz`) driven by velocity, selected guitar tone, and score `string`/`fret` position (`Target.string`, `Target.fret`).
  - Added metric phrasing dynamics (`melodyVelocity`, `beatAccent`), natural accelerating down/up guitar strums with stereo string imaging (`strumChord`), acoustic studio groove (`kick` on 1 & 3, wooden cross-stick `rim` on backbeats 2 & 4, round-robin closed hats, soft `shaker` subdivisions), and a 28 Hz subsonic HPF ahead of the master studio bus compressor/limiter.
- **Verified:** `make check` and `npm run build:quiet` (including `audio-synth.test.ts`, `volume.test.tsx`, `input-lifecycle.test.tsx`). **Runtime-unverified (owner ear-testing required):** live audible balance, tone switching feel, and browser MP3 decode/playback on headphones and laptop speakers.

## Off-guitar Ear interval trainer, felt piano & ghostly HUDs (2026-12-05)

- **Didactic interval training (`src/ear/intervals.ts`, `src/ear/useEarTrainer.ts`, `src/sync/model.ts`)**:
  - Added a 7-stage progressive interval curriculum starting with **Stage 1: Perfect intervals (`P4`, `P5`, `P8`) both ascending and descending**, then layering thirds (`m3`, `M3`), steps (`m2`, `M2`), tritone (`TT`), sixths (`m6`, `M6`), sevenths (`m7`, `M7`), and mixed melodic + harmonic dyads.
  - Tracks per-interval+direction mastery (`${id}:${dir}`) and directional mix-ups (`actual:dir>guess:dir`) inside `guitar-ear-v1` (`progress.intervals`), weighting weak directions more heavily, preventing back-to-back identical root pitches, keeping pitches in the clear `C3–E5` range, and offering 1-tap instant answers, audition-on-tap from the same root after reveal, harmonic dyad clues (`H`), and same-root A/B contrast playback (`▶ actual vs guess`).
  - Sync validation (`validEar` in `src/sync/model.ts`) and merge (`src/sync/merge.ts`) accept `"piano"`, `intervalDir`, and `progress.intervals` compatibly alongside Pop and Jazz chord tracks.
- **Listening audio (`src/audio/samples.ts`, `src/ear/engine.ts`)**:
  - Added stereo **Felt Grand Piano** (`renderPianoBuffer` / `pianoBuffer`) with triple-unison symmetric stereo detune, subtle piano string stiffness inharmonicity, soft wool-felt hammer onset, spruce soundboard EQ, and two-stage singing decay; selectable alongside Rhodes (`keys`) and Acoustic Guitar (`guitar`).
  - Extended `EarEngine` with `buildIntervalEvents`, `buildIntervalContrastEvents`, and `playNotes` featuring gentle damper-pedal overlap on melodic intervals, micro-rolled harmonic dyads, keyboard-mapped stereo panning, and shared wooden room ambience.
- **Ghostly center-stage Ear HUD & Live-Tile Curriculum HUD (`src/components/EarView.tsx`, `src/components/EarHub.tsx`, `src/ear/ear.css`, `src/components/CurriculumView.tsx`, `src/song/curriculum.css`, `src/shell.css`)**:
  - Replaced `EarView`'s 2-column card/sidebar layout with a transparent full-viewport HUD centered over `AbyssalWater`: luminous center Resonance Orb (Intervals) / floating chord slots (Chords & Songs), flanking left/right listening & telemetry wings, center-docked translucent answer tiles with per-tile mastery hairlines, and on-demand ghostly Path/Mastery tile grid & Settings overlays.
  - Redesigned `CurriculumView` from stacked text rows into an icon-forward live-tile Start-Menu HUD (Practice, Record, Ear & Triads live tiles across the top; translucent Songs, My Exercises, Scales & 4-color-coded Foundations tile clusters floating over the lagoon).
- **Verified:** `make check`, `npm run build:quiet`, extended `ear.test.ts` / `audio-synth.test.ts` / `sync.test.ts` / `platform.test.tsx`, and live browser inspection at `1440×900` across Curriculum HUD, Ear Intervals (live & reveal), HUD Map overlay, and Ear Chords with `0` console errors and clean clearance above `GuitarNav`. **Runtime-unverified:** audible listening balance of the felt grand piano on physical headphones/laptop speakers and portrait/mobile touch layouts.

## Session content, pacing & curriculum overhaul (2026-12-05)

Implemented [SESSION_CONTENT_PLAN.md](SESSION_CONTENT_PLAN.md) across session planning, visit tempo/exit rules, bar-by-bar mastery, search-based echo and notes-on-a-string drills, spider-family technique rotation, thin-part flagging, classical reading motifs, and sparse-bar notation fixes:

- **Visit engine & tempo (`src/song/visit.ts`, `src/song/useSession.ts`, `src/tunes/usePlayback.ts`, `src/components/SongCoach.tsx`)**:
  - New phrases start slow in time at **♩40** (own pace is fallback, not gate). Clean passes close ~40% of the gap to ceiling, minor errors ~20% (single-step capped), +2 bpm above ceiling, rough holds, falling apart twice steps down ~8%, mostly wrong twice falls back to own pace.
  - First 3 passes of a visit (+2 after pause) are orientation; noodling passes are ignored; mistakes never end an exercise. Brand-new phrases conclude after 2 clean passes at ~70% of song tempo (or song tempo if ≤ ♩72) with **Stay** on contextual `act` (`F5`, keeping `Next` dedicated); grinding exercises stay open-ended with a long-fight `"Steady at ♩N today. Move on?"` suggestion and next-item preview.
  - Once steady, a penalty-free 30 s **push** at +10% is offered (`push` stage, `push-start` / `push-return` moments) before returning to the exact tempo. Engine tempo changes show as `"next ♩N"` and land on loop wrap (`tempoOnLoop`); slow pulses subdivide down to the phrase grid (`phraseGrid`, down to soft 16ths).
- **Curriculum session planner & carry-over (`src/song/planner.ts`, `src/song/carry.ts`, `src/tunes/learn.ts`, `src/song/leitner.ts`)**:
  - `planCurriculum` schedules every selected song, selected foundation family, selected scale and custom exercise without a fixed minute cap; Ready's `F` key cycles `everything selected → short on time → just technique`. Unreached exercises persist in `guitar-carry-v1` (synced) and come first next time.
  - New melody material slices into 2-bar units (merging thin <5-note units and skipping <6-note sections), with `seedUnits` migrating progress from older wider units. Plans grow mid-session (up to 4 units per tune) when phrases clear; side work takes 30–50% with a physical grind placed after heavy learning blocks.
- **Bar-by-bar mastery & breakdown (`src/song/bars.ts`, `src/song/spot.ts`, `src/song/useSession.ts`)**:
  - Persists per-bar `land`, trusted `time`, `held` BPM and pass count `n` on `Store.bars` (merged with `Math.max` on `held` and additive `n` in sync). Failing single bars in short units split out alone with the band (`Spot.band`) and rejoin at 95%; next visits check the whole unit first and passage ceilings come from the weakest bar.
- **Echo by ear & Notes on a string (`src/follow/search.ts`, `src/follow/useSearch.ts`, `src/song/echoStats.ts`, `src/song/neckStats.ts`, `src/song/fretboard.ts`)**:
  - Echo hides pitches until the last note is found, shows directional/distance hints, adapts across 8 levels (starting at level 3), tracks first-note and per-interval accuracy in `guitar-echo-v1`, uses 3-note `ear:tune:*` fragments with no prerequisites, and only schedules 2-note `ear:int` cards for a weak interval.
  - Notes on a string shows the prompt on the staff (with fading name), builds the lit string map as notes are found, accepts exact pitch plus +12 only on low E/A strings (3 stable frames + overtone guard; `localStorage["guitar-debug-neck"] = "1"` logs low-string detection), and weights melody-used notes and slow frets from `guitar-neck-v1`.
- **Technique, material quality & sparse-bar engraving (`src/song/technique.ts`, `src/song/reading.ts`, `src/tunes/learn.ts`, `src/tunes/catalog.ts`, `src/components/TuneView.tsx`, `src/components/LibraryGrid.tsx`, `src/components/PracticeRoom.tsx`, `src/components/Score.tsx`, `src/components/ScoreFlow.tsx`, `src/song/notation.ts`, `src/tunes/musicxml.ts`)**:
  - Curriculum `foundationIds` gates technique cards; spider variants share family progress (`familyBest` / `familyStartBpm` at ~80%) and rotate least seen; scales flow in as side work.
  - `partDensity` flags sparse/mostly-rest/gappy parts in `TuneView` ("This part has few notes. Choose another part?" + **Keep this part** setting `TuneEntry.thinOk`) and `LibraryGrid` ("Few notes" pill), and `PracticeRoom` → `SongCoach` → `planCurriculum` (`skipSongs`) keeps unconfirmed thin parts out of sessions.
  - Added five public-domain classical motifs (`MOTIFS` / `READING_LIBRARY`, logged in [ASSETS.md](../ASSETS.md)); reading draws from songs first then the library. Fixed dotted tick lengths and beat-grouped `barBeams` in `Score.tsx` / `ScoreFlow.tsx`, rest `startBeat` offsets in `notation.ts`, and odd silence-gap rest splitting in `musicxml.ts`.
- **Sync & backup (`src/sync/model.ts`, `src/sync/merge.ts`, `src/tunes/backup.ts`)**:
  - Validated, merged (additive `counters` for `guitar-echo-v1` and `guitar-neck-v1`, max-`held`/additive-`n` for `bars`, `thinOk` on tunes, `guitar-carry-v1` carry queue), and backup round-tripped; covered in `sync.test.ts`, `visit.test.ts`, `bars.test.ts`, `search.test.ts`, `composition.test.ts`, `song-browse.test.tsx`, `score.test.tsx`, and `musicxml.test.ts`.
- **Verified:** `make check` and `npm run build:quiet`. **Runtime-unverified (owner play-testing required):** low-string detection on a real guitar, how climbs and the 30 s push feel, and a full 4-song session flow.

## Human-aligned multi-track Guitar Looper (2026-12-03)

- **Sample-accurate AudioWorklet Looper (`src/looper/dsp.ts`, `src/looper/presets.ts`, `src/looper/engine.ts`, `src/looper/useLooper.ts`, `src/looper/LooperRoom.tsx`, `src/looper/looper.css`)**:
  - Accessible from the topbar (**Looper**) and from inside `SongCoach` instruments while respecting the single-practice-window lock, shared `InputApi` stream, `PoolRoom`, `AbyssalWater` (`looper` scene), and `GuitarPad` D♯5 summon.
  - **Hands-free alignment**: Bar-locked auto-loop (2 / 4 / 8 / 12 / 16 bars, count-in or first-strum threshold auto-start) auto-closes cleanly on Beat 1 with a two-stage instant start + 320 ms additive cosine **tail-wrap** so the last chord rings naturally across Beat 1. **Free** mode trims leading silence, snaps the seam to a repeat-downbeat strum (or waveform phase match), and estimates BPM/bar count.
  - **Latency & human pocket correction**: Captures PCM on the shared `AudioContext` sample clock via an inline `AudioWorkletProcessor` (with `ScriptProcessorNode` fallback), auto-compensates round-trip latency (`outputLatency + baseLatency + inputLag() + local trim`) with a built-in 10-click Sync Check, runs whole-track **Auto-Pocket** circular shifting (locking overdubs to Layer 1's actual human transients when present), and provides a non-destructive **Tighten (0–100%)** slider using transient-preserving WSOLA sustain micro-splicing plus ±5 ms pocket nudge.
  - **Studio tone & mix**: Built-in `Click` / `Drums` / `Swing` groove companion (reusing sampled kick/hat/ride/click) with optional auto-fade click, per-layer voicing presets (`Warm`, `Clean`, `Lead`, `Bass`, `Ambient`) with automatic stereo pan spread, soft-limiting RMS conditioning, shared wooden room reverb (`roomSend`), opt-in headphone monitoring, and 16-bit stereo `.wav` export.
  - **Verified:** `make check` (typecheck, repo map freshness, unit & mounted UI tests in `looper.test.tsx`) and `npm run build:quiet`. **Runtime-unverified:** live physical guitar/interface audio latency, audible WSOLA quality, and browser microphone recording feel.

## Songsterr & Spotify repertoire scaling (2026-11-29)

- **Smarter Guitar Pro (`.gp`) tuning, capo, key inference, chord inference & octave control (`src/tunes/guitarpro.ts`, `src/tunes/musicxml.ts`, `src/tunes/library.ts`, `src/components/TuneView.tsx`)**:
  - Extracts track guitar tunings (Standard, Drop D, Eb/D/C Standard, Drop Db/C, Open G/D, DADGAD, or custom note lists) and capo frets into MusicXML `<staff-details>` / `<staff-tuning>` / `<capo>`, exposed on `LeadSheet.source` (`tuning`, `capo`, `isStandardTuning`) with non-standard/capo warnings; fixes fallback GP note MIDI resolution when `<Property name="Midi">` is absent.
  - When a `.gp` score has no explicit `DiagramCollection` chord symbols, infers deduplicated `<harmony>` symbols from polyphonic strummed guitar tracks via `nameVoicing`.
  - When a `.gp` score leaves every measure at the default unset 0-accidental Major key signature, infers the key signature from its chords (`inferKeyFromChords`) and re-spells sharp chords to flats in flat keys (e.g. `A#` → `Bb` in `Dm`). Automatically shifts non-guitar tracks tabbed far above guitar/vocal range (e.g. `G4–G5` vocals) down 1 octave while keeping guitar tracks untouched, and adds a persisted per-song **Octave** selector (`−1 oct` / `As written` / `+1 oct`, `TuneEntry.octaveShift`) in `TuneView`.
- **Local-first Spotify Exportify Repertoire, Wishlist & Collection Tags (`src/tunes/repertoire.ts`, `src/components/SpotifyRepertoirePanel.tsx`, `src/ear/library.ts`, `src/sync/model.ts`, `src/tunes/backup.ts`)**:
  - Synced & backed-up store (`guitar-repertoire-v1`, bounded & validated) for Exportify `.csv`/`.zip` playlist imports with smart electronic/techno auto-deselect preview, fuzzy Songsterr/library matching, 1-click Songsterr search & Spotify listen links, custom song tags/collections, and dynamic prioritization of user repertoire tracks in `ear/library.ts`.
- **Dense-library Home tree scaling, Catalog caching & Section Jumps (`src/overview/homeTree.ts`, `src/components/OverviewView.tsx`, `src/overview/useSongSummaries.ts`, `src/tunes/catalog.ts`, `src/components/LibraryGrid.tsx`, `src/components/TuneView.tsx`)**:
  - Keeps dense keys (>3 songs) strictly inside their spoke corridors across up to 3 radial rings (`ORBIT.songsFar`); large libraries (>16 songs with an explicit session set) default Home's wheel to active session songs with an on-wheel `Session / All library` toggle.
  - Caches parsed catalog metadata and stride-hashes large score XML; Library surfaces Songbook / Spotify Wishlist modes, `"Standard tuning"` and collection/vibe tag filters, tuning/capo pills, inline tag editing, and sections; Song view adds header tuning/capo/Spotify pills and 1-click section jump chips that loop/select exact playing-order passages.
- **Verified:** `make check` (typecheck, repo map freshness, 46 suites / 553 tests passed), `npm run build:quiet`, plus local Node verification against real Exportify `.zip` and Songsterr `.gp` files. **Runtime-unverified:** live browser layout/interactions, drag-drop in a real browser, and physical guitar/audio sessions.

## Exercise pacing, flow & song-arc overhaul (2026-11-26 / 2026-11-28)

- **Custom Exercise Recorder, Score Mistake Editor & Unified Curriculum Overview (2026-11-28)**:
  - Added **Custom Exercises** (`src/song/customExercises.ts`, `guitar-custom-exercises-v1`, synced & backed up): players can record loopable exercises directly from guitar (own-pace uniform grid mode for scale patterns like scales in thirds, or metronome click-tracked mode with beat quantization and rests), click any note on the rendered `Score` (`onNoteClick`), click any string/fret on `Fretboard` (`onCellClick`), or use the note strip to fix mistakes (pitch ±1/±12, re-play single note on guitar, switch string/fret, edit duration/rests, insert/delete/undo), preview/loop with `usePlayback`, and transpose/copy shapes across keys while preserving exact fingerings. Custom cards (`custom:<family>:<id>`) run in `SongCoach` with shared Leitner boxes and tempo climbs in `guitar-skills`.
  - Added **Curriculum Overview** (`src/song/curriculum.ts`, `guitar-curriculum-v1`, `CurriculumView`, new **Curriculum** topbar tab alongside Home/Library/Progress): one surface to add/remove songs (synced with `guitar-session-set`), custom recorded exercises, standalone key scale drills, and built-in foundations. Clicking **Practice** (or Home's center orb with nothing selected) blends everything in the active curriculum — and opens cleanly via `curriculum:studio` even with zero songs in the curriculum — while preserving all existing Home passive-tree controls.
  - **Code-verified** (`curriculum.test.ts`, `make check`, `npm run build:quiet`); **runtime-unverified** on a physical guitar/microphone.
- **Multi-exercise sessions, opt-in scale gaps, accept/exclude, result hold & Piekey rename (2026-11-28)**:
  - Bounded `cardSeconds()` per family in `song/planner.ts` so long Free Ride climbs never inflate estimates and collapse sessions to 1 exercise; `learningOpening` and `planBlocks` fill multi-exercise queues cleanly, and `autoStart` launches from Home (`SongCoach.tsx`) queue the rest of the planned session after the chosen exercise (keeping whole-tune, hear, rhythm, and custom-passage launches focused).
  - Scale/technique band dropouts (`settings.gapClick`) are now **opt-in** (default off) so the full band and beat stay active on scale drills unless explicitly enabled in Settings (with a `"band dropout"` indicator when on).
  - Added **Accept as done** (`CardState.excluded`, `excludeCard`/`restoreCard` in `song/leitner.ts`, `useSession.ts`, sync/backup validated): excludes a blocking piece from future sessions and unlocks downstream cards without fabricating measured attempts or clean tempos; restorable from Settings. Added a collapsible **Symbols ?** notation legend in `SongCoach.tsx`.
  - Real exercise `result` screens no longer auto-dismiss in 1.5 s or dismiss on stray played notes: they wait for explicit Continue (`Next exercise →` / `Play again` buttons, Space/Enter, or held `Next` note key after a 1.5 s settle guard); `SessionSummary` note keys now arm after 4 s with a 950 ms intentional hold.
  - Renamed public branding from Fretboard Focus Lab to **Piekey** (`App.tsx`, `index.html`, `manifest.webmanifest`, `vite.config.ts`, `agent/brief.ts`, `agentPrompt.ts`, `public/llms.txt`, docs), preserving storage keys and sync/backup format compatibility.
- **Sit-down & Ready flow (`SongCoach.tsx`, `TuneCheck.tsx`)**: Quick tune-up is now a single-pass, non-blocking strip (sessionStorage-remembered for 20 min) so `Begin session` and the 3-note fretted start phrase are never locked out. New tunes start directly on Bar 1 while **Hear the tune** stays a one-click option on Ready; clicking any previewed exercise launches the full planned queue starting from that card; a lightweight neck-region pill (`Frets 1–4` / `5–8` / `7–10` / `9–12` / `10–13` / Auto) lets the player anchor warm-ups, scales and reading lines without policing fingerings.
- **Micro-pacing & BPM climb (`useSession.ts`)**: Trimmed intro/result dead air (`intro` 0.8 s / 1.4 s new, `result` 1.5 s) with fresh-note guitar-woken dismissal (280 ms ringout guard) and 1-take own-pace handoff. Returning tempo-building cards warm in ~8% under `bestCleanBpm`, climb `+4 bpm` smoothly without kicking the player out, and enter **Free ride** once clean at/above target—banking the visit's peak clean BPM automatically on 1 silent pass, **Bank & next**, or 2 misses in Free ride. Repeated bar misses surface a non-yanking **Drill alone** pill instead of abruptly stopping the band.
- **Decay-to-bloom visual language (`PracticeAtmosphere.tsx`, `AbyssalWater.tsx`, `pool/*`, `SongCoach.tsx`)**: Unified emerald/teal bloom (clean groove & climbs), yellowing/amber tension (unsteady pulse — replacing misleading green `%` on timing-rejected passes), and ochre/rust/umber decay on mistakes across pass bars, `coachLine`, CSS atmosphere, shared lagoon water, and Living Pool shaders (strictly decorative). Added prior-best/new-best BPM markers and concrete unit progress deltas (`♩start → ♩peak`, `Unlocks …`) on Result.
- **Phrase-aware 3-stage Song Arc & Anti-whiplash Planner (`tunes/learn.ts`, `song/deck.ts`, `song/planner.ts`, `overview/dashboard.ts`)**: Musical 2–4 bar phrase chunking respecting rests/cadences; Stage 1 melody → Stage 2 section-anchored harmony & chord-backed tune echoes → Stage 3 melody-unlocked improvisation proposals (`improv`, `improv-motif`); key- and position-anchored warm-ups (no remote-key foundations hijacking song sessions), mid-session in-key pattern-breaker resets, longer-passage graduation as chunks gain confidence/speed, `MAX_FOCUS` capped at 3, and softened `newCards()` taper (`< 55% → 1`, `< 70% → half`).
- **Guitar navigation silence gate (`src/nav/silence.ts`, `leadKeys.ts`, `useGuitarNav.ts`, `GuitarNav.tsx`, `SongCoach.tsx`)**: Shell guitar navigation (D♯5 lead → E5–A5) now requires a configurable silence window before arming (device-local `guitar-nav-silence`, default **3 s**, adjustable from `0` / `always` up to `15 s` in both the `GuitarNav` footer strip and the Settings drawer's Listening section). Once armed, chained navigation actions fire without waiting again; active playing resets the silence timer and dims the strip with a whole-second countdown until quiet. **Code-verified** (`nav.test.ts`, `make check`, `npm run build:quiet`); **runtime-unverified** on a physical guitar.
- **In-session Previous button & resumable partial sessions (`src/song/resume.ts`, `useSession.ts`, `notekeys.ts`, `SongCoach.tsx`, `SessionSummary.tsx`)**: Added `prev()` between exercises in a running session (footer `Prev` button with `F♯2` note key when `pos > 0`, `P` shortcut, Settings drawer button, GuitarPad Tune & session row, and backward pool sweep). Partial sessions checkpoint device-locally (`guitar-partial-sessions-v1`, up to 6 recent tune/focus sessions, 7-day retention) on progress, early finish, exit, and page unload; `SessionSummary` offers **resume session · N left** when exercises remain, and `Ready` surfaces an **Unfinished session** banner (resumable via button, `Enter`/`Space`, or the 3-note start phrase, or discardable via **Start fresh**) without double-recording prior completed exercises. **Code-verified** (`session-trust.test.tsx`, `coach-entry.test.tsx`, `make check`, `npm run build:quiet`); **runtime-unverified** in a real browser/hardware session.
- **Verified:** `make check` (typecheck, repo map freshness, 43 suites / 509 tests passed) and `npm run build:quiet`. **Runtime-unverified:** live WebGL shader rendering, real guitar mic/audio feel, and physical hardware timing.

## Home, Library and navigation redesign (2026-11-24)

- **Native Guitar Pro 7/8 (`.gp`), batch import, part switcher & Campfire songbook (2026-11-24):**
  - `tunes/guitarpro.ts` converts GP7/8 (`Content/score.gpif`) archives into part-wise MusicXML 3.1 inside `loadTuneFile()`, preserving guitar & vocal tracks (excluding drum kits), exact string/fret tags, song-wide chord symbols, section markers (`<rehearsal>`), tempo automations, repeats/endings, ties, tuplets and vocal lyrics (`ReadingBar.lyrics`).
  - Library now supports `.gp` alongside MusicXML, **Import folder** / multi-file batch import with one-click duplicate-skipping save, and an on-page **Part** switcher (`Guitar` ↔ `Vocals`, etc.) on multi-part songs.
  - **Campfire songbook** (`tunes/campfire.ts`, `CampfireView`) provides a mobile-first, offline-capable chord & lyric sheet with section grouping, collapsible `ChordBox` diagrams, live transpose / capo shapes, Screen Wake Lock, and hands-free auto-scroll, reachable from Library and any song page.
  - **Code-verified** (`guitarpro.test.ts`, `campfire.test.ts`, `make check`, `npm run build:quiet`). **Runtime-unverified** in a real mobile browser, offline PWA install, or physical laptop↔phone sync.

- **Home** (`OverviewView`) is the passive tree, full screen; the Next session rail is gone
  (2026-11-24). The tree is a spec (`overview/homeTree.ts`) resolved by the generic PoB-style
  model in `src/tree/` and drawn by `PassiveTree` with `SongMap`'s skins. Foundations sit on the
  branches of their anchor keys (lower half of the circle), coloured by group (fingers, picking,
  time, phrasing), chained in unlock order, with a tempo gauge (start → goal, current bpm);
  key exercises show their bpm on hover and in the key card. Selecting a key, song or foundation
  opens its card beside the node; a blend opens the mix card; the core is Guitar mode for the
  next session or plays the selection. A colour legend sits bottom-left. Triads and Ear training
  are also PoE-style keystones (brass frame, fill from their own trainers) east and west past the
  song rim, on a path from the circle of fifths; keystone or petal opens the same card, which
  launches the trainer. The Ear and Scales petals swapped places so each keystone sits on its
  petal's side. Code-verified
  (`tree.test.ts`, smoke) and checked in headless Chrome screenshots; not checked on a phone.
  `UnitCard` no longer says "Due" anywhere (a waiting card shows its box).
- **Foundations in their key** (`song/technique.ts` `hub`, `deck.ts` mechanics): every deck
  builds each `tech:*` card in its anchor key and that key's position, so the same id is the
  same music in any session; the rhythm pyramid arpeggiates I–IV–V7–I (one chord a bar) and
  enclosures lead into the 3rds of I, IV, V7 and back to I, with the band playing those changes.
  Audio of the new backing is unverified by ear.
- **Scale shapes** (`song/scaleShapes.ts`, `song/shapeBook.ts`, synced setting
  `guitar-scale-shapes`): each scale exercise (run, thirds, diatonic triads, 7ths, each rhythm)
  can be played in the default line, one of the five CAGED shapes of its key (major: E/D/C/A/G
  barre shapes; minor: the minor-chord shapes, e.g. D minor A shape = frets 5–8; chosen shapes
  may reach fret 15) or a version the player played. A chosen shape is its own card
  (`scale:C-major:run@E`) with its own box and tempo; the default keeps the old id and history,
  `needs` follows the chosen shape, and the tree shows the best of a skill's shapes. CAGED lines go
  root to root (two octaves when the shape holds them, else up to the tonic triad's top note) and
  thirds/triads/7ths turn round under the top note. Chosen from a pill under the card title or
  the guitar menu (Session controls → Shape, cycles). On run cards `useHeardPass` listens (shared
  input, `midiOf`) for a whole up-and-back pass in the scale that is not the score (slips of ≤2
  notes with the same turnarounds still count as the score) and offers it; a held note keeps it as
  "My version" and switches the card to it. Code-verified (`scaleShapes.test.ts`) and driven with
  the synthetic player in headless Chrome (offer, keep, switch); not yet played on a real guitar.
  The fretboard shows where a kept version is assumed to sit (the shape it was played from, else
  the best-fitting window); the string is not heard (T22).
- **Next session** (`song/sessionSet.ts`, synced setting `guitar-session-set`): unset means every
  tune (previous behaviour). Editable from Home (song ✓/+ on the tree, song card, Add songs sheet),
  Library cards, a song's page and guitar mode's chooser (F4). Guitar mode mixes in only those
  tunes; edits during a live session apply to the next one. Imports and added demos join an
  explicit set.
- **Library, Progress & Abyssal Shell Water overhaul (2026-11-24):**
  - **Interactive abyssal water backdrop (`src/components/AbyssalWater.tsx`, `shell.css`)**: Shared WebGL lagoon canvas behind the shell using the owner's pond photographs (adding `pond-abyss.webp`, `pond-bloom.webp`, `pond-current.webp` in `src/assets/`). Glides horizontally across a continuous algae lagoon with distinct scene textures/hues for Library, Song, and Progress, responds to pointer wake, click shockwaves, scroll drag, and directional slide view transitions, and suspends automatically while Play/Tools/Free play/Devices are active or hidden.
  - **User-journey-first Library (`LibraryGrid`, `tunes/catalog.ts`, `TuneView`, `CampfireView`)**: Fast search (title, artist, key, chords; `/` shortcut), quick filters (`All`, `Next session`, `With chords`, `With lyrics`), sort controls, scannable list view with 1-click **Chords** (Campfire jam sheet) and **Next session** toggles, and an interactive Song Inspector with chord chips and safe remove-with-confirm. MusicXML/agent-prompt clutter moved behind **Manage**; Song header adds a direct **Score | Chords & lyrics** mode switch.
  - **Progress dashboard & scheduler transparency (`ProgressView`, `overview/dashboard.ts`)**: Global KPI strip (time, streak, clean accuracy, mastery/repertoire), 12-week bioluminescent practice heatmap & weekly volume bars, Leitner Box 1–5 ladder & family breakdown, 6-axis hexagonal SVG Skill Constellation radar, and a read-only **Why your sessions look like this** panel explaining active focus arcs, new-card pacing zones, side-study pairings, upcoming session blocks, and detected friction points with 1-click **Drill** launches, while preserving per-song milestones, `GoalChooser`, `PracticeHistory`, and `Takes` audio comparison.
  - **Verified:** `make check` (typecheck, repo map freshness, 42 suites / 486 tests including `dashboard.test.ts`), `npm run build:quiet`, and live browser inspection at 1440×900 across Library, Campfire, Song, and Progress with 0 console/network errors. **Unverified:** physical mobile touch/Safari, real guitar mic input, and long-term GPU/battery impact.
- **Navigation**: `App` routes mirror into browser history; topbar Back, browser Back and G5
  (formerly Home) walk it. Views slide and dissolve directionally in sync with the water sweep.
- **Play tab** (2026-11-24): guitar mode is no longer fullscreen or an overlay. It is the Play
  tab, set apart right of Home/Library/Progress, hosting `PracticeRoom` → `SongCoach` under the
  header; every launch (tree core, cards, Library, song page, Changes, Reading) lands there, and
  the Dashboard button is gone. Other tabs park the room (no input frames, its own pause on a
  running session, pool retired); returning resumes it, and Play shows a pulsing dot meanwhile.
  A new launch finishes and saves the parked session first. With a room open, Tools and Free play
  open inside it and Triads/Ear/Devices close it first (one practice lock per window). The header
  dims during an idle exercise. Arrival is a view transition (pressed title → room title, tab ink
  slides). Verified: typecheck; smoke (new parking test), song-browse (room tune change, session
  lead), coach-entry (parked pause ownership), input-lifecycle, nav suites; headless Chrome:
  Home → Play → Library → Play, a self-guided session paused while parked and resumed on return,
  header opacity 0.14 when idle. The morph itself was not seen landing in dev: StrictMode's double
  mount keeps the practice-window check ~1 s, past the 450 ms the transition waits; production
  mounts once. Not verified with a real guitar, on a phone, or in Safari/Firefox.
- **Guitar-mode chooser** (`TunePicker`): cards instead of a `<select>`; same gestures, review and
  confirmation flow.
- Verified: typecheck; smoke (incl. a new Back test), song-browse, coach-entry, overview (new
  session-set and key tests), nav, sync suites; headless Chrome screenshots at 1440×900,
  1280×720 and 390×844 of Home, the add-songs sheet, Library, a song page and the chooser; a real
  CDP round trip Home → Guitar mode → Dashboard → Home. Not verified: real guitar input, touch
  hardware, and how a dense library (many songs in one key) labels on the map.

## SOL delivery: goals, evidence and recovery (2026-11-18)

- Musical goals freeze a short route for a specific interpreted arrangement and personal tempo
  range. Melody, accompaniment, echo, reading and improvisation reuse the existing deck. Goals
  are portable immutable identities; independent first goals union instead of replacing each other.
  Active selection follows deterministic transaction order. The UI allows 12 local goals per tune;
  replay accepts up to 256 per tune to retain independent histories.
- Current-goal proof uses measured clean attempts since creation, matching the score fingerprint.
  Timed tasks need timing samples and the actual stable assessed-pass BPM. Echo completion uses
  own-pace success; its configured BPM describes the call, never a demonstrated response speed.
  Historical card bests/boxes remain separate from this arrangement-bound evidence.
- New attempts and recordings carry optional assessment conditions and arrangement fingerprint.
  Legacy conditions stay unknown. Detector confidence currently stays unknown even for measured
  attempts; no signal-qualification experiment has justified stronger claims.
- Ready offers self-guided practice without requesting the microphone. It uses the existing
  session/playback, stores activity and never awards measured boxes, kinship, profile or best tempo.
  Finish after this pass waits for an ongoing timed pass; Stop now remains explicit.
- Recording saves report recording/saving/saved/failed/unsupported outcomes. Failed Blobs stay in
  memory with Retry and Save audio; full file export rescues pending audio. Paired exchange first
  retries pending takes and refuses to advertise them as durable while saving is unresolved.
- Partial-library loading retains healthy tunes and named repair issues. Missing/invalid XML can
  be replaced under the same ID or explicitly removed while keeping history. Complete backups and
  exchange refuse to silently omit missing scores; repair/remove them before a full-state claim.
- Selected phrases can run a one-note rhythm task, then return to the original phrase in the same
  session. This checks pitched attacks and timing, not muted-string strums. Ear calls now include
  deterministic duration variation, rests and repeated pitches at higher tiers.
- Progress owns take comparison and observed patterns, with task/tempo/arrangement/help context.
  These are app observations on played material, not an overall guitar-level grade.
- Exercise history reads the complete captured tune journal, beyond the recent 800-attempt view.
  Its dated clean-tempo observations and attempt details keep score versions and assistance
  inspectable. Self-guided, skipped, own-pace and unknown legacy work cannot become timed proof.
  Shared scale history is outside this tune-specific view. The journal cannot restore attempts
  already absent when transaction recording began.
- Memory sections fade through page, bar-start landmarks and hidden notes after complete steady
  passes. Due later-day reviews of the same known arrangement start hidden. Restore-page and Hear
  remain available from the guitar; help/exposure provenance stays conservative for the whole
  visit. This does not implement alternate-start transfer or establish independent retention.
- Goal counters check a complete indexed tune journal group, so evidence can survive the 800-row
  display-history limit. Restore/deduplication use the existing projector. Queries cap at 5,000
  transactions and 8,388,608 serialized before/after characters; capped, unavailable, incomplete
  or conflicting records show unknown. Planning still uses bounded retained history and can
  offer an extra review. The read does not rewrite stores or scheduling.
- Production offline/update states are visible; updates wait for old windows to close. Fraunces,
  Inter and JetBrains Mono are bundled locally with their separate OFL notices, removing live
  font requests. Physical cache/update/interruption and sound verification remain not run.

## Demo repertoire and first use (2026-11-18)

Two original studies are bundled in `tunes/demos.ts`: First Steps retains its existing stable ID;
Blue Hour is a 12-bar C jazz blues at 76 BPM, with short phrases, rests, even eighths, a turnaround
and a separate articulated shell-chord accompaniment part. Its downloadable MusicXML includes provenance
and AGPL terms; see [ASSETS.md](../ASSETS.md).

First Steps has two separated chord pulses per bar. Blue Hour uses compact three-note shells,
small upper-voice movement and deliberate gaps. Optional Study notes give each original a clear
purpose, melody fingering, listening cue, simpler entry and creative variation. Notes appear only
for matching bundled content/part/voice. Melody and stable IDs are preserved; opening an updated
demo never overwrites a saved older arrangement. Automated content checks cover duration, rests,
guitar chord shapes and voice movement; musical sound and physical comfort still need a guitarist.

An empty Tutor previews Blue Hour, lets the visitor choose First Steps, and opens its score or
practice without finding a file. Song's empty state and always-reachable Library demo shelf offer
Listen, Open score, Practice and score download. Opening a demo tries to save a missing entry
and reuses an existing entry without overwriting user edits/progress. If saving fails, the original
stays playable as a clearly labelled bundled preview; the UI does not claim it was saved. Audio/fullscreen preparation
occurs in the originating practice gesture; demo Listen unlocks shared audio before asynchronous
saving and waits for the matching rendered score. Listen does not request microphone access.

Song also has an expandable **Create a score with your agent** prompt, with clipboard feedback and
selectable fallback. It describes the actual importer convention and standard-tuning boundary;
[CREATE_A_SCORE.md](CREATE_A_SCORE.md) explains verification and private sources. No score/source is
automatically sent to another service, and no acquisition converter is part of the app.

MusicXML parser tests verify both demo identities, melody range, bar duration, harmony,
accompaniment and repeated playback order. First-use Blue Hour Listen and score rendering were
exercised in the browser without a microphone prompt. First Steps Study notes were reviewed at
390px. Audible balance and score download behavior remain runtime-unverified in this pass.

## Agent-ready practice brief (2026-11-18)

**Songs → Library → Library tools → Practice brief** selects one tune or all saved music and
7/28/90 local calendar days, then prepares a readable summary and inspectable JSON for explicit
Copy/Download. `agent/brief.ts` schema version 2 is a pure bounded projection. Scope filters inputs
before aggregation; clean task tempos require dated retained visits within the chosen period,
excluding undated lifetime best settings. Missing measurements remain null;
assistance/detection confidence that was not captured remains unknown. The selected goal and
assessment-condition counts are included; self-guided activity is excluded from measured proof. Definitions distinguish
reference alignment, within-attempt timing scatter, scheduling and musical ability.

It excludes score XML, audio, raw attempts, device/calibration settings, pairing secrets and the
transaction journal. No agent service, API key, inbound plan execution or private-data endpoint
is added. `public/llms.txt` describes capabilities and boundaries; external agents need an explicit
user-provided export to discuss private progress. Nested conditions and goal objects are explicitly
projected because validated stored objects can still contain extra fields. Existing overview-suite
cases cover date/scope boundaries, deduplication, tempo semantics and private-field exclusion.
Browser preparation, one-week selected-tune preview and Copy for agent succeeded; actual external
agent conversation and JSON download remain unverified. This summary uses retained recent stores,
not the complete journal evidence query used by goal counters.

## Relative timing and alignment (2026-11-18)

Timed sessions and Free play separate steady pulse from constant early/late alignment. A temporary,
bounded phase fit uses distinct attacks, 60% coverage, scatter and noise-bounded drift; it does not move playback,
change the visible audio-clock pulse or overwrite calibration. Its phase bound is the smallest of
200 ms, 30% of a beat and 45% of nearby attack spacing, with tighter residual tolerance for fast
subdivisions. Raw offsets remain in evidence and appear neutrally as alignment; progression and
warmth use steadiness. Profile timing scores no longer penalize constant mean displacement or name
it rushing/dragging. Legacy evidence/enums remain readable.

Free play requires at least six distinct contiguous subdivision attacks and checks phase movement
between reading windows. Missing/duplicate attacks, ambiguous phases, irregularity and accumulating
drift cannot earn a rise. Adjacent timed targets have disjoint attack ownership. Focused existing
tests cover symmetric fixed offsets, drift, sparse/duplicate evidence and profile semantics.
Physical guitar timing and latency remain unverified; play-along compensation still includes the
player's reference behavior and is not an independent hardware-latency measurement.

## Tutor layer (2026-11-17)

Built from the plans in [tutor/README.md](tutor/README.md). All of it is **code-verified** (unit
tests in `tutor.test.ts`, typecheck) and the new session screens were rendered in headless Chrome
with the synthetic player; **runtime-unverified** with a real guitar, mic and speakers.

- **Evidence per attempt** (`song/evidence.ts`): first-try notes, what sounded instead, misses after
  leaps / string crossings / position shifts (strings inferred), onset offsets of passes in time,
  restarts, hears, a run-through's weak bars. Stored on `Attempt.ev`; older attempts have none.
- **Profile** (`song/profile.ts`): skill axes (pitch, time, tempo, chords, reading, ear) with level
  and four-week trend, mistake classes (leaps, crossings, shifts, semitone slips, rushing, dragging,
  scattered time, ear lagging the page), tempo ceilings. Derived on demand.
- **Measured latency** (`audio/latency.ts`): calibration ends with ten clicks to play along with;
  the median click→note delay replaces the fixed 50 ms in playback and free play. Rushing/dragging
  are only named once it has been measured. After each pass in time a timing strip shows each note
  against its beat and the spread.
- **Planner** (`song/planner.ts`): sessions of 10 / 25 / 45 minutes (ready screen, held F) as
  warm-up → focus → review → music. The focus comes from the profile's strongest mistake (held up to
  ten days as an arc, `guitar-arc`), else the last run-through's short bars, else a skill left
  alone for a week; it is shown as one fact on the ready screen. New cards come by the last 16
  attempts (none under 60 % clean, two extra over 85 %). "Carry on" still uses `planSession`.
- **Gap click**: scale and melody cards from box 4 (and focus cards of a time arc) play in time
  with the band dropping out for bars at a time; the notes are still judged.
- **Chords**: chord changes are timed from the strum; comping cards (2 and 4, then Charleston)
  per section and cadence after the voicings card, each hit must be struck again.
- **Free play hears strummed progressions** (`song/progression.ts`) and offers the voicings card
  whose changes contain the loop.
- **Run-through** (`mel:run`): the whole tune once with the band, nothing stops; bar map on the
  result; short bars feed the next sessions' focus; the take is recorded (`audio/recorder.ts`,
  IndexedDB) and the overview plays the first and latest take.
- **Improvising** (`sec:…:improv`): any notes over a section; a chord tone on beats one and three
  lands; the chord's notes are lit on the neck; note keys are off.
- **Fretboard family** (`fb:*`): notes on each string (any octave; the string's frets carry no
  note keys), thirds by shape (exact),
  3rds/7ths of the tune's chords; timed per box.
- **Ear**: two-note calls first, the tune's chords as arpeggio calls, phrases in its other keys.
- **Overview**: path towards playing each tune whole, and a "Your playing" section (axes, minutes a
  week, named mistakes).

**Not built from the plans yet:** swing ratio and rhythm-only cards, a drop-2 voicing ladder,
chord-quality ear calls (and folding the chord quiz), answer-the-phrase and trading fours, the
memory ladder that fades the page per stage, suggested next tunes, a full progress screen.
