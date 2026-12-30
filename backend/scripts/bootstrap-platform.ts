// Sets up an empty platform, in any environment: one SUPER_ADMIN, and three
// default plans if there is no plan at all. Safe to run again: whatever exists
// is left as it is.
//
//   BOOTSTRAP_ADMIN_EMAIL=... BOOTSTRAP_ADMIN_PHONE=+... BOOTSTRAP_ADMIN_PASSWORD=... \
//     npx tsx scripts/bootstrap-platform.ts [--allow-remote]
//
// A database that isn't local needs --allow-remote, and its name typed at the
// prompt. Prints uuids, never the password.
import "dotenv/config";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { Prisma, PrismaClient, type PlanTier } from "@prisma/client";
import bcrypt from "bcryptjs";
import { z } from "zod";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);
// src/config/seed.ts gives every demo account this one
const SEED_PASSWORD = "Admin@123";

const adminSchema = z.object({
    BOOTSTRAP_ADMIN_EMAIL: z.string().trim().toLowerCase().email().max(254),
    BOOTSTRAP_ADMIN_PHONE: z.string().trim().regex(/^\+[1-9]\d{6,14}$/, "must be in international format, e.g. +15550000001"),
    BOOTSTRAP_ADMIN_PASSWORD: z
        .string()
        .refine((p) => p !== SEED_PASSWORD, "is the seed's password")
        .min(12, "must be at least 12 characters")
        // bcrypt ignores everything after byte 72
        .refine((p) => Buffer.byteLength(p) <= 72, "must be at most 72 bytes"),
});

// Prices in cents per month
const DEFAULT_PLANS: Array<{
    name: string; slug: string; tier: PlanTier; description: string; monthly: number;
    quotas: { maxStores: number; maxStaff: number; maxProducts: number };
}> = [
    { name: "Starter", slug: "starter", tier: "STARTER", description: "One shop", monthly: 1900, quotas: { maxStores: 1, maxStaff: 10, maxProducts: 100 } },
    { name: "Standard", slug: "standard", tier: "STANDARD", description: "A few shops", monthly: 4900, quotas: { maxStores: 5, maxStaff: 50, maxProducts: 500 } },
    { name: "Professional", slug: "professional", tier: "PROFESSIONAL", description: "A growing chain", monthly: 9900, quotas: { maxStores: 20, maxStaff: 250, maxProducts: 2000 } },
];
const QUOTA_NAMES = { maxStores: "Stores", maxStaff: "Staff", maxProducts: "Products" } as const;

class BootstrapError extends Error {}

type Admin = { email: string; phoneNumber: string; passwordHash: string };

export async function ensureSuperAdmin(tx: Prisma.TransactionClient, admin: Admin) {
    const matches = await tx.user.findMany({
        where: { OR: [{ email: { equals: admin.email, mode: "insensitive" } }, { phoneNumber: admin.phoneNumber }] },
        select: { uuid: true, email: true, phoneNumber: true, globalRole: true },
    });

    if (matches.length > 0) {
        const [match] = matches;
        const same = matches.length === 1
            && match.email?.toLowerCase() === admin.email
            && match.phoneNumber === admin.phoneNumber
            && match.globalRole === "SUPER_ADMIN";
        // Never promote or rewrite an existing account: whoever holds its
        // password or phone would gain the platform
        if (!same) {
            throw new BootstrapError("another account already uses this email or phone; nothing was changed");
        }
        return { uuid: match.uuid, created: false };
    }

    const user = await tx.user.create({
        data: { ...admin, firstName: "Platform", lastName: "Admin", name: "Platform Admin", globalRole: "SUPER_ADMIN", isVerified: true },
        select: { uuid: true },
    });
    return { uuid: user.uuid, created: true };
}

// Creates the default plans, unless there is any plan already
export async function ensureDefaultPlans(tx: Prisma.TransactionClient) {
    const existing = await tx.plan.count();
    if (existing > 0) return { existing, created: [] };
    return { existing, created: await createDefaultPlans(tx) };
}

