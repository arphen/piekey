import { useCallback, useEffect, useRef, useState } from "react";
import * as Tone from "tone";
import { QRCodeSVG } from "qrcode.react";
import { ensureAudio } from "../audio/context";
import { ctxToPerf, fitLatency, inputLag, LATENCY_CHANGE_EVENT, loadLatency, outputDelayMs, saveLatency } from "../audio/latency";
import { clickBuffer, OneShots } from "../audio/samples";
import { createAttacks } from "../listen/attacks";
import { midiOf } from "../listen/pitch";
import { isLocalhostName, routeLabel } from "../listen/remoteMic";
import type { InputApi, RemoteMicApi } from "../listen/useInput";
import { saveLooperOffsetTrim, saveLooperRoundTripMs } from "../looper/presets";
import { pitchClassToName } from "../musicTheory";
import { muteNav } from "../nav/useGuitarNav";
import { Glyph } from "./Glyph";
import "../listen/remote-mic.css";

const noteLabel = (midi: number) => `${pitchClassToName(midi).replace("#", "♯")}${Math.floor(midi / 12) - 1}`;
const CALIB_CLICKS = 10;
const CALIB_BPM = 75; // 800 ms/beat: room for up to 620 ms wireless latency without colliding with the next click
const CALIB_LEAD_S = 0.9;
const CALIB_GAP_MS = 240;

