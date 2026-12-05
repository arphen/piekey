// Auto-generated CC0 studio audio sprite manifest.
// Sources: Meta Open Sound (CC0 1.0), FreePats FingerBassYR (CC0 1.0), Versilian VCSL (CC0 1.0).
// See ASSETS.md and notices/samples/ for complete provenance and license texts.

export type SpriteBankId = "guitar-steel" | "guitar-nylon" | "piano" | "bass" | "drums";

export interface PitchedClip {
  readonly id: string;
  readonly midi: number;
  readonly layer: "soft" | "firm" | "main";
  readonly start: number;
  readonly dur: number;
}

export type DrumClipKind = "kick" | "hat" | "hatSoft" | "ride" | "rim" | "shaker";

export interface DrumClip {
  readonly id: string;
  readonly kind: DrumClipKind;
  readonly rr: number;
  readonly start: number;
  readonly dur: number;
}

export const SPRITE_PATHS: Record<SpriteBankId, string> = {
  "guitar-steel": "audio/guitar-steel.mp3",
  "guitar-nylon": "audio/guitar-nylon.mp3",
  piano: "audio/piano.mp3",
  bass: "audio/bass.mp3",
  drums: "audio/drums.mp3",
};

export const PITCHED_SPRITES: Record<Exclude<SpriteBankId, "drums">, readonly PitchedClip[]> = {
  "guitar-steel": [
    {
      "id": "soft:40",
      "midi": 40,
      "layer": "soft",
      "start": 0.08,
      "dur": 2.7
    },
    {
      "id": "soft:43",
      "midi": 43,
      "layer": "soft",
      "start": 2.86,
      "dur": 2.7
    },
    {
      "id": "soft:46",
      "midi": 46,
      "layer": "soft",
      "start": 5.64,
      "dur": 2.7
    },
    {
      "id": "soft:49",
      "midi": 49,
      "layer": "soft",
      "start": 8.42,
      "dur": 2.7
    },
    {
      "id": "soft:52",
      "midi": 52,
      "layer": "soft",
      "start": 11.2,
      "dur": 2.7
    },
    {
      "id": "soft:55",
      "midi": 55,
      "layer": "soft",
      "start": 13.98,
      "dur": 2.7
    },
    {
      "id": "soft:58",
      "midi": 58,
      "layer": "soft",
      "start": 16.76,
      "dur": 2.7
    },
    {
      "id": "soft:61",
      "midi": 61,
      "layer": "soft",
      "start": 19.54,
      "dur": 2.7
    },
    {
      "id": "soft:64",
      "midi": 64,
      "layer": "soft",
      "start": 22.32,
      "dur": 2.7
    },
    {
      "id": "soft:67",
      "midi": 67,
      "layer": "soft",
      "start": 25.1,
      "dur": 2.7
    },
    {
      "id": "soft:70",
      "midi": 70,
      "layer": "soft",
      "start": 27.88,
      "dur": 2.7
    },
    {
      "id": "soft:73",
      "midi": 73,
      "layer": "soft",
      "start": 30.66,
      "dur": 2.7
    },
    {
      "id": "soft:76",
      "midi": 76,
      "layer": "soft",
      "start": 33.44,
      "dur": 2.7
    },
    {
      "id": "soft:79",
      "midi": 79,
      "layer": "soft",
      "start": 36.22,
      "dur": 2.7
    },
    {
      "id": "soft:82",
      "midi": 82,
      "layer": "soft",
      "start": 39.0,
      "dur": 2.0659
    },
    {
      "id": "firm:40",
      "midi": 40,
      "layer": "firm",
      "start": 41.1459,
      "dur": 2.7
    },
    {
      "id": "firm:43",
      "midi": 43,
      "layer": "firm",
      "start": 43.9259,
      "dur": 2.7
    },
    {
      "id": "firm:46",
      "midi": 46,
      "layer": "firm",
      "start": 46.7059,
      "dur": 2.7
    },
    {
      "id": "firm:49",
      "midi": 49,
      "layer": "firm",
      "start": 49.4859,
      "dur": 2.7
    },
    {
      "id": "firm:52",
      "midi": 52,
      "layer": "firm",
      "start": 52.2659,
      "dur": 2.7
    },
    {
      "id": "firm:55",
      "midi": 55,
      "layer": "firm",
      "start": 55.0459,
      "dur": 2.7
    },
    {
      "id": "firm:58",
      "midi": 58,
      "layer": "firm",
      "start": 57.8259,
      "dur": 2.7
    },
    {
      "id": "firm:61",
      "midi": 61,
      "layer": "firm",
      "start": 60.6059,
      "dur": 2.7
    },
    {
      "id": "firm:64",
      "midi": 64,
      "layer": "firm",
      "start": 63.3859,
      "dur": 2.7
    },
    {
      "id": "firm:67",
      "midi": 67,
      "layer": "firm",
      "start": 66.1659,
      "dur": 2.7
    },
    {
      "id": "firm:70",
      "midi": 70,
      "layer": "firm",
      "start": 68.9459,
      "dur": 2.7
    },
    {
      "id": "firm:73",
      "midi": 73,
      "layer": "firm",
      "start": 71.7259,
      "dur": 2.7
    },
    {
      "id": "firm:76",
      "midi": 76,
      "layer": "firm",
      "start": 74.5059,
      "dur": 2.7
    },
    {
      "id": "firm:79",
      "midi": 79,
      "layer": "firm",
      "start": 77.2859,
      "dur": 2.7
    },
    {
      "id": "firm:82",
      "midi": 82,
      "layer": "firm",
      "start": 80.0659,
      "dur": 2.6993
    }
  ],
  "guitar-nylon": [
    {
      "id": "soft:40",
      "midi": 40,
      "layer": "soft",
      "start": 0.08,
      "dur": 2.7
    },
    {
      "id": "soft:43",
      "midi": 43,
      "layer": "soft",
      "start": 2.86,
      "dur": 2.7
    },
    {
      "id": "soft:46",
      "midi": 46,
      "layer": "soft",
      "start": 5.64,
      "dur": 2.7
    },
    {
      "id": "soft:49",
      "midi": 49,
      "layer": "soft",
      "start": 8.42,
      "dur": 2.7
    },
    {
      "id": "soft:52",
      "midi": 52,
      "layer": "soft",
      "start": 11.2,
      "dur": 2.7
    },
    {
      "id": "soft:55",
      "midi": 55,
      "layer": "soft",
      "start": 13.98,
      "dur": 2.7
    },
    {
      "id": "soft:58",
      "midi": 58,
      "layer": "soft",
      "start": 16.76,
      "dur": 2.7
    },
    {
      "id": "soft:61",
      "midi": 61,
      "layer": "soft",
      "start": 19.54,
      "dur": 2.7
    },
    {
      "id": "soft:64",
      "midi": 64,
      "layer": "soft",
      "start": 22.32,
      "dur": 2.7
    },
    {
      "id": "soft:67",
      "midi": 67,
      "layer": "soft",
      "start": 25.1,
      "dur": 2.7
    },
    {
      "id": "soft:70",
      "midi": 70,
      "layer": "soft",
      "start": 27.88,
      "dur": 2.0732
    },
    {
      "id": "soft:73",
      "midi": 73,
      "layer": "soft",
      "start": 30.0332,
      "dur": 2.2672
    },
    {
      "id": "soft:76",
      "midi": 76,
      "layer": "soft",
      "start": 32.3805,
      "dur": 1.5925
    },
    {
      "id": "soft:79",
      "midi": 79,
      "layer": "soft",
      "start": 34.053,
      "dur": 1.7932
    },
    {
      "id": "soft:82",
      "midi": 82,
      "layer": "soft",
      "start": 35.9262,
      "dur": 1.6672
    },
    {
      "id": "firm:40",
      "midi": 40,
      "layer": "firm",
      "start": 37.6734,
      "dur": 2.7
    },
    {
      "id": "firm:43",
      "midi": 43,
      "layer": "firm",
      "start": 40.4534,
      "dur": 2.7
    },
    {
      "id": "firm:46",
      "midi": 46,
      "layer": "firm",
      "start": 43.2334,
      "dur": 2.7
    },
    {
      "id": "firm:49",
      "midi": 49,
      "layer": "firm",
      "start": 46.0134,
      "dur": 2.7
    },
    {
      "id": "firm:52",
      "midi": 52,
      "layer": "firm",
      "start": 48.7934,
      "dur": 2.7
    },
    {
      "id": "firm:55",
      "midi": 55,
      "layer": "firm",
      "start": 51.5734,
      "dur": 2.7
    },
    {
      "id": "firm:58",
      "midi": 58,
      "layer": "firm",
      "start": 54.3534,
      "dur": 2.7
    },
    {
      "id": "firm:61",
      "midi": 61,
      "layer": "firm",
      "start": 57.1334,
      "dur": 2.7
    },
    {
      "id": "firm:64",
      "midi": 64,
      "layer": "firm",
      "start": 59.9134,
      "dur": 2.7
    },
    {
      "id": "firm:67",
      "midi": 67,
      "layer": "firm",
      "start": 62.6934,
      "dur": 2.7
    },
    {
      "id": "firm:70",
      "midi": 70,
      "layer": "firm",
      "start": 65.4734,
      "dur": 2.7
    },
    {
      "id": "firm:73",
      "midi": 73,
      "layer": "firm",
      "start": 68.2533,
      "dur": 2.58
    },
    {
      "id": "firm:76",
      "midi": 76,
      "layer": "firm",
      "start": 70.9133,
      "dur": 2.4548
    },
    {
      "id": "firm:79",
      "midi": 79,
      "layer": "firm",
      "start": 73.4481,
      "dur": 2.0078
    },
    {
      "id": "firm:82",
      "midi": 82,
      "layer": "firm",
      "start": 75.5358,
      "dur": 1.6649
    }
  ],
  "piano": [
    {
      "id": "soft:36",
      "midi": 36,
      "layer": "soft",
      "start": 0.08,
      "dur": 2.7
    },
    {
      "id": "soft:40",
      "midi": 40,
      "layer": "soft",
      "start": 2.86,
      "dur": 2.7
    },
    {
      "id": "soft:43",
      "midi": 43,
      "layer": "soft",
      "start": 5.64,
      "dur": 2.7
    },
    {
      "id": "soft:46",
      "midi": 46,
      "layer": "soft",
      "start": 8.42,
      "dur": 2.7
    },
    {
      "id": "soft:49",
      "midi": 49,
      "layer": "soft",
      "start": 11.2,
      "dur": 2.7
    },
    {
      "id": "soft:52",
      "midi": 52,
      "layer": "soft",
      "start": 13.98,
      "dur": 2.7
    },
    {
      "id": "soft:55",
      "midi": 55,
      "layer": "soft",
      "start": 16.76,
      "dur": 2.7
    },
    {
      "id": "soft:58",
      "midi": 58,
      "layer": "soft",
      "start": 19.54,
      "dur": 2.7
    },
    {
      "id": "soft:61",
      "midi": 61,
      "layer": "soft",
      "start": 22.32,
      "dur": 2.7
    },
    {
      "id": "soft:64",
      "midi": 64,
      "layer": "soft",
      "start": 25.1,
      "dur": 2.7
    },
    {
      "id": "soft:67",
      "midi": 67,
      "layer": "soft",
      "start": 27.88,
      "dur": 2.7
    },
    {
      "id": "soft:70",
      "midi": 70,
      "layer": "soft",
      "start": 30.66,
      "dur": 2.7
    },
    {
      "id": "soft:73",
      "midi": 73,
      "layer": "soft",
      "start": 33.44,
      "dur": 2.7
    },
    {
      "id": "soft:76",
      "midi": 76,
      "layer": "soft",
      "start": 36.22,
      "dur": 2.7
    },
    {
      "id": "soft:80",
      "midi": 80,
      "layer": "soft",
      "start": 39.0,
      "dur": 2.7
    },
    {
      "id": "soft:84",
      "midi": 84,
      "layer": "soft",
      "start": 41.78,
      "dur": 2.7
    },
    {
      "id": "firm:36",
      "midi": 36,
      "layer": "firm",
      "start": 44.56,
      "dur": 2.7
    },
    {
      "id": "firm:40",
      "midi": 40,
      "layer": "firm",
      "start": 47.34,
      "dur": 2.7
    },
    {
      "id": "firm:43",
      "midi": 43,
      "layer": "firm",
      "start": 50.12,
      "dur": 2.7
    },
    {
      "id": "firm:46",
      "midi": 46,
      "layer": "firm",
      "start": 52.9,
      "dur": 2.7
    },
    {
      "id": "firm:49",
      "midi": 49,
      "layer": "firm",
      "start": 55.68,
      "dur": 2.7
    },
    {
      "id": "firm:52",
      "midi": 52,
      "layer": "firm",
      "start": 58.46,
      "dur": 2.7
    },
    {
      "id": "firm:55",
      "midi": 55,
      "layer": "firm",
      "start": 61.24,
      "dur": 2.7
    },
    {
      "id": "firm:58",
      "midi": 58,
      "layer": "firm",
      "start": 64.02,
      "dur": 2.7
    },
    {
      "id": "firm:61",
      "midi": 61,
      "layer": "firm",
      "start": 66.8,
      "dur": 2.7
    },
    {
      "id": "firm:64",
      "midi": 64,
      "layer": "firm",
      "start": 69.58,
      "dur": 2.7
    },
    {
      "id": "firm:67",
      "midi": 67,
      "layer": "firm",
      "start": 72.36,
      "dur": 2.7
    },
    {
      "id": "firm:70",
      "midi": 70,
      "layer": "firm",
      "start": 75.14,
      "dur": 2.7
    },
    {
      "id": "firm:73",
      "midi": 73,
      "layer": "firm",
      "start": 77.92,
      "dur": 2.7
    },
    {
      "id": "firm:76",
      "midi": 76,
      "layer": "firm",
      "start": 80.7,
      "dur": 2.7
    },
    {
      "id": "firm:80",
      "midi": 80,
      "layer": "firm",
      "start": 83.48,
      "dur": 2.7
    },
    {
      "id": "firm:84",
      "midi": 84,
      "layer": "firm",
      "start": 86.26,
      "dur": 2.7
    }
  ],
  "bass": [
    {
      "id": "main:28",
      "midi": 28,
      "layer": "main",
      "start": 0.08,
      "dur": 2.3
    },
    {
      "id": "main:30",
      "midi": 30,
      "layer": "main",
      "start": 2.46,
      "dur": 2.3
    },
    {
      "id": "main:32",
      "midi": 32,
      "layer": "main",
      "start": 4.84,
      "dur": 2.3
    },
    {
      "id": "main:34",
      "midi": 34,
      "layer": "main",
      "start": 7.2199,
      "dur": 2.3
    },
    {
      "id": "main:36",
      "midi": 36,
      "layer": "main",
      "start": 9.5999,
      "dur": 2.3
    },
    {
      "id": "main:39",
      "midi": 39,
      "layer": "main",
      "start": 11.9799,
      "dur": 2.3
    }
  ]
};

