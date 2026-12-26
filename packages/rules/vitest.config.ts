import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // oxlint-disable-next-line landmines/no-flake-masking-timeout -- walking every state takes about 25 seconds
    testTimeout: 110_000,
  },
});
