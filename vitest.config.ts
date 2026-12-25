import { defineConfig, mergeConfig } from "vitest/config";
import app from "./vite.config";

// Only the app's own tests: copies of the source elsewhere in the folder are not part of the suite.
export default mergeConfig(app, defineConfig({
  test: {
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["src/__tests__/kit/browserStorage.ts"],
  },
}));
