import { useCallback, useSyncExternalStore } from "react";

// Device-local guitar playback tone preference. Kept out of the sync journal so each device
// can choose the voice that suits its speakers or headphones (and Synth needs zero audio fetch).

export type GuitarTone = "steel" | "nylon" | "jazz" | "synth";

export interface GuitarToneOption {
  readonly id: GuitarTone;
  readonly label: string;
  readonly hint: string;
}

export const GUITAR_TONE_KEY = "guitar-audio-tone";
export const DEFAULT_GUITAR_TONE: GuitarTone = "steel";

export const GUITAR_TONES: readonly GuitarToneOption[] = [
  { id: "steel", label: "Steel", hint: "Studio steel-string acoustic guitar (CC0 multi-samples)" },
  { id: "nylon", label: "Nylon", hint: "Warm fingerstyle & picked classical nylon guitar (CC0)" },
  { id: "jazz", label: "Jazz", hint: "Mellow hollow-body archtop neck-pickup tone" },
  { id: "synth", label: "Synth", hint: "Built-in physical model (instant, zero downloads)" },
];

export function parseGuitarTone(raw: string | null): GuitarTone {
  if (raw === "steel" || raw === "nylon" || raw === "jazz" || raw === "synth") return raw;
  return DEFAULT_GUITAR_TONE;
}

let cached: GuitarTone | null = null;
const listeners = new Set<() => void>();

function readStored(): GuitarTone {
  try {
    return parseGuitarTone(localStorage.getItem(GUITAR_TONE_KEY));
  } catch {
    return DEFAULT_GUITAR_TONE;
  }
}

export function readGuitarTone(): GuitarTone {
  if (!cached) cached = readStored();
  return cached;
}

export function setGuitarTone(next: GuitarTone): GuitarTone {
  const valid = parseGuitarTone(next);
  if (readGuitarTone() === valid) return valid;
  cached = valid;
  try {
    localStorage.setItem(GUITAR_TONE_KEY, valid);
  } catch {
    /* device preference only */
  }
  for (const fn of listeners) fn();
  return valid;
}

export function subscribeGuitarTone(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useGuitarTone(): {
  tone: GuitarTone;
  setTone: (next: GuitarTone) => void;
  options: readonly GuitarToneOption[];
} {
  const tone = useSyncExternalStore(subscribeGuitarTone, readGuitarTone, readGuitarTone);
  const setTone = useCallback((next: GuitarTone) => {
    setGuitarTone(next);
  }, []);
  return { tone, setTone, options: GUITAR_TONES };
}

export function resetGuitarToneForTests(): void {
  cached = null;
}
