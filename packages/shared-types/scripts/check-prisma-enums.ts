// Compares this package's enums with backend/prisma/schema.prisma and exits 1
// if a value was added, removed or renamed on one side only. Runs in `test`.
//
//   node scripts/check-prisma-enums.ts [path/to/schema.prisma]
import { readFileSync } from "node:fs";
import { DayOfWeek, DrawerStatus, GlobalRole, OrderStatus, OrderType, PaymentMethod, PaymentStatus, RefundStatus, StoreRole, TenantRole, TenantStatus } from "../src/index.ts";

const ours: Record<string, Record<string, string>> = {
    DayOfWeek, DrawerStatus, GlobalRole, OrderStatus, OrderType, PaymentMethod, PaymentStatus, RefundStatus, StoreRole, TenantRole, TenantStatus,
};

const path = process.argv[2] ?? new URL("../../../backend/prisma/schema.prisma", import.meta.url);
const schema = readFileSync(path, "utf8").replace(/\/\/.*$/gm, "");

const problems: string[] = [];
for (const [name, values] of Object.entries(ours)) {
    const body = schema.match(new RegExp(`^enum\\s+${name}\\s*\\{([^}]*)\\}`, "m"))?.[1];
    if (body === undefined) {
        problems.push(`${name}: not in the schema`);
        continue;
    }
    // The first word of each line: a value can be followed by @map(...)
    const theirs = body.split("\n").flatMap((line) => line.match(/^\s*(\w+)/)?.[1] ?? []);
    const mine = Object.keys(values);
    for (const value of theirs) if (!mine.includes(value)) problems.push(`${name}.${value}: only in the schema`);
    for (const value of mine) if (!theirs.includes(value)) problems.push(`${name}.${value}: only in shared-types`);
    for (const [key, value] of Object.entries(values)) if (key !== value) problems.push(`${name}.${key} is "${value}"`);
}

if (problems.length > 0) {
    console.error(`shared-types and the Prisma schema differ:\n${problems.map((p) => `  ${p}`).join("\n")}`);
    process.exit(1);
}
console.log(`${Object.keys(ours).length} enums match the Prisma schema`);