export async function createDefaultPlans(tx: Prisma.TransactionClient) {
    const created: Array<{ uuid: string; slug: string }> = [];
    for (const [index, plan] of DEFAULT_PLANS.entries()) {
        created.push(await tx.plan.create({
            data: {
                name: plan.name,
                slug: plan.slug,
                tier: plan.tier,
                description: plan.description,
                displayOrder: index + 1,
                supportedIntervals: ["MONTHLY"],
                versions: { create: { version: 1, priceMonthly: plan.monthly, features: {}, quotas: plan.quotas } },
                prices: { create: { interval: "MONTHLY", currency: "USD", amount: plan.monthly, isDefault: true } },
                quotas: {
                    create: (Object.keys(QUOTA_NAMES) as Array<keyof typeof QUOTA_NAMES>).map((quotaKey) => ({
                        quotaKey, quotaName: QUOTA_NAMES[quotaKey], limit: plan.quotas[quotaKey],
                    })),
                },
            },
            select: { uuid: true, slug: true },
        }));
    }
    return created;
}

// Prints where DATABASE_URL points, and refuses a remote database unless the
// person running this has said so twice
async function confirmDatabase() {
    let url: URL;
    try {
        url = new URL(process.env.DATABASE_URL ?? "");
    } catch {
        throw new BootstrapError("DATABASE_URL is missing or is not a valid URL");
    }
    // A ?host= parameter can override the host in the URL, so check that one
    const host = (url.searchParams.get("host") ?? url.hostname).replace(/^\[|\]$/g, "");
    const database = decodeURIComponent(url.pathname.slice(1));
    console.log(`host:     ${host}`);
    console.log(`database: ${database}`);

    if (LOCAL_HOSTS.has(host)) return;
    if (!process.argv.includes("--allow-remote")) {
        throw new BootstrapError("the host is not local; pass --allow-remote to use it");
    }
    if (!process.stdin.isTTY) {
        throw new BootstrapError("a remote database needs a typed confirmation: run this in a terminal");
    }
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    const typed = await prompt.question("Type the database name to continue: ");
    prompt.close();
    if (typed.trim() !== database) throw new BootstrapError("the name does not match; nothing was changed");
}

async function main() {
    const parsed = adminSchema.safeParse(process.env);
    if (!parsed.success) {
        // Names and reasons only: the values include the password
        throw new BootstrapError(parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; "));
    }
    await confirmDatabase();

    const admin = {
        email: parsed.data.BOOTSTRAP_ADMIN_EMAIL,
        phoneNumber: parsed.data.BOOTSTRAP_ADMIN_PHONE,
        passwordHash: await bcrypt.hash(parsed.data.BOOTSTRAP_ADMIN_PASSWORD, 12),
    };

    const prisma = new PrismaClient({ log: [] });
    try {
        const { superAdmin, others, plans } = await prisma.$transaction(async (tx) => {
            // Two runs at once: the second waits, then finds everything there
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('bootstrap-platform'))`;
            const superAdmin = await ensureSuperAdmin(tx, admin);
            const others = await tx.user.count({ where: { globalRole: "SUPER_ADMIN", uuid: { not: superAdmin.uuid } } });
            return { superAdmin, others, plans: await ensureDefaultPlans(tx) };
        }, { timeout: 20_000 });

        console.log(`super admin: ${superAdmin.uuid} (${superAdmin.created ? "created" : "already there, unchanged"})`);
        if (others > 0) console.log(`note: ${others} other SUPER_ADMIN account(s) exist`);
        for (const plan of plans.created) console.log(`plan ${plan.slug}: ${plan.uuid} (created)`);
        if (plans.existing > 0) console.log(`plans: ${plans.existing} already there, unchanged`);
    } finally {
        await prisma.$disconnect();
    }
}

// Not when a test imports the functions above
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main().catch((error) => {
        // Only our own messages in full: Prisma's can quote connection details
        const reason = error instanceof BootstrapError ? error.message : `${error?.code ?? error?.name ?? "unknown error"}`;
        console.error(`bootstrap-platform FAILED: ${reason}`);
        process.exitCode = 1;
    });
}
