// Counts rows whose text was stored HTML-escaped ("Joe&#x27;s") by the input
// sanitizer before 2026-12-29. Read-only: SELECTs, never a write.
//
//   npx tsx scripts/report-escaped-text.ts
//
// Prints a count and up to five sample uuids per column, never the text. A
// match can also be text somebody really typed that way.
import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const ENTITIES = ["&amp;", "&lt;", "&gt;", "&quot;", "&#x27;", "&#x2F;", "&#x5C;", "&#96;"];

const COLUMNS = {
    tenant: ["name"],
    store: ["name", "address"],
    category: ["name", "description"],
    product: ["name", "description"],
    optionGroup: ["name", "description"],
    option: ["name", "description"],
    user: ["firstName", "lastName"],
} as const;

const url = new URL(process.env.DATABASE_URL ?? "postgresql://unset");
console.log(`host: ${url.hostname}  database: ${decodeURIComponent(url.pathname.slice(1))}\n`);

const prisma = new PrismaClient({ log: [] });
let total = 0;
try {
    for (const [model, fields] of Object.entries(COLUMNS)) {
        const table = (prisma as any)[model];
        for (const field of fields) {
            const where = { OR: ENTITIES.map((entity) => ({ [field]: { contains: entity } })) };
            const count: number = await table.count({ where });
            const samples: { uuid: string }[] = count
                ? await table.findMany({ where, select: { uuid: true }, orderBy: { uuid: "asc" }, take: 5 })
                : [];
            total += count;
            console.log(`${`${model}.${field}`.padEnd(26)}${String(count).padStart(6)}  ${samples.map((row) => row.uuid).join(" ")}`.trimEnd());
        }
    }
    console.log(`\n${total} escaped value(s) found`);
} finally {
    await prisma.$disconnect();
}
