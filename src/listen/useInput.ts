import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createClockAnchor, LATENCY_CHANGE_EVENT, loadLatency } from "../audio/latency";
import { rootMeanSquare } from "../pitchDetection";
import { setInputSetup } from "../audio/setup";
import { loadDevicePreferences, saveDevicePreferences } from "../sync/devices";
import type { Attack } from "./attacks";
import { attachAttackWorklet, type AttachedAttackWorklet } from "./attackWorklet";
import { applyProfile, loadProfile } from "./calibration";
import { startRemoteMicCalibration, type RemoteCalibHandle, type RemoteCalibProgress } from "./remoteCalib";
import {
  createRemoteMicHost,
  REMOTE_MIC_DEVICE_ID,
  type RemoteCalibState,
  type RemoteLooperAction,
  type RemoteLooperState,
  type RemoteMicHost,
  type RemoteMicRoute,
} from "./remoteMic";
import { savedOutput, SYSTEM_OUTPUT, restoreOutput } from "../audio/output";

// Audio input shared by every listening feature. Remembers the chosen device and prefers an
// audio interface (Scarlett / Focusrite) over the built-in mic. Interfaces put each input jack on
// its own channel, so both channels are read and the louder one wins: the guitar can sit in
// either jack.
//
// Devices come and go (a cable pulled, the interface switched off and on). When the one in use
// disappears the input falls back to whatever is there, and when the preferred one is back it is
// taken up again, without a reload and without a click.
//
// A wireless phone microphone (remoteMic.ts) feeds the exact same Web Audio + AttackWorklet graph
// so every feature (practice, tuner, looper, studio, calibration) works with it identically.

export interface InputFrame {
  buf: Float32Array; // newest `fftSize` samples of the louder channel
  sampleRate: number;
  now: number; // performance.now()
  rms: number;
  channels?: readonly Float32Array[]; // raw per-channel buffers (e.g. Ch 1 / Ch 2 on a 2i2 interface)
  channelRms?: readonly number[]; // per-channel RMS corresponding to `channels`
  attacks?: readonly Attack[]; // audio-thread stamped attacks since the previous frame (when AudioWorklet is active)
  timingSource?: "worklet" | "analyser";
}

export type InputStatus = "idle" | "starting" | "listening" | "error";
export type RemoteMicStatus = "idle" | "starting" | "waiting" | "connected" | "error";

export interface RemoteMicApi {
  status: RemoteMicStatus;
  inviteUrl: string | null;
  expiresAt: number | null;
  phoneName: string | null;
  rttMs: number | null;
  route: RemoteMicRoute;
  phoneMuted: boolean;
  error: string | null;
  appUrl: string;
  setAppUrl(url: string): void;
  startHosting(): Promise<void>;
  cancelHosting(): void;
  disconnect(): void;
  calibrating: RemoteCalibProgress | null;
  calibMessage: string | null;
  startCalibration(): void;
  cancelCalibration(): void;
  subscribeLooperCommand(fn: (action: RemoteLooperAction) => void): () => void;
  publishLooperState(state: RemoteLooperState | null): void;
  subscribePlacement(fn: (onGuitar: boolean) => void): () => void;
}

export interface InputApi {
  status: InputStatus;
  error: string | null;
  devices: { id: string; label: string }[];
  deviceId: string | null;
  setDeviceId(id: string): void;
  start(): Promise<void>;
  stop(): void;
  level: { current: number }; // 0..1, polled by the meter; not React state, so listening never re-renders the app
  subscribe(fn: (frame: InputFrame) => void): () => void;
  paused: boolean; // the browser holds audio until the next click or key press
  autoStart(): void; // start only if the browser already allows the input (no permission prompt)
  stream?(): MediaStream | null; // the open input, for recording a take
  timingSource?: "worklet" | "analyser";
  remoteMic?: RemoteMicApi;
}

const DEVICE_STORAGE = "guitar-input";
const INTERFACE_LABEL = /scarlett|focusrite|2i2|interface|usb audio/i;

function savedDevice(): string | null {
  try {
    const stored = localStorage.getItem(DEVICE_STORAGE);
    return stored && stored !== REMOTE_MIC_DEVICE_ID ? stored : null;
  } catch {
    return null;
  }
}

function saveDevice(id: string) {
  if (id === REMOTE_MIC_DEVICE_ID) return;
  try {
    localStorage.setItem(DEVICE_STORAGE, id);
  } catch {
    // preference only
  }
}

