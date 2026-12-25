import { useCallback, useEffect, useRef, useState } from "react";
import { claimSpace, isSpaceKey, isTextEntryTarget } from "../components/keyboard";
import { PracticeAtmosphere } from "../components/PracticeAtmosphere";
import type { InputApi } from "../listen/useInput";
import { PanelIcon } from "../looper/panel";
import { PracticeWindowBoundary } from "../platform/PracticeWindowBoundary";
import { PoolRoom } from "../pool/PoolRoom";
import { useRoomRender } from "../pool/mode";
import { LyricLine } from "./LyricLine";
import { PitchHighway } from "./PitchHighway";
import { SingResults } from "./SingResults";
import { SingSetup } from "./SingSetup";
import { SongMap } from "./SongMap";
import { useSing } from "./useSing";
import "../song/song.css";
import "../tools/tools.css";
import "./sing.css";

interface SingRoomProps {
  input: InputApi;
  onClose(): void;
  initialTuneId?: string | null;
}

/** Standalone SingStar-style Vocal Mode wrapped in Piekey's exclusive practice window & pool boundary. */
export function SingView(props: SingRoomProps) {
  return (
    <PracticeWindowBoundary onExit={props.onClose}>
      <PoolRoom input={props.input}>
        <SingRoom {...props} />
      </PoolRoom>
    </PracticeWindowBoundary>
  );
}

const SCORE_FILE = /\.(gp|musicxml|xml|mxl)$/i;
const AUDIO_FILE = /\.(mp3|wav|m4a|ogg|flac|aac|webm)$/i;
const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : "0");

/** Mic lamp: off, waiting for a click, or as bright as the voice. */
function MicLamp({ input }: { input: InputApi }) {
  const lamp = useRef<HTMLElement>(null);
  const on = input.status === "listening";
  useEffect(() => {
    if (!on) return;
    const id = window.setInterval(() => lamp.current?.style.setProperty("--level", input.level.current.toFixed(2)), 60);
    return () => window.clearInterval(id);
  }, [on, input.level]);
  return <i ref={lamp} className={`sing-lamp ${on ? "is-on" : ""}`} aria-hidden="true" />;
}

