// Checks that DATABASE_URL points at a local database and that it answers.
// Read-only: it connects and runs SELECT 1. Never prints the role or password.
//
//   npm run db:preflight
import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

function fail(message: string): never {
    console.error(`db:preflight FAILED: ${message}`);
    process.exit(1);
}

let url: URL;
try {
    url = new URL(process.env.DATABASE_URL ?? "");
} catch {
    fail("DATABASE_URL is missing or is not a valid URL");
}

// A ?host= parameter can override the host in the URL, so check that one
const host = (url.searchParams.get("host") ?? url.hostname).replace(/^\[|\]$/g, "");
console.log(`host:     ${host}`);
console.log(`port:     ${url.port || "5432"}`);
console.log(`database: ${decodeURIComponent(url.pathname.slice(1))}`);

if (!LOCAL_HOSTS.has(host)) {
    fail("the host is not local (localhost, 127.0.0.1 or ::1)");
}

const prisma = new PrismaClient({ log: [] });
try {
    await prisma.$connect();
    await prisma.$queryRaw`SELECT 1`;
    console.log("SELECT 1: ok");
} catch (error: any) {
    // Only the code: Prisma's message names the role
    const code = error?.errorCode ?? error?.code ?? error?.name ?? "unknown error";
    const hint =
        code === "P1000" ? " - the role or password in DATABASE_URL is wrong"
        : code === "P1001" ? " - nothing is answering there; is PostgreSQL running?"
        : code === "P1003" ? " - that database does not exist"
        : "";
    console.error(`db:preflight FAILED: ${code}${hint}`);
    process.exitCode = 1;
} finally {
    await prisma.$disconnect();
}
