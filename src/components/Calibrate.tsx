import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useDialogFocus } from "../nav/useDialogFocus";
import * as Tone from "tone";
import { ensureAudio } from "../audio/context";
import { ctxToPerf, fitLatency, saveLatency } from "../audio/latency";
import { clickBuffer, OneShots } from "../audio/samples";
import { fitProfile, saveProfile, soundsLike, type Profile, type StringTake } from "../listen/calibration";
import { createAttacks } from "../listen/attacks";
import { midiOf, pitchOf } from "../listen/pitch";
import {
  createStretch,
  createStringTracker,
  extractHarmonicSignature,
  getActiveStringModel,
  STRING_NAMES,
  type HarmonicSignature,
  type StringEstimate,
} from "../listen/stringDetect";
import { loadTimingAudit, startTimingAudit, type TimingAuditHandle, type TimingAuditResult } from "../listen/timingAudit";
import type { InputApi } from "../listen/useInput";
import { analysePitch, choosePitch, DEFAULT_TUNING, midiOfFrequency } from "../pitchDetection";
import { currentInputSetup } from "../audio/setup";
import { mod, pitchClassToName } from "../musicTheory";
import { InputBar } from "./InputBar";

// "Let me hear your guitar": a moment of quiet, then each open string once, low to high. Nothing
// to click: a string is taken when it is picked, and the next one lights up. A wrong string is
// simply asked for again. At the end each string shows how it sits against concert pitch.
// Then a few clicks to play along with: how late a note is heard after it sounds, so that
// "ahead of the beat" and "behind it" mean the player and not the input (audio/latency.ts).

const OPEN = [40, 45, 50, 55, 59, 64];
const NAMES = ["E", "A", "D", "G", "B", "e"];
const SPOKEN = ["the low E", "the A string", "the D string", "the G string", "the B string", "the high E"];
const QUIET_MS = 700;
const RING_MS = 1100;
const PICK_RATIO = 1.7;
const SHOW_MS = 3200; // the result stays up this long
const CLICKS = 10;
const CLICK_BPM = 80;
const TAP_LEAD_S = 1.2; // before the first click
const ATTACK_LOOKBACK_MS = 160; // a pitch is found up to this long after its string was struck
const TAP_GAP_MS = 180; // a new note no sooner than this after the last

const TIMBRE_FROM_MS = 80;
const TIMBRE_UNTIL_MS = 560;
const TIMBRE_MAX_SAMPLES = 8;

type Mark = "todo" | "now" | "ok" | "again";

const noteLabel = (midi: number) => `${pitchClassToName(mod(midi)).replace("#", "♯").replace("b", "♭")}${Math.floor(midi / 12) - 1}`;

const formatBeta = (beta: number | null) => {
  if (beta === null) return "—";
  const exp = Math.floor(Math.log10(beta));
  const mant = beta / 10 ** exp;
  return `${mant.toFixed(2)}×10^${exp}`;
};

