import { applyVocalAutotune, type AutotuneSettings } from "./autotune";

// Runs vocal autotune away from the page (see tuner.ts).

export interface TuneRequest {
  serial: number;
  samples: Float32Array;
  sampleRate: number;
  settings: AutotuneSettings;
}

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<TuneRequest>) => void) | null;
  postMessage(message: { serial: number; samples: Float32Array }, transfer: Transferable[]): void;
};

scope.onmessage = ({ data }) => {
  const samples = applyVocalAutotune(data.samples, data.sampleRate, data.settings);
  scope.postMessage({ serial: data.serial, samples }, [samples.buffer as ArrayBuffer]);
};