export function SingRoom({ input, onClose, initialTuneId }: SingRoomProps) {
  const sing = useSing(input, initialTuneId);
  const { effective: roomRender } = useRoomRender();
  const scoreInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const setupRef = useRef<HTMLDivElement>(null);

  // Space plays and stops; R restarts; Esc closes what is on top
  const keys = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keys.current = (e) => {
    if (isTextEntryTarget(e.target) || document.querySelector('dialog[open], [aria-modal="true"]:not(.sing-results-veil)')) return;
    if (isSpaceKey(e)) {
      if (!claimSpace(e)) return;
      if (sing.playing) sing.stop();
      else sing.play();
    } else if ((e.key === "r" || e.key === "R") && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      sing.restart();
    } else if (e.key === "Escape") {
      if (setupOpen) setSetupOpen(false);
      else if (sing.summary) sing.dismissSummary();
      else onClose();
    }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  useEffect(() => {
    if (!setupOpen) return;
    const away = (e: PointerEvent) => {
      if (e.target instanceof Element && !setupRef.current?.contains(e.target) && !e.target.closest('[role="dialog"]')) setSetupOpen(false);
    };
    window.addEventListener("pointerdown", away);
    return () => window.removeEventListener("pointerdown", away);
  }, [setupOpen]);

  const { importScoreFile, loadBackingAudio } = sing;
  const takeFiles = useCallback(
    (files: FileList | null) => {
      const all = [...(files ?? [])];
      const scores = all.filter((file) => SCORE_FILE.test(file.name));
      const audio = all.filter((file) => !scores.includes(file) && (AUDIO_FILE.test(file.name) || file.type.startsWith("audio/")));
      // The score first: choosing a song lets go of the recording of the one before
      void (async () => {
        for (const file of scores) await importScoreFile(file);
        for (const file of audio) await loadBackingAudio(file);
      })();
    },
    [importScoreFile, loadBackingAudio],
  );

  const { hud, prefs, playing, loopRange, backingAudio } = sing;
  const best = sing.history[sing.selectedTuneId];
  const phrase = sing.phrases[hud.currentPhraseIndex] ?? null;
  // In a loop the line after the last one is the first again
  const following = sing.phrases[hud.currentPhraseIndex + 1] ?? null;
  const upcoming = loopRange && following && following.startBeat >= loopRange.to
    ? (sing.phrases.find((p) => p.startBeat >= loopRange.from - 1e-6) ?? null)
    : following;
  const next = upcoming === phrase ? null : upcoming;
  const lastPass = sing.passes[sing.passes.length - 1];
  const offPitchTrack = backingAudio !== null && (sing.transpose % 12 !== 0 || Math.abs(sing.bpm - sing.baseBpm) > 0.01);
  const notice = sing.error ?? input.error ?? (input.paused ? "Click anywhere so the browser lets the app hear you." : null);

  return (
    <section
      className={`ss sing-room room-${roomRender} ${playing ? "is-playing" : ""}`}
      aria-label="Sing"
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        takeFiles(e.dataTransfer.files);
      }}
    >
      <PracticeAtmosphere
        input={input}
        playing={playing}
        warmth={playing ? Math.min(1, hud.accuracyPct / 100) : 0.2}
        flow={playing ? Math.min(1, hud.multiplier / 4) : 0}
        beat={sing.beat}
        bpm={sing.bpm}
      />
      <input ref={scoreInputRef} type="file" accept=".gp,.musicxml,.xml,.mxl" hidden onChange={(e) => { takeFiles(e.target.files); e.target.value = ""; }} />
      <input ref={audioInputRef} type="file" accept="audio/*,.mp3,.wav,.m4a,.ogg,.flac" hidden onChange={(e) => { takeFiles(e.target.files); e.target.value = ""; }} />

      <div className="sing-shell">
        <header className="sing-bar" data-pool="calm">
          <select className="sing-lcd is-song" aria-label="Song" value={sing.selectedTuneId} onChange={(e) => sing.selectTune(e.target.value)}>
            {sing.tunes.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          {sing.parts.length > 1 ? (
            <select className="sing-lcd" aria-label="Part to sing" value={sing.partId} onChange={(e) => sing.selectPart(e.target.value)}>
              {sing.parts.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          ) : null}
          <button type="button" className="sing-key" title="Import a Guitar Pro (.gp) or MusicXML song" onClick={() => scoreInputRef.current?.click()}>
            <PanelIcon name="plus" />Song
          </button>
          {backingAudio ? (
            <div className="sing-track" role="group" aria-label="Recording">
              <button type="button" className="sing-track-name" title={`${backingAudio.name}: choose another`} onClick={() => audioInputRef.current?.click()}>{backingAudio.name}</button>
              <div className="sing-stepper" title="Line the recording up with the notes: + if it comes in late, − if early">
                <button type="button" aria-label="Recording 100 ms back" onClick={() => sing.setBackingOffsetMs(sing.backingOffsetMs - 100)}>«</button>
                <button type="button" aria-label="Recording 10 ms back" onClick={() => sing.setBackingOffsetMs(sing.backingOffsetMs - 10)}>‹</button>
                <output>{signed(sing.backingOffsetMs)} ms</output>
                <button type="button" aria-label="Recording 10 ms on" onClick={() => sing.setBackingOffsetMs(sing.backingOffsetMs + 10)}>›</button>
                <button type="button" aria-label="Recording 100 ms on" onClick={() => sing.setBackingOffsetMs(sing.backingOffsetMs + 100)}>»</button>
              </div>
              <input type="range" min={0} max={120} value={Math.round(sing.backingVolume * 100)} aria-label="Recording volume" title="Volume" onChange={(e) => sing.setBackingVolume(Number(e.target.value) / 100)} />
              {offPitchTrack ? <span className="sing-warn">{sing.transpose % 12 !== 0 ? "Recording stays in its key" : "Tempo moves its pitch"}</span> : null}
              <button type="button" className="sing-x" aria-label="Remove recording" title="Back to the band" onClick={sing.clearBackingAudio}><PanelIcon name="close" size={12} /></button>
            </div>
          ) : (
            <button type="button" className="sing-key" title="Sing along to a recording (MP3, WAV, M4A) instead of the band" onClick={() => audioInputRef.current?.click()}>
              <PanelIcon name="plus" />Recording
            </button>
          )}
          <span className="sing-gap" />
          <div className="sing-score" aria-label={`Score ${hud.score}`}>
            <strong>{hud.score.toLocaleString()}</strong>
            <span>
              {hud.multiplier > 1 ? <b>×{hud.multiplier}</b> : null}
              {hud.accuracyPct > 0 ? `${hud.accuracyPct}%` : ""}
            </span>
          </div>
          {best ? <span className="sing-best" title={`${best.attempts} ${best.attempts === 1 ? "take" : "takes"}, ${best.bestAccuracy}% on pitch at best`}>Best <b>{best.bestScore.toLocaleString()}</b> {best.bestRank}</span> : null}
          <button type="button" className="sing-x" onClick={onClose} aria-label="Close Sing" title="Close (Esc)"><PanelIcon name="close" /></button>
        </header>

        {notice ? <p className="sing-notice" role="alert">{notice}</p> : null}

        <div className="sing-stage" data-pool="calm">
          <PitchHighway data={sing.highwayData} onSeekBeat={sing.seekBeat} />
          <LyricLine timeline={sing.timeline} phrase={phrase} next={next} playing={playing} counting={sing.counting} restingAt={sing.startFromBeat} beatNow={sing.beatNow} />
        </div>

        <div className="sing-bar is-map" data-pool="calm">
          <SongMap
            timeline={sing.timeline}
            phrases={sing.phrases}
            sections={sing.sections}
            results={hud.phraseResults}
            loop={loopRange}
            playing={playing}
            beatNow={sing.beatNow}
            restingAt={sing.startFromBeat}
            onSeek={sing.seekBeat}
            onPhrase={sing.setLoopPhrase}
            onSection={sing.setLoopSection}
          />
        </div>

        <footer className="sing-bar" data-pool="calm">
          <button type="button" className={`sing-key is-play ${playing ? "is-live" : ""}`} title="Space" onClick={() => (playing ? sing.stop() : sing.play())}>
            <PanelIcon name={playing ? "stop" : "play"} size={16} />{playing ? "Stop" : "Sing"}
          </button>
          <button type="button" className="sing-key" aria-label="Restart" title="From the top (R)" onClick={sing.restart}><PanelIcon name="reset" size={15} /></button>
          {sing.inIntro && !loopRange ? (
            <button type="button" className="sing-key" title="Start at the first line" onClick={sing.jumpToVocals}><PanelIcon name="next" />Skip intro</button>
          ) : null}
          {loopRange ? (
            <div className="sing-loop">
              <button type="button" className="sing-key is-on" title="Stop looping" onClick={sing.clearLoop}><PanelIcon name="loop" />{loopRange.label}<PanelIcon name="close" size={11} /></button>
              {lastPass !== undefined ? (
                <span className="sing-passes" title={`Passes: ${sing.passes.map((p) => `${p}%`).join(", ")}`}>
                  {sing.passes.slice(-8).map((p, i) => <i key={`${sing.passes.length}-${i}`} style={{ height: `${Math.max(8, p)}%` }} />)}
                  <b>{lastPass}%</b>
                </span>
              ) : null}
            </div>
          ) : null}
          <span className="sing-gap" />
          <div className="sing-stepper">
            <span>BPM</span>
            <button type="button" aria-label="Slower" onClick={() => sing.setBpm(sing.bpm - 4)}>−</button>
            <button type="button" className="sing-readout" title="Back to the song's tempo" onClick={() => sing.setBpm(null)}>{Math.round(sing.bpm)}</button>
            <button type="button" aria-label="Faster" onClick={() => sing.setBpm(sing.bpm + 4)}>+</button>
          </div>
          <div className="sing-stepper">
            <span>Key</span>
            <button type="button" aria-label="Transpose down" onClick={() => sing.setTranspose(sing.transpose - 1)}>−</button>
            <button type="button" className="sing-readout" title="Back to the song's key" onClick={() => sing.setTranspose(0)}>{signed(sing.transpose)}</button>
            <button type="button" aria-label="Transpose up" onClick={() => sing.setTranspose(sing.transpose + 1)}>+</button>
          </div>
          <div className="sing-mix" role="group" aria-label="What plays">
            <button type="button" className={`sing-key ${prefs.guideVocal ? "is-on" : ""}`} aria-pressed={prefs.guideVocal} title="Plays the melody. Use headphones, or the microphone hears it too." onClick={() => sing.setPref("guideVocal", !prefs.guideVocal)}>Guide</button>
            <button type="button" className={`sing-key ${prefs.band ? "is-on" : ""}`} aria-pressed={prefs.band} disabled={backingAudio !== null} title="Chords, bass and drums" onClick={() => sing.setPref("band", !prefs.band)}>Band</button>
            <button type="button" className={`sing-key ${prefs.click ? "is-on" : ""}`} aria-pressed={prefs.click} title="Metronome" onClick={() => sing.setPref("click", !prefs.click)}>Click</button>
          </div>
          <div className="sing-setup-host" ref={setupRef}>
            <button type="button" className={`sing-key ${setupOpen ? "is-on" : ""}`} aria-expanded={setupOpen} title="Microphone and judging" onClick={() => setSetupOpen((v) => !v)}>
              <MicLamp input={input} />Setup
            </button>
            {setupOpen ? <SingSetup sing={sing} input={input} /> : null}
          </div>
        </footer>
      </div>

      {dragging ? <div className="sing-drop" aria-hidden="true">Drop a song or a recording</div> : null}

      {sing.summary ? (
        <SingResults
          title={sing.sheet.title}
          result={sing.summary}
          phrases={sing.phrases}
          onLoop={(i) => sing.setLoopPhrase(i)}
          onAgain={sing.restart}
          onClose={sing.dismissSummary}
        />
      ) : null}
    </section>
  );
}