export function Calibrate({ input, onDone }: { input: InputApi; onDone(p: Profile | null): void }) {
  const [step, setStep] = useState(-1); // -1 quiet, 0..5 strings, 6 done
  const [again, setAgain] = useState(false);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [timing, setTiming] = useState<"wait" | "play" | "done">("wait");
  const [lagMs, setLagMs] = useState<number | null>(null);
  const [auditRunning, setAuditRunning] = useState(false);
  const [auditProgress, setAuditProgress] = useState<{ step: number; total: number } | null>(null);
  const [auditResult, setAuditResult] = useState<TimingAuditResult | null>(() => loadTimingAudit());
  const [stringCheck, setStringCheck] = useState(false);
  const [stringEst, setStringEst] = useState<StringEstimate | null>(null);
  const [micOpen, setMicOpen] = useState(false);
  const auditHandle = useRef<TimingAuditHandle | null>(null);
  const fill = useRef<(HTMLSpanElement | null)[]>([]);
  const done = useRef(onDone);
  done.current = onDone;
  const listening = input.status === "listening" && !input.paused;
  const { subscribe } = input;
  const setup = JSON.stringify(currentInputSetup());
  const activeDeviceLabel =
    (input.deviceId ? input.devices.find((d) => d.id === input.deviceId)?.label : undefined) ??
    input.devices[0]?.label ??
    null;

  useEffect(() => {
    auditHandle.current?.cancel();
    auditHandle.current = null;
    setAuditRunning(false);
    setAuditProgress(null);
    setAuditResult(loadTimingAudit());
    setStringCheck(false);
    setStringEst(null);
    setStep(-1);
    setAgain(false);
    setProfile(null);
    setTiming("wait");
    setLagMs(null);
  }, [setup, input.deviceId]);

  useEffect(() => () => { auditHandle.current?.cancel(); }, []);

  useEffect(() => {
    if (!listening || profile || auditRunning || stringCheck) return;
    let at = -1;
    let began = 0;
    const quiet: number[] = [];
    let noise = 0;
    const takes: StringTake[] = [];
    let frames: StringTake["frames"] | null = null; // recording
    let timbre: HarmonicSignature[] = [];
    let lastTimbreAt = 0;
    const stretch = createStretch();
    let ringFrom = 0;
    const recent: number[] = [];
    const show = (i: number, p: number) => fill.current[i]?.style.setProperty("--p", p.toFixed(3));
    return subscribe((f) => {
      if (at > 5) return;
      stretch.push(f.buf);
      if (at === -1) {
        began ||= f.now;
        quiet.push(f.rms);
        if (f.now - began < QUIET_MS) return;
        // the quieter half of what was heard: a string still ringing does not count as the room
        noise = [...quiet].sort((a, b) => a - b)[quiet.length >> 2];
        setStep((at = 0));
        return;
      }
      const floor = recent.length ? Math.min(...recent) : Infinity;
      recent.push(f.rms);
      if (recent.length > 8) recent.shift();
      if (!frames) {
        if (f.rms > Math.max(noise * 4, 0.006) && f.rms > floor * PICK_RATIO) {
          frames = [];
          timbre = [];
          lastTimbreAt = 0;
          ringFrom = f.now;
        } else return;
      }
      const pa = analysePitch(f.buf, f.sampleRate);
      frames.push(pa);
      const elapsed = f.now - ringFrom;
      if (elapsed >= TIMBRE_FROM_MS && elapsed <= TIMBRE_UNTIL_MS && timbre.length < TIMBRE_MAX_SAMPLES && f.now - lastTimbreAt >= 45) {
        const picked = choosePitch(pa, DEFAULT_TUNING);
        if (picked.frequency !== null) {
          const targetHz = 440 * 2 ** ((OPEN[at] - 69) / 12);
          const cents = Math.abs(1200 * Math.log2(picked.frequency / targetHz));
          if (cents < 140) {
            const rung = stretch.newestWhole((elapsed / 1000) * f.sampleRate); // this string alone, as the tracker will hear it
            const sig = extractHarmonicSignature(rung.length > f.buf.length ? rung : f.buf, f.sampleRate, picked.frequency);
            if (sig.beta !== null || sig.hiLoDb !== null) {
              timbre.push(sig);
              lastTimbreAt = f.now;
            }
          }
        }
      }
      show(at, Math.min(1, elapsed / RING_MS));
      if (elapsed < RING_MS) return;
      const take: StringTake = { midi: OPEN[at], frames, timbre };
      frames = null;
      if (!soundsLike(take)) {
        show(at, 0);
        setAgain(true);
        return;
      }
      setAgain(false);
      takes.push(take);
      setStep(++at);
      if (at > 5) {
        const p = fitProfile(noise, takes, new Date().toISOString());
        saveProfile(p);
        setProfile(p);
      }
    });
  }, [listening, subscribe, setup, profile, auditRunning, stringCheck]);

  // Live acoustic string-detection check: play unisons across strings and inspect posteriors
  useEffect(() => {
    if (!listening || !stringCheck) return;
    const tracker = createStringTracker(getActiveStringModel);
    const attacks = createAttacks();
    let lastEmit = 0;
    return subscribe((f) => {
      const found = attacks(f);
      const p = pitchOf(f);
      const m = p.frequency !== null ? midiOfFrequency(p.frequency) : null;
      const est = tracker.push(f, m, p.frequency, found.length > 0);
      if (est && f.now - lastEmit >= 50) {
        lastEmit = f.now;
        setStringEst(est);
      }
    });
  }, [listening, stringCheck, subscribe]);

  // the strings are in: a moment to read them, then the clicks
  useEffect(() => {
    if (!profile || timing !== "wait" || stringCheck) return;
    const id = window.setTimeout(() => setTiming("play"), SHOW_MS);
    return () => window.clearTimeout(id);
  }, [profile, timing, stringCheck]);

  useEffect(() => {
    if (timing !== "play" || !listening) return;
    ensureAudio();
    const ctx = Tone.getContext().rawContext as AudioContext;
    const shots = new OneShots();
    const t0 = ctx.currentTime + TAP_LEAD_S;
    const clicks: number[] = [];
    for (let i = 0; i < CLICKS; i++) {
      const time = t0 + (i * 60) / CLICK_BPM;
      shots.play(clickBuffer(i % 4 === 0), Tone.getDestination(), time);
      clicks.push(ctxToPerf(ctx, time));
    }
    const heard: number[] = [];
    let floor = Infinity;
    let armed = false;
    let lastNote = -Infinity;
    let struck: number | null = null;
    const attacks = createAttacks();
    const off = subscribe((f) => {
      // a fresh attack, then the first frame that has a pitch: the note began where the string was
      // struck, as the practice session times it (listen/attacks.ts)
      const found = attacks(f);
      if (found.length && found[found.length - 1].at - lastNote > TAP_GAP_MS) struck = found[found.length - 1].at;
      if (found.length || (f.rms > floor * PICK_RATIO && f.rms > 0.006)) if (f.now - lastNote > TAP_GAP_MS) armed = true;
      floor = Math.min(floor * 1.02, f.rms || floor);
      if (armed && midiOf(f) !== null) {
        const at = struck !== null && f.now - struck <= ATTACK_LOOKBACK_MS ? struck : f.now;
        heard.push(at);
        lastNote = at;
        armed = false;
        struck = null;
      }
    });
    const end = window.setTimeout(() => {
      const ms = fitLatency(clicks, heard);
      if (ms !== null) saveLatency(ms);
      setLagMs(ms);
      setTiming("done");
    }, TAP_LEAD_S * 1000 + (CLICKS * 60000) / CLICK_BPM + 600);
    return () => {
      off();
      window.clearTimeout(end);
      shots.stopAll();
    };
  }, [timing, listening, subscribe, setup]);

  useEffect(() => {
    if (timing !== "done" || !profile || stringCheck) return;
    const id = window.setTimeout(() => done.current(profile), SHOW_MS);
    return () => window.clearTimeout(id);
  }, [timing, profile, stringCheck]);

  const toggleStringCheck = () => {
    stopAudit();
    setStringEst(null);
    setStringCheck((v) => !v);
  };

  const runAudit = () => {
    if (!listening || auditRunning) return;
    auditHandle.current?.cancel();
    setAuditRunning(true);
    setAuditProgress({ step: 0, total: 14 });
    auditHandle.current = startTimingAudit(input, {
      onProgress: (s, total) => setAuditProgress({ step: s, total }),
      onDone: (res) => {
        auditHandle.current = null;
        setAuditRunning(false);
        setAuditProgress(null);
        setAuditResult(res);
      },
    });
  };

  const stopAudit = () => {
    auditHandle.current?.cancel();
    auditHandle.current = null;
    setAuditRunning(false);
    setAuditProgress(null);
  };

  const panel = useRef<HTMLDivElement>(null);
  useDialogFocus(panel); // the room itself listens for Escape

  const say = !listening
    ? input.status === "starting"
      ? "Opening the input…"
      : (input.error ?? "I can't hear you yet.")
    : stringCheck
      ? stringEst
        ? `${noteLabel(stringEst.midi)} · string ${STRING_NAMES[stringEst.string]} ${stringEst.fret === 0 ? "open" : `fret ${stringEst.fret}`} (${Math.round(stringEst.confidence * 100)}%)`
        : "Play the same note on different strings (e.g. E4 on e·0, B·5, G·9)."
    : auditRunning
      ? `Testing speakers into mic… ${auditProgress ? `${auditProgress.step} / ${auditProgress.total}` : ""}`
      : timing === "play"
      ? "A note with each click."
      : timing === "done"
        ? lagMs === null
          ? "Timing: not measured."
          : `Timing: ${lagMs} ms`
    : step < 0
      ? "Quiet for a moment."
      : step > 5
        ? profile?.stringModel?.calibrated
          ? "Got it. Tuning and string timbre learned."
          : "Got it. I know your guitar now."
        : again
          ? `That wasn't it. Open string: ${SPOKEN[step]}.`
          : `Pick ${SPOKEN[step]}, open. Let it ring.`;
  const mark = (i: number): Mark => (step > i ? "ok" : step === i ? (again ? "again" : "now") : "todo");

  const activeModel = getActiveStringModel();

  return (
    <div className="ss-cal" ref={panel} tabIndex={-1} role="dialog" aria-label="calibration">
      <p className="ss-kicker">{stringCheck ? "Acoustic string detection" : "Before we play"}</p>
      <h1 className="ss-display">{stringCheck ? "String timbre check" : "Let me hear your guitar"}</h1>
      {stringCheck ? (
        <div className="ss-cal-strcheck">
          <div className="ss-pad-strings ss-cal-strings">
            {[0, 1, 2, 3, 4, 5].map((s) => {
              const cand = stringEst?.candidates.find((c) => c.string === s) ?? null;
              const isWinner = stringEst?.string === s;
              const pct = cand ? Math.round(cand.prob * 100) : 0;
              return (
                <div
                  key={s}
                  className={`ss-pad-row ss-cal-row ss-cal-str-row ${isWinner ? "is-hit" : cand ? "is-cand" : "is-todo"}`}
                  style={{ "--p": (cand ? cand.prob : 0).toFixed(3) } as CSSProperties}
                >
                  <span className="ss-pad-note">{STRING_NAMES[s]}</span>
                  <span className="ss-pad-string" style={{ height: 1 + (5 - s) * 0.5 }} />
                  <span className="ss-pad-label">
                    {cand ? (
                      <em>
                        {cand.fret === 0 ? "open" : `fret ${cand.fret}`} · {pct}%
                      </em>
                    ) : null}
                  </span>
                </div>
              );
            })}
          </div>
          <p className="ss-cal-audit-res">
            {activeModel.calibrated ? "Calibrated guitar timbre" : "Stock guitar prior (calibrate open strings to fit your guitar)"}
            {stringEst ? ` · β ${formatBeta(stringEst.beta)}${stringEst.hiLoDb !== null ? ` · tilt ${stringEst.hiLoDb.toFixed(1)} dB` : ""} · ${stringEst.frames}f` : ""}
          </p>
        </div>
      ) : (
        <div className="ss-pad-strings ss-cal-strings">
          {[5, 4, 3, 2, 1, 0].map((i) => {
            const r = profile?.strings[i];
            return (
              <div key={i} className={`ss-pad-row ss-cal-row is-${mark(i)}`} ref={(el) => (fill.current[i] = el)}>
                <span className="ss-pad-note">{NAMES[i]}</span>
                <span className="ss-pad-string" style={{ height: 1 + i * 0.5 }}>
                  {r && r.cents !== null ? <i className={Math.abs(r.cents) > 12 ? "is-off" : ""} style={{ left: `${50 + Math.max(-48, Math.min(48, r.cents))}%` }} /> : null}
                </span>
                <span className="ss-pad-label">
                  {r ? (
                    <em>{r.cents === null ? "" : Math.abs(r.cents) <= 12 ? "in tune" : `${Math.abs(r.cents)} cents ${r.cents < 0 ? "flat" : "sharp"}`}</em>
                  ) : mark(i) === "ok" ? (
                    <svg className="ss-cal-tick" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M5 12.5 L10 17.5 L19 7" pathLength={1} />
                    </svg>
                  ) : null}
                </span>
              </div>
            );
          })}
        </div>
      )}
      <p className="ss-say" key={say} aria-live="polite">
        {say}
      </p>
      {micOpen || !listening || input.error ? (
        <div className="ss-cal-mic">
          <InputBar input={input} />
        </div>
      ) : null}
      {auditResult && !stringCheck ? (
        <p className="ss-cal-audit-res">
          {auditResult.verdict === "insufficient"
            ? `Self-test heard ${auditResult.matched}/${auditResult.sent} clicks (${auditResult.timingSource}) — turn speakers up near mic to measure pipeline noise.`
            : `Pipeline (${auditResult.timingSource}): ±${auditResult.rmsScatterMs} ms RMS (MAD ${auditResult.madScatterMs} ms, delay ${auditResult.medianOffsetMs} ms, ${auditResult.matched}/${auditResult.sent}) · ${auditResult.verdict}`}
        </p>
      ) : null}
      {profile && !stringCheck ? (
        <div className="ss-cal-actions">
          {listening && !input.error ? (
            <button type="button" className="ss-cal-skip" aria-expanded={micOpen} onClick={() => setMicOpen((v) => !v)}>
              {micOpen ? "hide mic setup" : activeDeviceLabel ? `mic setup · ${activeDeviceLabel}` : "mic setup"}
            </button>
          ) : null}
          {listening ? (
            <button type="button" className="ss-cal-skip" onClick={toggleStringCheck}>
              check string detection
            </button>
          ) : null}
        </div>
      ) : (
        <div className="ss-cal-actions">
          {listening && !input.error ? (
            <button type="button" className="ss-cal-skip" aria-expanded={micOpen} onClick={() => setMicOpen((v) => !v)}>
              {micOpen ? "hide mic setup" : activeDeviceLabel ? `mic setup · ${activeDeviceLabel}` : "mic setup"}
            </button>
          ) : null}
          {listening ? (
            <button type="button" className="ss-cal-skip" onClick={toggleStringCheck}>
              {stringCheck ? "back to calibration" : "check string detection"}
            </button>
          ) : null}
          {listening && !stringCheck ? (
            <button type="button" className="ss-cal-skip" onClick={auditRunning ? stopAudit : runAudit}>
              {auditRunning ? "stop timing test" : "test timing pipeline"}
            </button>
          ) : null}
          <button type="button" className="ss-cal-skip" onClick={() => { stopAudit(); onDone(profile); }}>
            {profile ? "done" : "not now"}
          </button>
        </div>
      )}
    </div>
  );
}
