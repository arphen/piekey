#!/usr/bin/env python3
"""Rebuild public/audio/{guitar-steel,guitar-nylon,piano,bass,drums}.mp3 and src/audio/spriteManifest.ts.

    python3 scripts/build-samples.py <Meta-open-sound checkout> <VCSL checkout>

Needs numpy, scipy and ffmpeg with libmp3lame. Sources and revisions: ASSETS.md. Not part of the app build.

- Each note is resampled to concert pitch: the recordings are up to 27 cents out, each its own way.
- A click that towers over its own note (the softest strokes high up) is rounded off to MAX_PEAK, or evening out
  the loudness would make it hit the master's limiter on its own.
- Each clip is stored at the same peak, for the codec's sake. `gain` in the manifest brings it to its
  instrument's loudness (K-weighted, loudest 400 ms), the same for every note and both layers, so a scale
  comes out even and a layer changes the colour of a note, never its level. The drums get the loudness of
  the synthesised ones (samples.ts), which the patterns were balanced with.
- The recordings are mono and stay mono.
"""
import hashlib
import json, os, subprocess, sys
import numpy as np
from scipy.ndimage import minimum_filter1d, uniform_filter1d
from scipy.signal import butter, lfilter, resample_poly, sosfilt
from fractions import Fraction

SR = 44100
META, VCSL = (os.path.join(p, d) for p, d in zip(sys.argv[1:3], ("systems/instruments", "")))
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NAMES = ["C", "Cs", "D", "Ds", "E", "F", "Fs", "G", "Gs", "A", "As", "B"]
GUITAR = [("LowE", 40), ("A", 45), ("D", 50), ("G", 55), ("B", 59), ("HighE", 64)]
BASS = [("E", 28), ("A", 33), ("D", 38), ("G", 43)]
PEAK = 10 ** (-1.5 / 20)
GAP = 0.08
MAX_PEAK = 1.0  # dBFS with the gain applied, at full velocity

def load(path, channels=1):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-f", "f32le", "-ac", str(channels), "-ar", str(SR), "-"], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32).reshape(-1, channels).astype(np.float64)

def k_weighting():
    """The two filters of ITU-R BS.1770, worked out for SR: the printed coefficients are for 48 kHz."""
    k = np.tan(np.pi * 1681.974450955533 / SR)
    q, vh = 0.7071752369554196, 10 ** (3.999843853973347 / 20)
    vb = vh ** 0.4996667741545416
    a0 = 1 + k / q + k * k
    shelf = np.array([vh + vb * k / q + k * k, 2 * (k * k - vh), vh - vb * k / q + k * k]) / a0, np.array([1, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0])
    k, q = np.tan(np.pi * 38.13547087602444 / SR), 0.5003270373238773
    a0 = 1 + k / q + k * k
    return shelf, ([1, -2, 1], np.array([1, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0]))

K_WEIGHTING = k_weighting()

def loudness(x, window=0.4):
    """LKFS of the loudest window, as heard from two speakers."""
    y = x
    for b, a in K_WEIGHTING:
        y = lfilter(b, a, y, axis=0)
    e = (y ** 2).sum(1) * (2 / x.shape[1])
    n = int(window * SR)
    c = np.cumsum(np.r_[0, e, np.zeros(n)])
    return 10 * np.log10((c[n:] - c[:-n]).max() / n + 1e-12)

def rounded(x, want, ceiling):
    """`x` with its peaks held down so that, brought to loudness `want`, it stays under `ceiling` dBFS."""
    n = int(.0015 * SR)
    for _ in range(8):
        top = 10 ** ((ceiling - want + loudness(x)) / 20)
        level = np.abs(x).max(1)
        if level.max() <= top * 1.01:
            break
        hold = minimum_filter1d(np.minimum(1, top / np.maximum(level, 1e-9)), 2 * n + 1)
        x = x * uniform_filter1d(hold, 2 * n + 1)[:, None]
    return x

def cents_off(x, midi):
    s = x[int(.12 * SR):int(1.3 * SR), 0]
    size = 1 << 19
    spectrum = np.abs(np.fft.rfft(s * np.hanning(len(s)), size))
    freqs = np.fft.rfftfreq(size, 1 / SR)
    found = []
    for harmonic in (1, 2):
        want = 440 * 2 ** ((midi - 69) / 12) * harmonic
        near = np.where(np.abs(1200 * np.log2(np.maximum(freqs, 1) / want)) < 60)[0]
        top = near[spectrum[near].argmax()]
        found.append((spectrum[top], 1200 * np.log2(freqs[top] / want)))
    return max(found)[1]