export const DRUM_SPRITES: readonly DrumClip[] = [
  {
    "id": "kick:0",
    "kind": "kick",
    "rr": 0,
    "start": 0.08,
    "dur": 0.3064
  },
  {
    "id": "kick:1",
    "kind": "kick",
    "rr": 1,
    "start": 0.4664,
    "dur": 0.3014
  },
  {
    "id": "hat:0",
    "kind": "hat",
    "rr": 0,
    "start": 0.8478,
    "dur": 0.24
  },
  {
    "id": "hat:1",
    "kind": "hat",
    "rr": 1,
    "start": 1.1678,
    "dur": 0.24
  },
  {
    "id": "hatSoft:0",
    "kind": "hatSoft",
    "rr": 0,
    "start": 1.4878,
    "dur": 0.2
  },
  {
    "id": "hatSoft:1",
    "kind": "hatSoft",
    "rr": 1,
    "start": 1.7678,
    "dur": 0.2
  },
  {
    "id": "ride:0",
    "kind": "ride",
    "rr": 0,
    "start": 2.0478,
    "dur": 1.35
  },
  {
    "id": "ride:1",
    "kind": "ride",
    "rr": 1,
    "start": 3.4778,
    "dur": 1.35
  },
  {
    "id": "rim:0",
    "kind": "rim",
    "rr": 0,
    "start": 4.9078,
    "dur": 0.22
  },
  {
    "id": "rim:1",
    "kind": "rim",
    "rr": 1,
    "start": 5.2078,
    "dur": 0.22
  },
  {
    "id": "shaker:0",
    "kind": "shaker",
    "rr": 0,
    "start": 5.5078,
    "dur": 0.1786
  },
  {
    "id": "shaker:1",
    "kind": "shaker",
    "rr": 1,
    "start": 5.7664,
    "dur": 0.1767
  }
];
