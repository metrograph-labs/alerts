import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
    // A test of a full pass moves a fake clock in steps with real pauses (finish in src/instance.test.ts). Its time grows with the sources.
    // On 2026-12-04 a pass of the status pages took more than the default limit of 5 s on a CI runner.
    // This limit is more than 3 times the bound of the steps of finish: 12 s of pauses.
    testTimeout: 60_000,
  },
});