def cut(x, seconds, fade):
    """From just before the attack, dying away at the end instead of stopping."""
    level = np.abs(x).max(1)
    on = max(0, int(np.argmax(level > level.max() * .01)) - int(.002 * SR))
    y = x[on:on + int(seconds * SR)].copy()
    n = int(len(y) * fade)
    y[-n:] *= (0.5 * (1 + np.cos(np.linspace(0, np.pi, n))))[:, None]
    y[:44] *= np.linspace(0, 1, 44)[:, None]
    return y

def note(path, midi):
    x = load(path)
    ratio = Fraction(2 ** (cents_off(x, midi) / 1200)).limit_denominator(3000)
    x = resample_poly(x[:int(9 * SR)], ratio.numerator, ratio.denominator, axis=0)
    left = cents_off(x, midi)
    assert abs(left) < 2, (path, left)
    return cut(x, 4.5 if midi <= 52 else 4.0 if midi <= 64 else 3.2 if midi <= 76 else 2.2, .3)

def string(midi, strings):
    return next((name for name, low in strings if low <= midi <= low + 4), strings[-1][0])

def pack(name, clips, target, channels=1, quality="2", ceilings={}):
    at, parts, entries = GAP, [np.zeros((int(GAP * SR), channels))], []
    for head, x in clips:
        want = target[head["kind"]] if isinstance(target, dict) else target
        x = rounded(x, want, ceilings.get(head.get("kind"), MAX_PEAK))
        peak = np.abs(x).max()
        gain = 10 ** ((want - loudness(x)) / 20) * peak / PEAK
        entries.append({**head, "start": round(at, 4), "dur": round(len(x) / SR, 4), "gain": round(gain, 3)})
        parts += [x * PEAK / peak, np.zeros((int(GAP * SR), channels))]
        at += (len(x) + int(GAP * SR)) / SR
    pcm = np.concatenate(parts).astype(np.float32).tobytes()
    out = os.path.join(ROOT, "public", "audio", f"{name}.mp3")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(SR), "-ac", str(channels), "-i", "-", "-c:a", "libmp3lame", "-q:a", quality, "-map_metadata", "-1", out], input=pcm, check=True)
    print(f"{name}: {len(entries)} clips, {at:.0f} s, {os.path.getsize(out) / 1e6:.2f} MB")
    return entries

def pitched(instrument, layers, midis, path):
    folder = os.path.join(META, instrument, "ogg")
    return [({"id": f"{layer}:{m}", "midi": m, "layer": layer}, note(os.path.join(folder, path(m, take)), m)) for layer, take in layers for m in midis]

spelled = lambda m: f"{NAMES[m % 12]}{m // 12 - 1}"
# The softest finger strokes on the nylon's top strings are close to the noise of the room. The pick is used
# there as well, darkened to be the soft layer.
nylon_take = lambda m, take: "Vel02Pick" if take == "Vel01Finger" and m >= 70 else take

def darker(clip):
    head, x = clip
    if head["layer"] != "soft" or head["midi"] < 70:
        return clip
    return head, .4 * x + .6 * sosfilt(butter(1, 1800, "low", fs=SR, output="sos"), x, axis=0)

def drum(path, seconds, fade=.6):
    return cut(sosfilt(butter(2, 25, "high", fs=SR, output="sos"), load(os.path.join(VCSL, path), 2), axis=0), seconds, fade)

def kick(rr):
    """The cajon's knock over a short bass-drum body: alone it is mostly click."""
    knock = drum(f"Idiophones/Struck Idiophones/Cajon/Cajon_hit1_fff_rr{rr}.wav", .32)
    body = drum(f"Membranophones/Struck Membranophones/Bass Drum 1/BDrumNew_hit_v5_rr{rr}_Sum.wav", .42)
    body *= np.exp(-np.arange(len(body)) / SR / .13)[:, None]
    knock = sosfilt(butter(2, 3500, "low", fs=SR, output="sos"), knock, axis=0)
    out = body / np.abs(body).max()
    out[:len(knock)] += .4 * knock / np.abs(knock).max()
    out = np.tanh(1.8 * out)  # rounds off the first spike, which only costs level
    return sosfilt(butter(1, 15, "high", fs=SR, output="sos"), out, axis=0)  # and leans to one side doing so

