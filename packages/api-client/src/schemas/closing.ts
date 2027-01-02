import { z } from "zod";
import { inside, zDate, zMinor } from "./common.ts";

// ── Drawers ──

const person = z.object({ uuid: z.string(), firstName: z.string().nullable(), lastName: z.string().nullable() });
export const drawerSessions = inside("data", z.object({
    sessions: z.array(z.object({
        uuid: z.string(),
        terminalId: z.string().nullable(),
        drawerNumber: z.string().nullable(),
        status: z.string(), // RECONCILING: waits for a count or a sign-off
        user: person.nullable(),
        sessionStart: z.string().nullable(),
        sessionEnd: z.string().nullable(),
        openingBalance: zMinor,
        expectedCash: zMinor.nullable(), // null while it is open
        actualCash: zMinor.nullable(), // null until it is counted
        cashVariance: zMinor.nullable(),
        varianceApproved: z.boolean(),
        totalSales: zMinor.nullable(),
    })),
}));
export type DrawerSession = z.output<typeof drawerSessions>["sessions"][number];

const countAndTotal = z.object({ count: z.int(), total: zMinor });
export const shiftReport = inside("data", z.object({
    drawer: z.object({ currency: z.string(), status: z.string() }),
    session: z.object({ duration: z.string() }),
    balances: z.object({ openingBalance: zMinor, cashRefunds: zMinor, expectedCash: zMinor.nullable(), actualCash: zMinor.nullable(), cashVariance: zMinor.nullable() }),
    transactions: z.object({
        cash: countAndTotal,
        card: countAndTotal,
        voided: countAndTotal,
        offline: z.object({ count: z.int(), variance: zMinor }), // what was collected, less what the orders cost
    }),
    variance: z.object({ approved: z.boolean() }),
    closingNotes: z.string().nullable(),
    transactionLog: z.array(z.object({
        orderNumber: z.string(),
        amount: zMinor,
        method: z.string(),
        processedAt: z.string().nullable(),
        status: z.string(),
        offlineSale: z.object({ collectedAmount: zMinor, variance: zMinor, soldAt: z.string() }).nullable(),
    })),
}));

// ── A day at a store ──

// The day's date as midnight UTC: a name for the day, not an instant
const day = z.string().transform((at) => at.slice(0, 10)).pipe(zDate);
const figures = z.object({
    uuid: z.string(),
    date: day,
    timezone: z.string(),
    status: z.string(),
    grossCollected: zMinor,
    refundsTotal: zMinor,
    providerFees: zMinor,
    netCollected: zMinor,
    ordersTotal: zMinor, // what the orders of these payments cost
    totalVariance: zMinor, // gross, less ordersTotal
    cashVariance: zMinor, // of the drawers closed that day
    hasVariance: z.boolean(),
});
export const closedDays = inside("data", z.object({ reports: z.array(figures) }));
export type ClosedDay = z.output<typeof closedDays>["reports"][number];

// Null: not closed yet
export const closedDay = inside("data", z.union([
    z.object({ status: z.literal("NOT_AVAILABLE") }).transform(() => null),
    figures.extend({
        cashDeclared: zMinor, cardDeclared: zMinor, onlineDeclared: zMinor,
        cashRefunds: zMinor, cardRefunds: zMinor, onlineRefunds: zMinor,
        missingPayments: z.array(z.string()), // completed orders that nobody paid
        extraPayments: z.array(z.string()), // payments kept for cancelled orders
        resolvedAt: z.string().nullable(),
        resolutionNotes: z.string().nullable(),
    }),
]));
export type DayReport = NonNullable<z.output<typeof closedDay>>;

export const resolveDayBody = z.object({
    resolution: z.enum(["EXPLAINED", "CORRECTED", "ACCEPTED", "ESCALATED"]),
    resolutionNotes: z.string().trim().min(10).max(1000),
});
