// The real API on a port of its own, for the browser tests. Nothing leaves
// this computer: Redis is an in-memory stand-in, and codes sent by SMS go to
// a file the test reads. It writes to the local database, and to no other.
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const backend = path.resolve(import.meta.dirname, "../../../backend");
const load = createRequire(path.join(backend, "package.json"));
load("dotenv").config({ path: path.join(backend, ".env"), quiet: true });

const database = new URL(process.env.DATABASE_URL ?? "");
if (!["localhost", "127.0.0.1", "[::1]"].includes(database.hostname)) throw new Error(`Not a local database: ${database.hostname}`);
console.log(`Database: ${database.hostname}${database.pathname}`);

process.env.RUN_JOBS = "false";
// Refused at once, so that the stand-in is always what is used
process.env.UPSTASH_REDIS_REST_URL = "http://127.0.0.1:1";
process.env.UPSTASH_REDIS_REST_TOKEN = "unused";
const fakeUpstash = await import(path.join(backend, "scripts/lib/fake-upstash.ts"));
await fakeUpstash.useFakeUpstashIfUnreachable();

const codes = process.env.E2E_CODES;
if (!codes) throw new Error("E2E_CODES names the file for the codes");
mkdirSync(path.dirname(codes), { recursive: true });
writeFileSync(codes, "{}");
const sent: Record<string, string> = {};
const { SMSService } = await import(path.join(backend, "src/services/notification/Sms.service.ts"));
SMSService.send = async ({ to, message }: { to: string; message: string }) => {
    sent[to] = /\b\d{6}\b/.exec(message)?.[0] ?? "";
    writeFileSync(codes, JSON.stringify(sent));
    return { success: true };
};

// A plan to choose. Room for two stores, so that making one twice shows.
const { default: prisma } = await import(path.join(backend, "src/config/prisma.ts"));
const quotas = Object.entries({ maxStores: 2, maxStaff: 5, maxProducts: 50 }).map(([quotaKey, limit]) => ({ quotaKey, quotaName: quotaKey, limit }));
await prisma.plan.upsert({
    where: { slug: "e2e-starter" },
    update: { isActive: true, isPublic: true },
    create: {
        name: "E2E Starter", slug: "e2e-starter", displayOrder: 999,
        versions: { create: { version: 1, priceMonthly: 900, features: {} } },
        prices: { create: { interval: "MONTHLY", amount: 900, isDefault: true } },
        quotas: { create: quotas },
    },
});

await import(path.join(backend, "src/server.ts"));
