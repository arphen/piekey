// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currentInputSetup } from "../audio/setup";
import {
  buildRemoteMicUrl,
  createRemoteMicHost,
  createRemoteMicSender,
  decodeRemoteMicInvite,
  encodeRemoteMicInvite,
  optimizeGuitarOpusSdp,
  REMOTE_MIC_DEVICE_ID,
  REMOTE_MIC_PROTOCOL,
  type RemoteMicHost,
  type RemoteMicInvite,
  type RemoteMicSenderSession,
} from "../listen/remoteMic";
import { useInput, type InputApi } from "../listen/useInput";
import { openRawPhoneMic } from "../components/RemoteMicSender";

const network = vi.hoisted(() => {
  class Events {
    private listeners = new Map<string, ((...args: unknown[]) => void)[]>();
    on(event: string, listener: (...args: unknown[]) => void) {
      this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    }
    emit(event: string, ...args: unknown[]) {
      for (const listener of this.listeners.get(event) ?? []) listener(...args);
    }
  }

  const peers = new Map<string, FakePeer>();
  const lost = { type: null as string | null }; // messages of this type never arrive

  class FakeDataChannel extends Events {
    open = false;
    other?: FakeDataChannel;
    constructor(readonly peer: string, readonly metadata: unknown) {
      super();
    }
    send(payload: unknown) {
      const cloned = structuredClone(payload);
      if (lost.type && (payload as { type?: string }).type === lost.type) return;
      queueMicrotask(() => {
        if (this.other?.open) this.other.emit("data", cloned);
      });
    }
    close() {
      if (!this.open) return;
      this.open = false;
      this.emit("close");
      if (this.other?.open) {
        this.other.open = false;
        this.other.emit("close");
      }
    }
  }

  class FakeMediaCall extends Events {
    open = true;
    other?: FakeMediaCall;
    answered = false;
    closed = false;
    answerOptions?: { sdpTransform?: (sdp: string) => string };
    peerConnection = {
      getReceivers: () => [{ playoutDelayHint: 0.1, jitterBufferTarget: 50 }],
      getStats: async () =>
        new Map<string, unknown>([
          ["c-local", { id: "c-local", type: "local-candidate", candidateType: "host" }],
          ["c-remote", { id: "c-remote", type: "remote-candidate", candidateType: "host" }],
          [
            "pair-1",
            {
              id: "pair-1",
              type: "candidate-pair",
              nominated: true,
              state: "succeeded",
              localCandidateId: "c-local",
              remoteCandidateId: "c-remote",
              currentRoundTripTime: 0.014,
            },
          ],
        ]),
    };
    constructor(
      readonly peer: string,
      readonly metadata: unknown,
      readonly localStream?: MediaStream,
      readonly callOptions?: { sdpTransform?: (sdp: string) => string },
    ) {
      super();
    }
    answer(_stream?: MediaStream, options?: { sdpTransform?: (sdp: string) => string }) {
      this.answered = true;
      this.answerOptions = options;
      const incoming = this.other?.localStream;
      if (incoming) {
        queueMicrotask(() => {
          if (!this.closed) this.emit("stream", incoming);
        });
      }
    }
    close() {
      if (this.closed) return;
      this.closed = true;
      this.open = false;
      this.emit("close");
      if (this.other && !this.other.closed) {
        this.other.closed = true;
        this.other.open = false;
        this.other.emit("close");
      }
    }
  }

  class FakePeer extends Events {
    open = false;
    destroyed = false;
    channels: FakeDataChannel[] = [];
    calls: FakeMediaCall[] = [];
    constructor(readonly id: string, readonly options?: unknown) {
      super();
      peers.set(id, this);
      queueMicrotask(() => {
        if (!this.destroyed) {
          this.open = true;
          this.emit("open", id);
        }
      });
    }
    connect(targetId: string, options: { metadata?: unknown } = {}) {
      const outgoing = new FakeDataChannel(targetId, options.metadata);
      this.channels.push(outgoing);
      queueMicrotask(() => {
        const target = peers.get(targetId);
        if (!target || target.destroyed) {
          outgoing.emit("error", new Error("peer-unavailable"));
          return;
        }
        const incoming = new FakeDataChannel(this.id, options.metadata);
        outgoing.other = incoming;
        incoming.other = outgoing;
        target.channels.push(incoming);
        outgoing.open = incoming.open = true;
        target.emit("connection", incoming);
        incoming.emit("open");
        outgoing.emit("open");
      });
      return outgoing;
    }
    call(targetId: string, stream: MediaStream, options: { metadata?: unknown; sdpTransform?: (sdp: string) => string } = {}) {
      const outgoing = new FakeMediaCall(targetId, options.metadata, stream, options);
      this.calls.push(outgoing);
      queueMicrotask(() => {
        const target = peers.get(targetId);
        if (!target || target.destroyed) {
          outgoing.emit("error", new Error("peer-unavailable"));
          return;
        }
        const incoming = new FakeMediaCall(this.id, options.metadata, undefined, options);
        outgoing.other = incoming;
        incoming.other = outgoing;
        target.calls.push(incoming);
        target.emit("call", incoming);
      });
      return outgoing;
    }
    reconnect() {}
    destroy() {
      this.destroyed = true;
      this.open = false;
      for (const ch of this.channels) ch.close();
      for (const call of this.calls) call.close();
      peers.delete(this.id);
    }
  }

  return { FakePeer, peers, lost };
});

