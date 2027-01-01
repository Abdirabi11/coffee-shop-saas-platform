import path from "node:path";
import { defineConfig } from "@playwright/test";

// Ports of its own, so that it runs beside `pnpm dev`. Needs the local
// database and an installed Chrome.
const API = "http://localhost:5104";
const APP = "http://localhost:5174";
const cache = path.join(import.meta.dirname, "node_modules/.cache/e2e");
// The tests read it too
process.env.E2E_CODES = path.join(cache, "codes.json");
const dist = path.join(cache, "dist");

export default defineConfig({
    testDir: "e2e",
    outputDir: path.join(cache, "results"),
    timeout: 60_000,
    workers: 1,
    reporter: "list",
    use: { baseURL: APP, channel: "chrome", trace: "retain-on-failure" },
    webServer: [
        {
            command: "pnpm --filter @coffee-shop/backend exec tsx ../apps/admin/e2e/api.ts",
            url: `${API}/api/plans?isPublic=true`,
            env: { PORT: "5104", CORS_ORIGINS: APP, LOG_LEVEL: "fatal", E2E_CODES: process.env.E2E_CODES },
            gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
        },
        {
            command: `pnpm exec vite build --outDir "${dist}" --emptyOutDir --logLevel error && pnpm exec vite preview --outDir "${dist}" --port 5174 --strictPort`,
            url: APP,
            env: { API_ORIGIN: API },
        },
    ],
});
