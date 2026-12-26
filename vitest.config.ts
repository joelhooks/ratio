import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tools/oxlint/**/*.test.ts"],
    setupFiles: ["tools/oxlint/rule-tester.ts"],
  },
});