IDIO, HAT = "Idiophones/Struck Idiophones", "Idiophones/Struck Idiophones/Hi-Hat Cymbal/HiHat_HitC"
DRUMS = [
    *[("kick", rr, lambda rr=rr: kick(rr + 1)) for rr in (0, 1)],
    *[("hat", rr, lambda rr=rr: drum(f"{HAT}_v4_rr{rr + 1}_Mid.wav", .24)) for rr in (0, 1)],
    *[("hatSoft", rr, lambda rr=rr: drum(f"{HAT}_v3_rr{rr + 1}_Mid.wav", .2)) for rr in (0, 1)],
    *[("ride", rr, lambda take=take: drum(f"{IDIO}/Suspended Cymbal 1/susCymb1_hit_stick_{take}1.wav", 1.35)) for rr, take in enumerate(("mp", "f"))],
    *[("rim", rr, lambda rr=rr: drum(f"Membranophones/Struck Membranophones/Snare Drum, Modern 1/Snare2_stick_v1_rr{rr + 1}_Mid.wav", .22)) for rr in (0, 1)],
    *[("shaker", rr, lambda rr=rr: drum(f"{IDIO}/Shaker, Small/Mid_ShakerHighFaster_Down_rr{rr + 1}.wav", .137)) for rr in (0, 1)],
]

banks = {
    "guitar-steel": pack("guitar-steel", pitched("meta-steel-guitar", [("soft", "Vel01"), ("firm", "Vel03")], range(40, 83, 3), lambda m, t: f"INSGuitarSteel_String{string(m, GUITAR)}_{t}_{spelled(m)}_01.ogg"), -10.2),
    "guitar-nylon": pack("guitar-nylon", map(darker, pitched("meta-nylon-guitar", [("soft", "Vel01Finger"), ("firm", "Vel02Pick")], range(40, 83, 3), lambda m, t: f"INSGuitarNylon_String{string(m, GUITAR)}_{nylon_take(m, t)}_{spelled(m)}_01.ogg")), -10.2),
    "piano": pack("piano", pitched("meta-piano", [("soft", "Vel02"), ("firm", "Vel03")], range(36, 85, 3), lambda m, t: f"INSPiano_{t}_{spelled(m)}_01.ogg"), -7.6),
    "bass": pack("bass", pitched("meta-electric-bass", [("main", "Finger")], range(28, 56, 3), lambda m, t: f"INSBassElectric_String{string(m, BASS)}_{t}_{spelled(m)}_01.ogg"), -6.8),
}
drums = pack("drums", [({"id": f"{kind}:{rr}", "kind": kind, "rr": rr}, make()) for kind, rr, make in DRUMS],
             {"kick": -11.5, "hat": -24.5, "hatSoft": -26, "ride": -19.5, "rim": -20.6, "shaker": -24}, 2, "0", {"ride": -5})

def mark(name):
    with open(os.path.join(ROOT, "public", "audio", f"{name}.mp3"), "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()[:8]


row = lambda e: "    { " + ", ".join(f"{k}: {json.dumps(v)}" for k, v in e.items()) + " },"
text = '''// Generated by scripts/build-samples.py: do not edit by hand.
// Sources: Meta Open Sound (CC0 1.0), Versilian VCSL (CC0 1.0).
// See ASSETS.md and notices/samples/ for complete provenance and license texts.

export type SpriteBankId = "guitar-steel" | "guitar-nylon" | "piano" | "bass" | "drums";

interface Clip {
  readonly id: string;
  readonly start: number;
  readonly dur: number;
  /** Brings the clip to its instrument's loudness: the same for every note and layer. */
  readonly gain: number;
}

export interface PitchedClip extends Clip {
  readonly midi: number;
  readonly layer: "soft" | "firm" | "main";
}

export type DrumClipKind = "kick" | "hat" | "hatSoft" | "ride" | "rim" | "shaker";

export interface DrumClip extends Clip {
  readonly kind: DrumClipKind;
  readonly rr: number;
}

/** With a mark of its content: a browser that kept an older file must not play it by this list. */
export const SPRITE_PATHS: Record<SpriteBankId, string> = {
''' + "".join(f'  "{name}": "audio/{name}.mp3?v={mark(name)}",\n' for name in [*banks, "drums"]) + '''};

export const PITCHED_SPRITES: Record<Exclude<SpriteBankId, "drums">, readonly PitchedClip[]> = {
'''
for name, entries in banks.items():
    text += f'  "{name}": [\n' + "\n".join(map(row, entries)) + "\n  ],\n"
text += "};\n\nexport const DRUM_SPRITES: readonly DrumClip[] = [\n" + "\n".join(row(e)[2:] for e in drums) + "\n];\n"
open(os.path.join(ROOT, "src", "audio", "spriteManifest.ts"), "w").write(text)
