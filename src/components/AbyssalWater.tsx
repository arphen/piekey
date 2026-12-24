import { useCallback, useState } from "react";
import { ClassicWater } from "./abyssal/ClassicWater";
import { FlowingWater } from "./abyssal/FlowingWater";
import { useFlowingWater } from "./abyssal/preference";
import type { WaterScene } from "./abyssal/drive";

export {
  hasLiveAbyssalWater,
  publishPoolPace,
  publishWaterDrive,
  setLivingPoolActive,
  setWaterLabOverride,
  useLiveAbyssalWater,
  wakeWaterDrive,
  type WaterDrive,
  type WaterScene,
} from "./abyssal/drive";

/** The lagoon behind every screen: flowing, or as it was before when that is chosen or all the browser can do. */
export function AbyssalWater({ scene, suspended = false }: { scene: WaterScene; suspended?: boolean }) {
  const flowing = useFlowingWater();
  const [unavailable, setUnavailable] = useState(false);
  const onUnavailable = useCallback(() => setUnavailable(true), []);
  return flowing.on && !unavailable
    ? <FlowingWater scene={scene} suspended={suspended} onUnavailable={onUnavailable} />
    : <ClassicWater scene={scene} suspended={suspended} />;
}