async function audioInputs(): Promise<{ id: string; label: string }[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const all = await navigator.mediaDevices.enumerateDevices();
  return all
    .filter((d) => d.kind === "audioinput" && d.deviceId !== "default" && d.deviceId !== "communications")
    .map((d, i) => ({ id: d.deviceId, label: d.label || `Input ${i + 1}` }));
}

/** What the browser's microphone failures mean for the player, and what to do about them. */
function inputErrorText(e: unknown): string {
  const name = e instanceof DOMException || e instanceof Error ? e.name : "";
  if (name === "NotAllowedError" || name === "SecurityError")
    return `The browser has blocked the microphone for ${location.host}. Click the lock icon in the address bar, allow the microphone, then reload.`;
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No audio input found. Check the cable or the system sound settings.";
  if (name === "NotReadableError") return "Another app is using the audio input. Close it and try again.";
  return e instanceof Error && e.message ? e.message : "Could not open the audio input.";
}

type RawAudioConstraints = MediaTrackConstraints & {
  voiceIsolation?: ConstrainBoolean;
};

async function openStream(
  deviceId: string | null,
  isStale: () => boolean,
): Promise<MediaStream | null> {
  const withRaw = (id: string | null): RawAudioConstraints => ({
    deviceId: id ? { exact: id } : undefined,
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    voiceIsolation: false,
    channelCount: { ideal: 2 },
  });
  const withBasicRaw = (id: string | null): MediaTrackConstraints => ({
    deviceId: id ? { exact: id } : undefined,
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
  });
  const attempts: MediaStreamConstraints[] = [];
  if (deviceId) {
    attempts.push({ audio: withRaw(deviceId), video: false });
    attempts.push({ audio: withBasicRaw(deviceId), video: false });
  }
  attempts.push({ audio: withRaw(null), video: false });
  attempts.push({ audio: withBasicRaw(null), video: false });
  attempts.push({ audio: { echoCancellation: false }, video: false });
  attempts.push({ audio: true, video: false });

  let lastError: unknown;
  for (const constraints of attempts) {
    try {
      return await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      if (isStale()) return null;
      lastError = err;
      const name = err instanceof DOMException || err instanceof Error ? err.name : "";
      // Stop immediately on explicit permission denial or busy hardware; fall back for unsupported constraints on mobile Safari.
      if (name === "NotAllowedError" || name === "SecurityError" || name === "NotReadableError") throw err;
    }
  }
  throw lastError;
}

const WAKE_EVENTS = ["pointerdown", "keydown", "touchend", "click"] as const;

function audioContextCtor(): typeof AudioContext {
  return window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext!;
}

