import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    // Tests that call real Linear are named *.live.test.ts and never run in CI (tech rule 10).
    exclude: ["tests/**/*.live.test.ts", "node_modules/**"],
    environment: "node",
  },
});