export default function RemoteMicModal({
  input,
  remoteMic,
  onClose,
}: {
  input: InputApi;
  remoteMic: RemoteMicApi;
  onClose(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const fillRef = useRef<HTMLSpanElement>(null);
  const heardRef = useRef<{ midi: number; t: number } | null>(null);
  const [heard, setHeard] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [measuredLag, setMeasuredLag] = useState<number | null>(() => loadLatency());
  const [calibrating, setCalibrating] = useState<{ played: number; total: number; heard: number } | null>(null);
  const calibStopRef = useRef<(() => void) | null>(null);
  const onLocalhost = typeof location !== "undefined" && isLocalhostName(location.hostname);
  const connected = remoteMic.status === "connected";

  useEffect(() => {
    dialog.current?.showModal();
    return muteNav();
  }, []);

  useEffect(() => {
    const sync = () => setMeasuredLag(loadLatency());
    sync();
    window.addEventListener(LATENCY_CHANGE_EVENT, sync);
    return () => window.removeEventListener(LATENCY_CHANGE_EVENT, sync);
  }, [connected, input.deviceId]);

  const stopCalib = useCallback(() => {
    calibStopRef.current?.();
    calibStopRef.current = null;
    setCalibrating(null);
  }, []);

  useEffect(() => () => { calibStopRef.current?.(); }, []);

  const startCalib = useCallback(() => {
    if (!connected || input.status !== "listening") return;
    stopCalib();
    setNotice(null);
    let cancelled = false;
    let offInput: (() => void) | null = null;
    let progressTimer: number | null = null;
    let finishTimer: number | null = null;
    const shots = new OneShots();

    const cleanup = () => {
      cancelled = true;
      offInput?.();
      offInput = null;
      if (progressTimer !== null) window.clearInterval(progressTimer);
      if (finishTimer !== null) window.clearTimeout(finishTimer);
      shots.stopAll();
    };
    calibStopRef.current = cleanup;
    setCalibrating({ played: 0, total: CALIB_CLICKS, heard: 0 });

    void (async () => {
      try {
        ensureAudio();
        await Tone.start();
        if (cancelled) return;
        const ctx = Tone.getContext().rawContext as AudioContext;
        if (ctx.state !== "running") await ctx.resume().catch(() => undefined);
        if (cancelled) return;

        const spb = 60 / CALIB_BPM;
        const t0 = ctx.currentTime + CALIB_LEAD_S;
        const clicks: number[] = [];
        for (let i = 0; i < CALIB_CLICKS; i++) {
          const at = t0 + i * spb;
          shots.play(clickBuffer(i % 4 === 0), Tone.getDestination(), at, i % 4 === 0 ? 0.85 : 0.65);
          clicks.push(ctxToPerf(ctx, at));
        }

        const heardTimes: number[] = [];
        const attacks = createAttacks();
        let floor = Infinity;
        let lastAt = -Infinity;
        offInput = input.subscribe((f) => {
          const found = attacks(f);
          let hitAt: number | null = null;
          if (found.length > 0) {
            const candidate = found[found.length - 1].at;
            if (candidate - lastAt > CALIB_GAP_MS) hitAt = candidate;
          } else if (f.rms > floor * 2.1 && f.rms > 0.012 && f.now - lastAt > CALIB_GAP_MS) {
            hitAt = f.now;
          }
          floor = Math.min(floor * 1.02, f.rms || floor);
          if (hitAt !== null) {
            lastAt = hitAt;
            heardTimes.push(hitAt);
          }
        });

        progressTimer = window.setInterval(() => {
          const elapsed = ctx.currentTime - t0;
          const played = Math.max(0, Math.min(CALIB_CLICKS, Math.floor(elapsed / spb) + 1));
          setCalibrating({ played, total: CALIB_CLICKS, heard: heardTimes.length });
        }, 70);

        finishTimer = window.setTimeout(() => {
          const ms = fitLatency(clicks, heardTimes);
          const outMs = outputDelayMs(ctx);
          cleanup();
          calibStopRef.current = null;
          setCalibrating(null);
          if (ms !== null) {
            const loopRt = Math.max(0, Math.min(650, Math.round(outMs + ms)));
            saveLatency(ms);
            saveLooperRoundTripMs(loopRt);
            saveLooperOffsetTrim(0);
            setMeasuredLag(ms);
            setNotice(`Timing calibrated: ${ms} ms input lag (${loopRt} ms looper sync) — saved for this phone mic.`);
          } else {
            setNotice("Could not lock onto a steady pulse. Hold your phone closer to the speakers (or pluck louder on each click) and try again.");
          }
        }, Math.round((CALIB_LEAD_S + CALIB_CLICKS * spb + 0.7) * 1000));
      } catch {
        cleanup();
        calibStopRef.current = null;
        setCalibrating(null);
        setNotice("Audio could not start for calibration. Try again.");
      }
    })();
  }, [connected, input, stopCalib]);

  const { subscribe } = input;
  useEffect(() => {
    if (!connected || input.status !== "listening") return;
    return subscribe((frame) => {
      const midi = midiOf(frame);
      if (midi !== null) heardRef.current = { midi, t: frame.now };
    });
  }, [connected, input.status, subscribe]);

  useEffect(() => {
    if (!connected) {
      if (fillRef.current) fillRef.current.style.transform = "scaleX(0)";
      setHeard(null);
      return;
    }
    let shown: number | null = null;
    const id = window.setInterval(() => {
      const lvl = input.level.current;
      if (fillRef.current) fillRef.current.style.transform = `scaleX(${lvl.toFixed(3)})`;
      const h = heardRef.current;
      const midi = h && performance.now() - h.t < 400 ? h.midi : null;
      if (midi !== shown) setHeard((shown = midi));
    }, 100);
    return () => window.clearInterval(id);
  }, [connected, input.level]);

  const copyLink = () => {
    if (!remoteMic.inviteUrl) return;
    void navigator.clipboard
      .writeText(remoteMic.inviteUrl)
      .then(() => setNotice("Link copied. Open it on your phone."))
      .catch(() => setNotice("Copy the link from the field below."));
  };

  const routeSummary =
    remoteMic.rttMs !== null
      ? `${routeLabel(remoteMic.route)} · ${remoteMic.rttMs} ms`
      : routeLabel(remoteMic.route);

  return (
    <dialog
      ref={dialog}
      className="rm-dialog"
      aria-labelledby="rm-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="rm-head">
        <Glyph name="phone" size={22} />
        <h2 id="rm-title">Phone microphone</h2>
        <button type="button" className="rm-close" onClick={onClose} aria-label="Close phone microphone setup">
          <Glyph name="close" size={19} />
        </button>
      </div>

      <p className="rm-lead">
        Use your phone’s mic for acoustic guitar instead of this computer’s mic. Audio streams directly peer-to-peer over Wi-Fi via WebRTC.
      </p>

      {onLocalhost && !connected ? (
        <label className="rm-address">
          <span>App HTTPS address on your phone</span>
          <input
            type="url"
            placeholder="https://…"
            value={remoteMic.appUrl}
            onChange={(event) => remoteMic.setAppUrl(event.target.value)}
            disabled={remoteMic.status === "starting"}
          />
        </label>
      ) : null}

      {remoteMic.status === "starting" ? (
        <div className="rm-progress" role="status">
          <Glyph name="sync" size={18} />
          <span>Opening wireless mic link…</span>
        </div>
      ) : null}

      {remoteMic.status === "waiting" && remoteMic.inviteUrl ? (
        <div className="rm-qr-block">
          <div className="rm-qr">
            <QRCodeSVG value={remoteMic.inviteUrl} size={220} level="M" marginSize={2} />
          </div>
          <p>Scan with your phone’s camera, then tap Start microphone.</p>
          <small>
            Keep your phone on the same Wi-Fi as this computer (mobile data blocks direct STUN without a TURN relay).
            {remoteMic.expiresAt ? ` · Expires ${new Date(remoteMic.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : ""}
          </small>
          <div className="rm-link-row">
            <input
              aria-label="Phone microphone link"
              readOnly
              value={remoteMic.inviteUrl}
              onFocus={(event) => event.target.select()}
            />
            <button type="button" className="rm-btn" onClick={copyLink}>
              <Glyph name="copy" size={15} />
              <span>Copy</span>
            </button>
          </div>
        </div>
      ) : null}

      {connected ? (
        <div className="rm-live-box" role="status">
          <div className="rm-live-head">
            <span className={`rm-dot ${remoteMic.phoneMuted ? "is-muted" : ""}`} aria-hidden="true" />
            <span>{remoteMic.phoneName ?? "Phone"} connected</span>
            <span className="rm-live-route">{routeSummary}</span>
          </div>
          <div className="rm-meter-row">
            <span className="rm-meter" aria-hidden="true">
              <span ref={fillRef} />
            </span>
            <span className="rm-note" title="Note heard from phone mic">
              {heard !== null ? noteLabel(heard) : "—"}
            </span>
          </div>
          {calibrating ? (
            <div className="rm-calib-live" role="status">
              <span>
                Calibrating timing… click {calibrating.played}/{calibrating.total} · {calibrating.heard} heard
              </span>
              <small>Hold your phone near the speakers, or pluck/clap right on each click.</small>
            </div>
          ) : remoteMic.phoneMuted ? (
            <p className="rm-warn">Muted on your phone — tap Unmute on the phone to hear your guitar.</p>
          ) : (
            <p className="rm-tip">
              {measuredLag !== null
                ? `Audio timing calibrated (${measuredLag} ms input lag). Re-calibrate if you switch speakers or headphones.`
                : `Audio timing not calibrated yet (guessing ~${inputLag()} ms — wireless mic delay is much higher than network ping). Tap Calibrate timing below.`}
            </p>
          )}
        </div>
      ) : null}

      {remoteMic.error ? (
        <p className="rm-error" role="alert">
          {remoteMic.error}
        </p>
      ) : null}
      {notice ? (
        <p className="rm-notice" role="status">
          {notice}
        </p>
      ) : null}

      <div className="rm-actions">
        {connected ? (
          <>
            {calibrating ? (
              <button type="button" className="rm-btn is-danger" onClick={stopCalib}>
                <Glyph name="close" size={16} />
                <span>Cancel calibration</span>
              </button>
            ) : (
              <button
                type="button"
                className={`rm-btn ${measuredLag === null ? "is-primary" : ""}`}
                disabled={remoteMic.phoneMuted || input.status !== "listening"}
                onClick={startCalib}
              >
                <Glyph name="clock" size={16} />
                <span>{measuredLag === null ? "Calibrate timing" : `Re-calibrate (${measuredLag} ms)`}</span>
              </button>
            )}
            <button type="button" className={`rm-btn ${measuredLag !== null && !calibrating ? "is-primary" : ""}`} onClick={() => { stopCalib(); onClose(); }}>
              <Glyph name="check" size={16} />
              <span>Done</span>
            </button>
            <button
              type="button"
              className="rm-btn is-danger"
              onClick={() => {
                stopCalib();
                remoteMic.disconnect();
                setNotice(null);
              }}
            >
              Disconnect phone
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="rm-btn is-primary"
              disabled={remoteMic.status === "starting"}
              onClick={() => {
                setNotice(null);
                void remoteMic.startHosting();
              }}
            >
              <Glyph name="phone" size={16} />
              <span>{remoteMic.inviteUrl ? "New QR code" : "Generate QR code"}</span>
            </button>
            {remoteMic.status === "waiting" || remoteMic.status === "starting" ? (
              <button
                type="button"
                className="rm-btn"
                onClick={() => {
                  remoteMic.cancelHosting();
                  onClose();
                }}
              >
                Cancel
              </button>
            ) : (
              <button type="button" className="rm-btn" onClick={onClose}>
                Close
              </button>
            )}
          </>
        )}
      </div>
    </dialog>
  );
}
