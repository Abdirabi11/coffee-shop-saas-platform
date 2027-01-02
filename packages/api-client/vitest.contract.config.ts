import { defineConfig } from "vitest/config";

// Against a running server, so not among the normal tests
export default defineConfig({ test: { include: ["src/**/*.contract.ts"], testTimeout: 20_000, hookTimeout: 20_000 } });