vi.mock("peerjs", () => ({ default: network.FakePeer }));

function makeFakeStream(id = "phone-track") {
  const track = {
    id,
    enabled: true,
    readyState: "live",
    onended: null as (() => void) | null,
    stop: vi.fn(),
    getSettings: () => ({ deviceId: id }),
  };
  return {
    track,
    stream: {
      getTracks: () => [track],
      getAudioTracks: () => [track],
    } as unknown as MediaStream,
  };
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  state: AudioContextState = "running";
  sampleRate = 48000;
  currentTime = 1;
  onstatechange: (() => void) | null = null;
  resume = vi.fn(async () => {
    this.state = "running";
  });
  close = vi.fn(async () => {
    this.state = "closed";
  });
  constructor() {
    FakeAudioContext.instances.push(this);
  }
  createMediaStreamSource() {
    return { connect() {}, disconnect() {} };
  }
  createBiquadFilter() {
    return { type: "highpass", frequency: { value: 0 }, connect() {}, disconnect() {} };
  }
  destination = {};
  createGain() { return { gain: { value: 1 }, connect() {}, disconnect() {} }; }
  createChannelSplitter() {
    return { connect() {}, disconnect() {} };
  }
  createAnalyser() {
    return {
      fftSize: 0,
      smoothingTimeConstant: 0,
      connect() {},
      disconnect() {},
      getFloatTimeDomainData: (buf: Float32Array) => buf.fill(0.05),
    };
  }
}

const hosts: RemoteMicHost[] = [];
const senders: RemoteMicSenderSession[] = [];

beforeEach(() => {
  vi.stubGlobal("RTCPeerConnection", class {});
  FakeAudioContext.instances = [];
});

afterEach(() => {
  for (const h of hosts.splice(0)) h.close();
  for (const s of senders.splice(0)) s.close();
  network.peers.clear();
  vi.unstubAllGlobals();
});