export function useInput(opts: { fftSize: number; intervalMs: number }): InputApi {
  const [status, setStatus] = useState<InputStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [localDevices, setLocalDevices] = useState<{ id: string; label: string }[]>([]);
  const [deviceId, setDeviceState] = useState<string | null>(savedDevice);
  const [paused, setPaused] = useState(false);
  const [timingSource, setTimingSource] = useState<"worklet" | "analyser">("analyser");

  // Wireless phone mic state
  const [remoteStatus, setRemoteStatus] = useState<RemoteMicStatus>("idle");
  const [remoteInviteUrl, setRemoteInviteUrl] = useState<string | null>(null);
  const [remoteExpiresAt, setRemoteExpiresAt] = useState<number | null>(null);
  const [remotePhoneName, setRemotePhoneName] = useState<string | null>(null);
  const [remoteRttMs, setRemoteRttMs] = useState<number | null>(null);
  const [remoteRoute, setRemoteRoute] = useState<RemoteMicRoute>("unknown");
  const [remotePhoneMuted, setRemotePhoneMuted] = useState(false);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [remoteAppUrl, setRemoteAppUrlState] = useState(() => loadDevicePreferences().appUrl);

  const listeners = useRef(new Set<(frame: InputFrame) => void>());
  const level = useRef(0);
  const ctxRef = useRef<AudioContext | null>(null);
  const primedCtxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const remoteSinkRef = useRef<HTMLAudioElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const deviceRef = useRef(deviceId);
  const statusRef = useRef<InputStatus>("idle");
  statusRef.current = status;
  const nodesRef = useRef<AudioNode[]>([]);
  const workletRef = useRef<AttachedAttackWorklet | null>(null);
  const timingSourceRef = useRef<"worklet" | "analyser">("analyser");
  const lost = useRef(false); // the device went away while listening: come back when one is there
  const openRef = useRef<(wanted: string | null, reuse?: boolean) => Promise<void>>(async () => undefined);
  const generation = useRef(0);
  const wakeRef = useRef<(() => void) | null>(null);

  const remoteHostRef = useRef<RemoteMicHost | null>(null);
  const remoteActiveRef = useRef(false);
  const remoteAppUrlRef = useRef(remoteAppUrl);
  remoteAppUrlRef.current = remoteAppUrl;
  const looperCmdListeners = useRef(new Set<(action: RemoteLooperAction) => void>());
  const placementListeners = useRef(new Set<(onGuitar: boolean) => void>());
  const looperStateRef = useRef<RemoteLooperState | null>(null);
  const [remoteCalibrating, setRemoteCalibrating] = useState<RemoteCalibProgress | null>(null);
  const [remoteCalibMessage, setRemoteCalibMessage] = useState<string | null>(null);
  const remoteCalibRef = useRef<RemoteCalibHandle | null>(null);

  const disposeRemoteSink = useCallback(() => {
    const sink = remoteSinkRef.current;
    remoteSinkRef.current = null;
    if (!sink) return;
    try {
      sink.pause();
      sink.srcObject = null;
    } catch {
      /* ignore */
    }
  }, []);

  /** `keepContext`: only let go of the device, so a reconnect needs no new click. */
  const teardown = useCallback(
    (keepContext = false) => {
      generation.current++;
      if (wakeRef.current) {
        for (const evt of WAKE_EVENTS) window.removeEventListener(evt, wakeRef.current, true);
        wakeRef.current = null;
      }
      if (ctxRef.current) ctxRef.current.onstatechange = null;
      setPaused(false);
      setInputSetup(null);
      if (timerRef.current !== null) window.clearInterval(timerRef.current);
      timerRef.current = null;
      disposeRemoteSink();
      streamRef.current?.getTracks().forEach((t) => {
        t.onended = null;
        t.stop();
      });
      streamRef.current = null;
      workletRef.current?.dispose();
      workletRef.current = null;
      timingSourceRef.current = "analyser";
      setTimingSource("analyser");
      nodesRef.current.forEach((n) => n.disconnect());
      nodesRef.current = [];
      if (!keepContext) {
        void ctxRef.current?.close().catch(() => undefined);
        ctxRef.current = null;
      }
      level.current = 0;
    },
    [disposeRemoteSink],
  );

  /** Wire any `MediaStream` (local hardware or wireless WebRTC phone mic) into the shared Web Audio + AttackWorklet graph. */
  const attachStream = useCallback(
    (ctx: AudioContext, stream: MediaStream, setupDeviceId: string, token: number, isRemote: boolean) => {
      setInputSetup({ deviceId: setupDeviceId, sampleRate: ctx.sampleRate });
      // A different input (including a temporary fallback or phone mic) must not inherit another one's fit.
      applyProfile(loadProfile());

      if (isRemote && typeof document !== "undefined") {
        // Chromium's WebRTC audio pipeline stays muted/silent for MediaStreamAudioSourceNode unless
        // a muted <audio> element pulls frames from the remote MediaStream.
        const sink = document.createElement("audio");
        sink.srcObject = stream;
        sink.muted = true;
        remoteSinkRef.current = sink;
        void sink.play().catch(() => undefined);
      }

      const src = ctx.createMediaStreamSource(stream);
      // Raw non-AGC WebRTC phone mics arrive ~10–15 dB quieter than audio interfaces; lift cleanly in float32.
      const preGain = isRemote ? ctx.createGain() : null;
      if (preGain) preGain.gain.value = 3.2;
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 60;
      const split = ctx.createChannelSplitter(2);
      if (preGain) {
        src.connect(preGain);
        preGain.connect(hp);
      } else {
        src.connect(hp);
      }
      hp.connect(split);
      const analysers = [0, 1].map((ch) => {
        const a = ctx.createAnalyser();
        a.fftSize = opts.fftSize;
        a.smoothingTimeConstant = 0;
        split.connect(a, ch);
        return a;
      });
      // Without a way to the output, Safari may not run these nodes at all; this one lets nothing through
      const silent = ctx.createGain();
      silent.gain.value = 0;
      for (const a of analysers) a.connect(silent);
      silent.connect(ctx.destination);
      nodesRef.current = [...(preGain ? [src, preGain] : [src]), hp, split, ...analysers, silent];
      streamRef.current = stream;

      // Attach audio-thread AudioWorklet attack detector in parallel (falls back silently to analyser).
      const anchor = createClockAnchor(ctx);
      const pendingAttacks: Attack[] = [];
      void attachAttackWorklet(ctx, hp, (msg) => {
        if (generation.current !== token || ctxRef.current !== ctx) return;
        pendingAttacks.push({ at: anchor.toPerf(msg.ctxTime), strength: msg.strength, rise: msg.rise });
        if (pendingAttacks.length > 32) pendingAttacks.shift();
      }).then((attached) => {
        if (!attached) return;
        if (generation.current !== token || ctxRef.current !== ctx) {
          attached.dispose();
          return;
        }
        workletRef.current = attached;
        timingSourceRef.current = "worklet";
        setTimingSource("worklet");
      });

      // Still suspended (no click to ride on)? Resume on the next click or key press.
      const wake = () => {
        if (ctxRef.current === ctx && generation.current === token) void ctx.resume().catch(() => undefined);
      };
      const stateChanged = () => {
        if (ctxRef.current !== ctx || generation.current !== token) return;
        const waiting = ctx.state !== "running";
        setPaused(waiting);
        if (waiting && !wakeRef.current) {
          wakeRef.current = wake;
          for (const evt of WAKE_EVENTS) window.addEventListener(evt, wake, true);
        } else if (!waiting && wakeRef.current === wake) {
          for (const evt of WAKE_EVENTS) window.removeEventListener(evt, wake, true);
          wakeRef.current = null;
        }
      };
      ctx.onstatechange = stateChanged;
      stateChanged();
      // resume() can stay pending until a click. Install recovery first and never block opening.
      if (ctx.state !== "running") wake();

      const bufs = analysers.map(() => new Float32Array(opts.fftSize));
      const avg = [0, 0];
      timerRef.current = window.setInterval(() => {
        if (ctx.state !== "running") {
          level.current = 0;
          pendingAttacks.length = 0;
          return;
        }
        anchor.sample();
        let pick = 0;
        const rms = analysers.map((a, i) => {
          a.getFloatTimeDomainData(bufs[i]);
          const r = rootMeanSquare(bufs[i]);
          avg[i] = avg[i] * 0.8 + r * 0.2;
          return r;
        });
        if (avg[1] > avg[0] * 1.5) pick = 1;
        level.current = Math.min(1, Math.sqrt(rms[pick]) * 2.2);
        const srcMode = timingSourceRef.current;
        const drained = srcMode === "worklet" ? pendingAttacks.splice(0, pendingAttacks.length) : undefined;
        const frame: InputFrame = {
          buf: bufs[pick],
          sampleRate: ctx.sampleRate,
          now: performance.now(),
          rms: rms[pick],
          channels: bufs,
          channelRms: rms,
          attacks: drained,
          timingSource: srcMode,
        };
        listeners.current.forEach((fn) => fn(frame));
      }, opts.intervalMs);
      lost.current = false;
      statusRef.current = "listening";
      setStatus("listening");
    },
    [opts.fftSize, opts.intervalMs],
  );

  const closeRemoteHost = useCallback((resetUi = true) => {
    remoteCalibRef.current?.cancel();
    remoteCalibRef.current = null;
    setRemoteCalibrating(null);
    remoteActiveRef.current = false;
    const host = remoteHostRef.current;
    remoteHostRef.current = null;
    host?.close();
    if (primedCtxRef.current && primedCtxRef.current !== ctxRef.current) {
      void primedCtxRef.current.close().catch(() => undefined);
    }
    primedCtxRef.current = null;
    if (resetUi) {
      setRemoteStatus("idle");
      setRemoteInviteUrl(null);
      setRemoteExpiresAt(null);
      setRemotePhoneName(null);
      setRemoteRttMs(null);
      setRemoteRoute("unknown");
      setRemotePhoneMuted(false);
      setRemoteError(null);
    }
  }, []);

  const attachRemoteStream = useCallback(
    (stream: MediaStream, phoneName: string) => {
      const Ctor = audioContextCtor();
      const primed = primedCtxRef.current && primedCtxRef.current.state !== "closed" ? primedCtxRef.current : null;
      primedCtxRef.current = null;
      const reusable = !primed && ctxRef.current && ctxRef.current.state !== "closed" ? ctxRef.current : null;
      teardown(reusable !== null);
      const token = generation.current;
      const ctx = primed ?? reusable ?? new Ctor({ latencyHint: "interactive" });
      ctxRef.current = ctx;
      remoteActiveRef.current = true;
      deviceRef.current = REMOTE_MIC_DEVICE_ID;
      setDeviceState(REMOTE_MIC_DEVICE_ID);
      setError(null);
      setRemotePhoneName(phoneName);
      setRemoteStatus("connected");
      setRemoteError(null);

      // Refresh local device list in the background so switching back to hardware is always one click away.
      void audioInputs()
        .then((list) => {
          if (generation.current === token) setLocalDevices(list);
        })
        .catch(() => undefined);

      attachStream(ctx, stream, REMOTE_MIC_DEVICE_ID, token, true);
      remoteHostRef.current?.sendCalibState({
        running: false,
        played: 0,
        total: 10,
        heard: 0,
        measuredMs: loadLatency(),
      });
    },
    [attachStream, teardown],
  );

  const open = useCallback(
    async (wanted: string | null, reuse = false) => {
      const localWanted = wanted === REMOTE_MIC_DEVICE_ID ? savedDevice() : wanted;
      if (remoteHostRef.current || remoteActiveRef.current) {
        closeRemoteHost(true);
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        setStatus("error");
        setError(
          window.isSecureContext === false
            ? "Microphone access needs HTTPS. Open the secure app address on this device."
            : "This browser has no audio input API.",
        );
        return;
      }
      const kept = reuse && ctxRef.current && ctxRef.current.state !== "closed" ? ctxRef.current : null;
      teardown(kept !== null);
      const token = generation.current;
      statusRef.current = "starting";
      setStatus("starting");
      setError(null);
      // The context is made here, inside the click, before any await: one made after the
      // permission prompt can lose the click and stay suspended, hearing only silence.
      // A reconnect has no click to ride on, so it keeps the context it already has.
      const Ctor = audioContextCtor();
      const ctx = kept ?? new Ctor({ latencyHint: "interactive" });
      ctxRef.current = ctx;
      // Call resume() synchronously inside the tap gesture so iOS Safari unlocks audio immediately.
      if (ctx.state !== "running") void ctx.resume().catch(() => undefined);
      const isStale = () => generation.current !== token || ctxRef.current !== ctx;
      let opened: MediaStream | null = null;
      try {
        let stream = await openStream(localWanted, isStale);
        if (!stream || isStale()) {
          stream?.getTracks().forEach((t) => t.stop());
          return;
        }
        opened = stream;
        // Labels only show up after permission: now pick the interface if nothing was chosen yet.
        const list = await audioInputs();
        if (isStale()) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        setLocalDevices(list);
        // Devices only have their real ids once this permission is given: the output chosen before can be found now
        if (savedOutput() !== SYSTEM_OUTPUT) void restoreOutput();
        const openedId = stream.getAudioTracks()[0]?.getSettings().deviceId ?? null;
        if (!localWanted || !list.some((d) => d.id === localWanted)) {
          const iface = list.find((d) => INTERFACE_LABEL.test(d.label));
          if (iface && iface.id !== openedId) {
            stream.getTracks().forEach((t) => t.stop());
            const next = await openStream(iface.id, isStale);
            if (!next || isStale()) {
              next?.getTracks().forEach((t) => t.stop());
              return;
            }
            stream = next;
            opened = stream;
          }
        }
        if (isStale()) {
          // stopped or restarted while waiting for the browser
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const activeId = stream.getAudioTracks()[0]?.getSettings().deviceId ?? openedId;
        if (activeId) {
          deviceRef.current = activeId;
          setDeviceState(activeId);
        }
        // the device went away under us (unplugged): take whatever is there now
        const track = stream.getAudioTracks()[0];
        if (track)
          track.onended = () => {
            if (streamRef.current !== stream || remoteActiveRef.current) return;
            lost.current = true;
            void openRef.current(savedDevice(), true);
          };

        attachStream(ctx, stream, activeId ?? localWanted ?? "default", token, false);
      } catch (e) {
        opened?.getTracks().forEach((t) => t.stop());
        // A rejected request from an old open must not tear down the newer input.
        if (generation.current !== token || ctxRef.current !== ctx) return;
        teardown();
        statusRef.current = "error";
        setStatus("error");
        setError(inputErrorText(e));
      }
    },
    [attachStream, closeRemoteHost, teardown],
  );

  openRef.current = open;
  const start = useCallback(async () => {
    const ctx = ctxRef.current;
    if (statusRef.current === "listening" && ctx && ctx.state !== "running" && ctx.state !== "closed") {
      void ctx.resume().catch(() => undefined);
      return;
    }
    await open(deviceRef.current === REMOTE_MIC_DEVICE_ID ? savedDevice() : deviceRef.current);
  }, [open]);

  const autoStart = useCallback(() => {
    if (statusRef.current !== "idle" || remoteActiveRef.current) return;
    const perms = navigator.permissions;
    if (!perms?.query) return;
    perms
      .query({ name: "microphone" as PermissionName })
      .then((p) => {
        if (p.state === "granted" && statusRef.current === "idle" && !remoteActiveRef.current) void open(deviceRef.current);
      })
      .catch(() => undefined);
  }, [open]);

  const stop = useCallback(() => {
    lost.current = false;
    if (remoteHostRef.current || remoteActiveRef.current) {
      closeRemoteHost(true);
      const local = savedDevice();
      deviceRef.current = local;
      setDeviceState(local);
    }
    teardown();
    statusRef.current = "idle";
    setStatus("idle");
    setError(null);
  }, [closeRemoteHost, teardown]);

  const setDeviceId = useCallback(
    (id: string) => {
      if (id === REMOTE_MIC_DEVICE_ID) return;
      deviceRef.current = id;
      setDeviceState(id);
      saveDevice(id);
      if (remoteActiveRef.current || statusRef.current === "listening" || statusRef.current === "starting") {
        void open(id);
      }
    },
    [open],
  );

  const setRemoteAppUrl = useCallback((url: string) => {
    remoteAppUrlRef.current = url;
    setRemoteAppUrlState(url);
  }, []);

  const startHosting = useCallback(async () => {
    closeRemoteHost(true);
    setRemoteStatus("starting");
    setRemoteError(null);

    // Prime an AudioContext inside the user's click gesture so when the phone connects seconds
    // later, audio starts flowing immediately without needing another laptop click.
    try {
      const Ctor = audioContextCtor();
      if (Ctor && (!ctxRef.current || ctxRef.current.state === "closed")) {
        const primed = new Ctor({ latencyHint: "interactive" });
        primedCtxRef.current = primed;
        void primed.resume().catch(() => undefined);
      } else if (ctxRef.current && ctxRef.current.state !== "running" && ctxRef.current.state !== "closed") {
        void ctxRef.current.resume().catch(() => undefined);
      }
    } catch {
      // Optional unlock; attachStream still installs wake recovery if suspended.
    }

    const prefs = loadDevicePreferences();
    const targetUrl = (remoteAppUrlRef.current || prefs.appUrl || `${location.origin}${location.pathname}`).trim();
    const host = createRemoteMicHost({
      hostName: prefs.name,
      onStream: (stream, { phoneName }) => {
        if (remoteHostRef.current !== host) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        attachRemoteStream(stream, phoneName);
      },
      onMetrics: ({ rttMs, route }) => {
        if (remoteHostRef.current !== host) return;
        setRemoteRttMs(rttMs);
        setRemoteRoute(route);
      },
      onPhoneMute: (muted) => {
        if (remoteHostRef.current !== host) return;
        setRemotePhoneMuted(muted);
      },
      onLooperCommand: (action) => {
        if (remoteHostRef.current !== host) return;
        looperCmdListeners.current.forEach((fn) => fn(action));
      },
      onPlacement: (onGuitar) => {
        if (remoteHostRef.current !== host) return;
        placementListeners.current.forEach((fn) => fn(onGuitar));
      },
      onCalibrate: (cancel) => {
        if (remoteHostRef.current !== host) return;
        if (cancel) cancelRemoteCalibrationRef.current();
        else startRemoteCalibrationRef.current();
      },
      onDisconnect: ({ intentional, message }) => {
        if (remoteHostRef.current !== host) return;
        remoteActiveRef.current = false;
        setRemotePhoneMuted(false);
        setRemoteRttMs(null);
        setRemoteRoute("unknown");
        if (intentional) {
          closeRemoteHost(true);
          const local = savedDevice();
          deviceRef.current = local;
          setDeviceState(local);
          teardown();
          statusRef.current = "idle";
          setStatus("idle");
          setError(null);
        } else {
          // Unexpected drop: keep the host open in "waiting" so the phone can tap Reconnect,
          // and do NOT silently fall back to the noisy laptop mic.
          teardown(true);
          statusRef.current = "error";
          setStatus("error");
          setError(message);
          setRemoteStatus("waiting");
          setRemoteError(message);
        }
      },
      onError: (err) => {
        if (remoteHostRef.current !== host) return;
        setRemoteError(err.message);
      },
    });
    remoteHostRef.current = host;
    if (looperStateRef.current) host.sendLooperState(looperStateRef.current);

    try {
      const { invite, url } = await host.start(targetUrl);
      if (remoteHostRef.current !== host) {
        host.close();
        return;
      }
      // Remember valid HTTPS appUrl for future Phone Mic and Devices pairings.
      try {
        const cleanUrl = new URL(targetUrl).href;
        if (cleanUrl !== prefs.appUrl) saveDevicePreferences({ ...prefs, appUrl: cleanUrl });
      } catch {
        /* preference only */
      }
      setRemoteInviteUrl(url);
      setRemoteExpiresAt(invite.expiresAt);
      setRemoteStatus("waiting");
    } catch (err) {
      if (remoteHostRef.current !== host) return;
      closeRemoteHost(false);
      setRemoteInviteUrl(null);
      setRemoteExpiresAt(null);
      setRemoteStatus("error");
      setRemoteError(err instanceof Error ? err.message : "Could not start phone microphone pairing.");
    }
  }, [attachRemoteStream, closeRemoteHost, teardown]);

  const cancelHosting = useCallback(() => {
    if (!remoteActiveRef.current) {
      closeRemoteHost(true);
    }
  }, [closeRemoteHost]);

  const disconnectRemote = useCallback(() => {
    const wasActive = remoteActiveRef.current;
    closeRemoteHost(true);
    if (wasActive) {
      const local = savedDevice();
      deviceRef.current = local;
      setDeviceState(local);
      teardown();
      statusRef.current = "idle";
      setStatus("idle");
      setError(null);
    }
  }, [closeRemoteHost, teardown]);

  useEffect(() => {
    const md = navigator.mediaDevices;
    if (!md?.addEventListener) return;
    const refresh = () => {
      void audioInputs()
        .then((list) => {
          setLocalDevices(list);
          if (remoteActiveRef.current || remoteHostRef.current) return; // also while a phone is being paired: opening an input would end that
          const st = statusRef.current;
          if (st === "starting" || st === "idle") return;
          // the device asked for, when it is there; else an interface, as when first opening
          const want = savedDevice();
          const preferred = (want && list.some((d) => d.id === want) ? want : null) ?? list.find((d) => INTERFACE_LABEL.test(d.label))?.id ?? null;
          const track = streamRef.current?.getAudioTracks()[0];
          const dead = st === "listening" && (!track || track.readyState === "ended");
          const better = st === "listening" && preferred !== null && preferred !== deviceRef.current;
          const retry = st === "error" && lost.current && list.length > 0;
          if (dead || better || retry) void openRef.current(preferred ?? want, true);
        })
        .catch(() => undefined);
    };
    md.addEventListener("devicechange", refresh);
    return () => md.removeEventListener("devicechange", refresh);
  }, []);

  const subscribe = useCallback((fn: (frame: InputFrame) => void) => {
    listeners.current.add(fn);
    return () => {
      listeners.current.delete(fn);
    };
  }, []);

  const pushCalibState = useCallback((state: RemoteCalibState) => {
    remoteHostRef.current?.sendCalibState(state);
  }, []);

  const cancelRemoteCalibration = useCallback(() => {
    remoteCalibRef.current?.cancel();
    remoteCalibRef.current = null;
    setRemoteCalibrating(null);
    pushCalibState({ running: false, played: 0, total: 10, heard: 0, measuredMs: loadLatency() });
  }, [pushCalibState]);

  const startRemoteCalibration = useCallback(() => {
    if (!remoteActiveRef.current || statusRef.current !== "listening") return;
    remoteCalibRef.current?.cancel();
    remoteCalibRef.current = null;
    setRemoteCalibMessage(null);
    const handle = startRemoteMicCalibration(subscribe, {
      onProgress: (p) => {
        setRemoteCalibrating(p);
        pushCalibState({ running: true, played: p.played, total: p.total, heard: p.heard, measuredMs: loadLatency() });
      },
      onDone: (res) => {
        if (remoteCalibRef.current === handle) remoteCalibRef.current = null;
        setRemoteCalibrating(null);
        setRemoteCalibMessage(res.message);
        pushCalibState({
          running: false,
          played: 10,
          total: 10,
          heard: 0,
          measuredMs: res.inputLagMs ?? loadLatency(),
          message: res.message,
        });
      },
    });
    remoteCalibRef.current = handle;
  }, [subscribe, pushCalibState]);

  const startRemoteCalibrationRef = useRef(startRemoteCalibration);
  startRemoteCalibrationRef.current = startRemoteCalibration;
  const cancelRemoteCalibrationRef = useRef(cancelRemoteCalibration);
  cancelRemoteCalibrationRef.current = cancelRemoteCalibration;

  useEffect(() => {
    const sync = () => {
      if (!remoteActiveRef.current || remoteCalibRef.current) return;
      pushCalibState({ running: false, played: 0, total: 10, heard: 0, measuredMs: loadLatency() });
    };
    window.addEventListener(LATENCY_CHANGE_EVENT, sync);
    return () => window.removeEventListener(LATENCY_CHANGE_EVENT, sync);
  }, [pushCalibState]);

  useEffect(
    () => () => {
      closeRemoteHost(false);
      teardown();
    },
    [closeRemoteHost, teardown],
  );

  const stream = useCallback(() => streamRef.current, []);

  const devices = useMemo(() => {
    if (remoteStatus === "connected") {
      return [{ id: REMOTE_MIC_DEVICE_ID, label: `${remotePhoneName ?? "Phone"} (wireless mic)` }, ...localDevices];
    }
    return localDevices;
  }, [localDevices, remotePhoneName, remoteStatus]);

  const subscribeLooperCommand = useCallback((fn: (action: RemoteLooperAction) => void) => {
    looperCmdListeners.current.add(fn);
    return () => {
      looperCmdListeners.current.delete(fn);
    };
  }, []);

  const publishLooperState = useCallback((state: RemoteLooperState | null) => {
    looperStateRef.current = state;
    remoteHostRef.current?.sendLooperState(state);
  }, []);

  const subscribePlacement = useCallback((fn: (onGuitar: boolean) => void) => {
    placementListeners.current.add(fn);
    return () => {
      placementListeners.current.delete(fn);
    };
  }, []);

  const remoteMic = useMemo<RemoteMicApi>(
    () => ({
      status: remoteStatus,
      inviteUrl: remoteInviteUrl,
      expiresAt: remoteExpiresAt,
      phoneName: remotePhoneName,
      rttMs: remoteRttMs,
      route: remoteRoute,
      phoneMuted: remotePhoneMuted,
      error: remoteError,
      appUrl: remoteAppUrl,
      setAppUrl: setRemoteAppUrl,
      startHosting,
      cancelHosting,
      disconnect: disconnectRemote,
      calibrating: remoteCalibrating,
      calibMessage: remoteCalibMessage,
      startCalibration: startRemoteCalibration,
      cancelCalibration: cancelRemoteCalibration,
      subscribeLooperCommand,
      publishLooperState,
      subscribePlacement,
    }),
    [
      remoteStatus,
      remoteInviteUrl,
      remoteExpiresAt,
      remotePhoneName,
      remoteRttMs,
      remoteRoute,
      remotePhoneMuted,
      remoteError,
      remoteAppUrl,
      setRemoteAppUrl,
      startHosting,
      cancelHosting,
      disconnectRemote,
      remoteCalibrating,
      remoteCalibMessage,
      startRemoteCalibration,
      cancelRemoteCalibration,
      subscribeLooperCommand,
      publishLooperState,
      subscribePlacement,
    ],
  );

  return useMemo(
    () => ({
      status,
      error,
      devices,
      deviceId,
      setDeviceId,
      start,
      stop,
      level,
      subscribe,
      paused,
      autoStart,
      stream,
      timingSource,
      remoteMic,
    }),
    [status, error, devices, deviceId, setDeviceId, start, stop, subscribe, paused, autoStart, stream, timingSource, remoteMic],
  );
}
