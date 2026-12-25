// A guitar the app has not heard before is listened to first, once for each input it is played through.

import { useEffect, useRef } from "react";
import { currentInputSetup } from "../../audio/setup";
import { loadProfile } from "../../listen/calibration";
import type { InputApi } from "../../listen/useInput";

const setupKey = () => {
  const setup = currentInputSetup();
  return setup ? `${setup.deviceId}:${setup.sampleRate}` : null;
};

/** Opens calibration when it is needed. Call what it returns when calibration was finished or skipped. */
export function useCalibrationCheck(input: InputApi, enabled: boolean, open: () => void): () => void {
  const checked = useRef(new Set<string>());
  const skippedEarly = useRef(false); // skipped while the input was still opening: that counts for the one that opens
  const key = setupKey();
  useEffect(() => {
    if (!enabled || input.status !== "listening" || input.paused || !key || checked.current.has(key)) return;
    checked.current.add(key);
    if (skippedEarly.current) skippedEarly.current = false;
    else if (!loadProfile()) open();
  }, [enabled, input.status, input.paused, key, open]);
  return () => {
    const opened = setupKey();
    if (opened) checked.current.add(opened);
    else skippedEarly.current = true;
  };
}
