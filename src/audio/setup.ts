/** The hardware actually opened, rather than the preferred device that may currently be absent. */
export interface InputSetup {
  deviceId: string;
  sampleRate: number;
}

export interface AudioSetup extends InputSetup {
  outputId: string;
}

let input: InputSetup | null = null;
let outputId = "";

export const currentInputSetup = (): InputSetup | null => input;
export const currentAudioSetup = (): AudioSetup | null => input ? { ...input, outputId } : null;
export const setInputSetup = (next: InputSetup | null): void => { input = next; };
export const setOutputSetup = (next: string): void => { outputId = next; };
export const sameInputSetup = (a: InputSetup | undefined, b: InputSetup | null): boolean =>
  Boolean(a && b && a.deviceId === b.deviceId && a.sampleRate === b.sampleRate);
export const sameAudioSetup = (a: AudioSetup | undefined, b: AudioSetup | null): boolean =>
  sameInputSetup(a, b) && a?.outputId === b?.outputId;

/**
 * A measurement for each piece of hardware: the last one under `key`, as ever, and those of other inputs beside
 * it, so measuring the phone's microphone does not forget the interface.
 */
const OTHERS = 7;
function others<T>(key: string): T[] {
  try {
    const list = JSON.parse(localStorage.getItem(`${key}-others`) ?? "[]") as unknown;
    return Array.isArray(list) ? list as T[] : [];
  } catch {
    return [];
  }
}
export function rememberPerSetup<T>(key: string, entry: T, sameHardware: (a: T, b: T) => boolean): void {
  let last: T | null = null;
  try { last = JSON.parse(localStorage.getItem(key) ?? "null") as T | null; } catch { /* replaced */ }
  const kept = [...(last ? [last] : []), ...others<T>(key)].filter((held) => !sameHardware(held, entry));
  localStorage.setItem(key, JSON.stringify(entry));
  localStorage.setItem(`${key}-others`, JSON.stringify(kept.slice(0, OTHERS)));
}
/** The first measurement that fits, the last one first. */
export function recallPerSetup<T>(key: string, fits: (entry: T) => boolean): T | null {
  try {
    const last = JSON.parse(localStorage.getItem(key) ?? "null") as T | null;
    if (last && fits(last)) return last;
  } catch { /* look at the others */ }
  return others<T>(key).find(fits) ?? null;
}
