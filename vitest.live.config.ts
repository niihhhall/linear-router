import { existsSync } from "node:fs";
import { defineConfig } from "vitest/config";

// Live tests read keys from .env on the dev PC. They are read-only and never run in CI.
if (existsSync(".env")) process.loadEnvFile(".env");

export default defineConfig({
  test: {
    include: ["tests/live/**/*.live.test.ts"],
    environment: "node",
    testTimeout: 60_000,
  },
});