describe("remote phone microphone transport", () => {
  it("encodes invites in the URL fragment only, rejects localhost and expired links", () => {
    const invite: RemoteMicInvite = {
      v: 1,
      peerId: "piekey-mic-abcdefghijkl",
      secret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      expiresAt: Date.now() + 60_000,
      hostName: "Mac",
    };
    const url = buildRemoteMicUrl("https://arphen.github.io/piekey/?ignored=1", invite);
    expect(new URL(url).search).toBe("");
    expect(new URL(url).hash.startsWith("#mic=")).toBe(true);
    expect(decodeRemoteMicInvite(url)).toEqual(invite);
    expect(() => buildRemoteMicUrl("http://localhost:5173/", invite)).toThrow(/localhost/i);
    expect(() => buildRemoteMicUrl("http://example.com/", invite)).toThrow(/HTTPS/i);
    const code = encodeRemoteMicInvite(invite);
    expect(() => decodeRemoteMicInvite(code, invite.expiresAt)).toThrow(/expired/i);
    expect(() => decodeRemoteMicInvite("garbage")).toThrow(/Invalid phone mic invitation/i);
  });

  it("tunes WebRTC Opus SDP for low-latency acoustic guitar capture (no DTX, 128 kbps, 10 ms frames)", () => {
    const sdp = [
      "v=0",
      "m=audio 9 UDP/TLS/RTP/SAVPF 111 0",
      "a=rtpmap:111 opus/48000/2",
      "a=fmtp:111 minptime=20;useinbandfec=1;usedtx=1",
      "a=ptime:20",
      "",
    ].join("\r\n");
    const tuned = optimizeGuitarOpusSdp(sdp);
    expect(tuned).toContain("usedtx=0");
    expect(tuned).toContain("maxaveragebitrate=128000");
    expect(tuned).toContain("minptime=10");
    expect(tuned).toContain("useinbandfec=0");
    expect(tuned).toContain("a=ptime:10");
    expect(tuned).not.toContain("a=ptime:20");
    expect(tuned.includes("\r\n")).toBe(true);
  });

  it("mutually authenticates phone and laptop, streams audio, forwards mute, and rejects forged calls", async () => {
    const receivedStreams: { stream: MediaStream; phoneName: string }[] = [];
    const muteEvents: boolean[] = [];
    const metricsEvents: { route: string; rttMs: number | null }[] = [];

    const host = createRemoteMicHost({
      hostName: "Studio Mac",
      onStream: (stream, info) => receivedStreams.push({ stream, phoneName: info.phoneName }),
      onPhoneMute: (m) => muteEvents.push(m),
      onMetrics: (m) => metricsEvents.push(m),
    });
    hosts.push(host);
    const { invite, url } = await host.start("https://arphen.github.io/piekey/");

    // Forged call without completing HMAC auth must be rejected immediately.
    const attacker = new network.FakePeer("attacker-peer");
    await new Promise((r) => setTimeout(r, 10));
    const rogue = attacker.call(invite.peerId, makeFakeStream("rogue").stream, {
      metadata: { protocol: REMOTE_MIC_PROTOCOL, callToken: "forged" },
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(rogue.closed).toBe(true);
    expect(receivedStreams).toHaveLength(0);
    attacker.destroy();

    // Legitimate phone scans QR and connects.
    const sender = createRemoteMicSender({ deviceName: "iPhone" });
    senders.push(sender);
    const phoneAudio = makeFakeStream("iphone-mic");
    const joined = await sender.connect(url, phoneAudio.stream);
    expect(joined.hostName).toBe("Studio Mac");
    await new Promise((r) => setTimeout(r, 30));

    expect(receivedStreams).toHaveLength(1);
    expect(receivedStreams[0].phoneName).toBe("iPhone");
    expect(receivedStreams[0].stream).toBe(phoneAudio.stream);

    // Mute toggle updates the phone track and notifies the laptop host.
    sender.setMuted(true);
    expect(phoneAudio.track.enabled).toBe(false);
    await new Promise((r) => setTimeout(r, 20));
    expect(muteEvents[muteEvents.length - 1]).toBe(true);

    // Stats report local Wi-Fi host candidates and RTT.
    expect(metricsEvents.some((m) => m.route === "local" && m.rttMs === 14)).toBe(true);
  });

  it("syncs looper state to the phone and forwards phone loop controls and placement toggle", async () => {
    const receivedCommands: string[] = [];
    const receivedPlacements: boolean[] = [];
    const receivedCalibrates: boolean[] = [];
    const phoneStates: (unknown | null)[] = [];
    const phoneCalibs: unknown[] = [];

    const host = createRemoteMicHost({
      hostName: "Studio Mac",
      onStream: () => undefined,
      onLooperCommand: (action) => receivedCommands.push(action),
      onPlacement: (onGuitar) => receivedPlacements.push(onGuitar),
      onCalibrate: (cancel) => receivedCalibrates.push(cancel),
    });
    hosts.push(host);
    const { url } = await host.start("https://arphen.github.io/piekey/");

    // Publish state before the phone finishes connecting: phone must receive it on connect.
    const initialState = {
      open: true,
      phase: "empty",
      primaryLabel: "Rec",
      drumsPlaying: false,
      layerCount: 0,
      bpm: 96,
      beatsPerBar: 4,
      activeBars: 4,
      beatIndex: -1,
      counting: false,
      pendingCutBars: null,
      partLabel: "A",
      onGuitar: true,
    };
    host.sendLooperState(initialState);

    const sender = createRemoteMicSender({
      deviceName: "iPhone",
      onLooperState: (st) => phoneStates.push(st),
      onCalibState: (st) => phoneCalibs.push(st),
    });
    senders.push(sender);
    await sender.connect(url, makeFakeStream("iphone-looper").stream);
    await new Promise((r) => setTimeout(r, 30));

    expect(phoneStates[phoneStates.length - 1]).toEqual(initialState);

    sender.sendLooperCommand("pedal");
    sender.sendLooperCommand("stop");
    sender.sendLooperCommand("retake");
    sender.sendLooperCommand("undo");
    sender.sendLooperCommand("drums");
    sender.sendPlacement(false);
    sender.sendCalibrate(false);
    sender.sendCalibrate(true);
    const calibUpdate = { running: false, played: 10, total: 10, heard: 8, measuredMs: 245, message: "Calibrated" };
    host.sendCalibState(calibUpdate);
    await new Promise((r) => setTimeout(r, 25));

    expect(receivedCommands).toEqual(["pedal", "stop", "retake", "undo", "drums"]);
    expect(receivedPlacements).toEqual([false]);
    expect(receivedCalibrates).toEqual([false, true]);
    expect(phoneCalibs[phoneCalibs.length - 1]).toEqual(calibUpdate);

    host.sendLooperState(null);
    await new Promise((r) => setTimeout(r, 25));
    expect(phoneStates[phoneStates.length - 1]).toBeNull();
  });

  it("falls back to basic audio constraints when iOS Safari throws NotFoundError on raw constraints", async () => {
    const fallbackStream = makeFakeStream("ios-mic").stream;
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(new DOMException("The object can not be found here.", "NotFoundError"))
      .mockRejectedValueOnce(new DOMException("The object can not be found here.", "NotFoundError"))
      .mockResolvedValueOnce(fallbackStream);
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia,
        getSupportedConstraints: () => ({ echoCancellation: true, noiseSuppression: true, autoGainControl: true }),
      },
    });
    const stream = await openRawPhoneMic();
    expect(stream).toBe(fallbackStream);
    expect(getUserMedia).toHaveBeenCalledTimes(3);
    expect(getUserMedia).toHaveBeenLastCalledWith({ audio: true, video: false });
    Reflect.deleteProperty(navigator, "mediaDevices");
  });
});

