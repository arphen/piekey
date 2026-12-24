// What the rooms tell the water. One publisher at a time is heard, whichever water is drawn.
import { useSyncExternalStore } from "react";
import type { RoomMoment, RoomStage } from "../../pool/stage";

export type WaterScene =
  | "home"
  | "library"
  | "song"
  | "progress"
  | "practice"
  | "free"
  | "looper"
  | "studio"
  | "sing"
  | "tuner"
  | "metronome";

/** Decorative playing state published by PracticeAtmosphere so AbyssalWater arouses smoothly with playing. */
export interface WaterDrive {
  playing: boolean;
  level: number;
  heardAt: number;
  flow?: number;
  hitSerial: number;
  onsetSerial?: number;
  noteX: number;
  noteY: number;
  noteHue: number;
  noteAt: number;
  beatSerial: number;
  beatIndex: number;
  beatActive: boolean;
  beatCounting: boolean;
  decay?: number;
  missSerial?: number;
  stage?: RoomStage;
  intensity?: number; // 0..1 closeness to the player's edge + groove
  moment?: RoomMoment | null;
}

const waterDrives: { current: WaterDrive }[] = [];
let labDriveOverride: { current: WaterDrive } | null = null;
export const waterDriveWakers = new Set<() => void>();
const liveListeners = new Set<() => void>();
export const notifyLive = () => { liveListeners.forEach((fn) => fn()); };
let poolPaceOverride: number | null = null;
export const poolPace = (): number | null => poolPaceOverride;

/** Dev scrubber hook (.harness/gl.html): overrides the active WaterDrive without playing a guitar. */
export function setWaterLabOverride(drive: { current: WaterDrive } | null): void {
  labDriveOverride = drive;
  waterDriveWakers.forEach((fn) => fn());
}

/** Lets PoolHost share its paced crescendo curve with AbyssalWater so the foreground water and mist veil breathe together. */
export function publishPoolPace(pace: number | null): void {
  poolPaceOverride = pace;
}

/** Kept for PoolHost lifecycle hooks (AbyssalWater remains the primary unbroken foreground surface). */
export function setLivingPoolActive(_active: boolean): void {
  if (!_active) poolPaceOverride = null;
}

/** Registers the active decorative driver (last mounted wins; nested tools cleanly push/pop). */
export function publishWaterDrive(drive: { current: WaterDrive }): () => void {
  waterDrives.push(drive);
  waterDriveWakers.forEach((fn) => fn());
  return () => {
    const i = waterDrives.lastIndexOf(drive);
    if (i >= 0) waterDrives.splice(i, 1);
    waterDriveWakers.forEach((fn) => fn());
  };
}

/** Wakes AbyssalWater when new decorative playing input, hits, or beats arrive. */
export function wakeWaterDrive(): void {
  waterDriveWakers.forEach((fn) => fn());
}

/** True while AbyssalWater's live WebGL canvas is mounted, so rooms avoid running a duplicate WebGL water pass. */
export function hasLiveAbyssalWater(): boolean {
  return waterDriveWakers.size > 0;
}

const subscribeLive = (listener: () => void) => {
  liveListeners.add(listener);
  return () => { liveListeners.delete(listener); };
};

/** Reactive subscription to whether AbyssalWater's shared WebGL canvas is live. */
export function useLiveAbyssalWater(): boolean {
  return useSyncExternalStore(subscribeLive, hasLiveAbyssalWater, hasLiveAbyssalWater);
}

export const activeWaterDrive = (): WaterDrive | null =>
  labDriveOverride?.current ?? (waterDrives.length ? waterDrives[waterDrives.length - 1].current : null);