describe("useInput wireless phone mic integration", () => {
  let root: Root;
  let container: HTMLDivElement;
  let input!: InputApi;

  function Harness() {
    input = useInput({ fftSize: 1024, intervalMs: 25 });
    return null;
  }

  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("AudioContext", FakeAudioContext);
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async () => makeFakeStream("local-mic").stream),
        enumerateDevices: async () => [{ kind: "audioinput", deviceId: "local-mic", label: "Built-in Mic" }],
        addEventListener() {},
        removeEventListener() {},
      },
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root.render(<Harness />));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(navigator, "mediaDevices");
    vi.restoreAllMocks();
  });

  it("wires the phone WebRTC stream into InputApi with its own InputSetup and never silently falls back to laptop mic on disconnect", async () => {
    const frames: number[] = [];
    input.subscribe((f) => frames.push(f.rms));

    await act(async () => {
      input.remoteMic!.setAppUrl("https://arphen.github.io/piekey/");
      await input.remoteMic!.startHosting();
    });
    expect(input.remoteMic!.status).toBe("waiting");
    const inviteUrl = input.remoteMic!.inviteUrl!;
    expect(inviteUrl).toContain("#mic=");

    const sender = createRemoteMicSender({ deviceName: "iPhone" });
    senders.push(sender);
    const phoneAudio = makeFakeStream("iphone-mic");
    await act(async () => {
      await sender.connect(inviteUrl, phoneAudio.stream);
      await new Promise((r) => setTimeout(r, 60));
    });

    expect(input.status).toBe("listening");
    expect(input.deviceId).toBe(REMOTE_MIC_DEVICE_ID);
    expect(input.devices[0]).toEqual({ id: REMOTE_MIC_DEVICE_ID, label: "iPhone (wireless mic)" });
    expect(currentInputSetup()).toEqual({ deviceId: REMOTE_MIC_DEVICE_ID, sampleRate: 48000 });
    expect(input.stream?.()).toBe(phoneAudio.stream);
    expect(frames.length).toBeGreaterThan(0);
    // Laptop getUserMedia was never even needed!
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();

    // Intentional disconnect on phone returns laptop to idle without opening the noisy laptop mic.
    await act(async () => {
      sender.close();
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(input.status).toBe("idle");
    expect(input.remoteMic!.status).toBe("idle");
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
  });

  it("holds error state without falling back to laptop mic on unexpected drop and resumes when phone reconnects", async () => {
    await act(async () => {
      input.remoteMic!.setAppUrl("https://arphen.github.io/piekey/");
      await input.remoteMic!.startHosting();
    });
    const inviteUrl = input.remoteMic!.inviteUrl!;
    const invite = decodeRemoteMicInvite(inviteUrl);

    const firstSender = createRemoteMicSender({ deviceName: "iPhone" });
    senders.push(firstSender);
    await act(async () => {
      await firstSender.connect(invite, makeFakeStream("phone-1").stream);
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(input.status).toBe("listening");

    // Simulate abrupt Wi-Fi drop by closing underlying peer channels directly without sending "bye".
    await act(async () => {
      for (const peer of network.peers.values()) {
        if (peer.id.startsWith("piekey-phone-")) {
          peer.destroy();
        }
      }
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(input.status).toBe("error");
    expect(input.remoteMic!.status).toBe("waiting");
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();

    // Phone reconnects (even past the original invite expiry, using allowExpiredReconnect).
    const secondSender = createRemoteMicSender({ deviceName: "iPhone" });
    senders.push(secondSender);
    const secondAudio = makeFakeStream("phone-2");
    await act(async () => {
      await secondSender.connect(invite, secondAudio.stream, { allowExpiredReconnect: true });
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(input.status).toBe("listening");
    expect(input.remoteMic!.status).toBe("connected");
    expect(input.stream?.()).toBe(secondAudio.stream);
  });

  it("lets the paired phone back in after the code expired even when an acceptance got lost on the way", async () => {
    await act(async () => {
      input.remoteMic!.setAppUrl("https://arphen.github.io/piekey/");
      await input.remoteMic!.startHosting();
    });
    const invite = decodeRemoteMicInvite(input.remoteMic!.inviteUrl!);
    const join = async (options?: { allowExpiredReconnect: boolean }) => {
      const sender = createRemoteMicSender({ deviceName: "iPhone", connectionTimeoutMs: 200 });
      senders.push(sender);
      let result: unknown = "connected";
      await act(async () => {
        await sender.connect(invite, makeFakeStream("phone").stream, options).catch((error: Error) => { result = error.message; });
        await new Promise((r) => setTimeout(r, 40));
      });
      return result;
    };
    const drop = () => act(async () => {
      for (const peer of network.peers.values()) if (peer.id.startsWith("piekey-phone-")) peer.destroy();
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(await join()).toBe("connected");
    await drop();
    const later = vi.spyOn(Date, "now").mockReturnValue(invite.expiresAt + 1000);
    network.lost.type = "accept";
    expect(await join({ allowExpiredReconnect: true })).not.toBe("connected");
    network.lost.type = null;
    await drop();
    expect(await join({ allowExpiredReconnect: true })).toBe("connected");
    later.mockRestore();
  });
});
