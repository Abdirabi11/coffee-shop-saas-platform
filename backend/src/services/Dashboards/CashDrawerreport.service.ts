import dayjs from "dayjs";
import utc from "dayjs/plugin/utc.js";
import timezone from "dayjs/plugin/timezone.js";
import type { Prisma } from "@prisma/client";
import prisma from "../../config/prisma.ts"
import { withCache } from "../../infrastructure/cache/cache.ts";
import { DailyReconciliationService } from "../payment/DailyReconciliation.service.ts";
import { CashDrawerService } from "../staff/CashDrawer.service.ts";

dayjs.extend(utc);
dayjs.extend(timezone);

// CashDrawerService writes startingCash, openedAt, closedAt, variance and
// notes. The model's older columns (openingBalance, sessionStart, sessionEnd,
// cashVariance, closingNotes) are filled by nothing: reading them reported
// every drawer as balanced. Only sessionStart still has a few old rows.
type DrawerRow = {
    startingCash: number;
    openedAt: Date | null;
    sessionStart: Date | null;
    closedAt: Date | null;
    variance: number | null;
    notes: string | null;
};
const sessionOf = (drawer: DrawerRow) => ({
    sessionStart: drawer.openedAt ?? drawer.sessionStart,
    sessionEnd: drawer.closedAt,
    openingBalance: drawer.startingCash,
    cashVariance: drawer.variance, // null until the cash is counted
    closingNotes: drawer.notes,
});

const openedIn = (window: Prisma.DateTimeFilter): Prisma.CashDrawerWhereInput => ({
    OR: [{ openedAt: window }, { openedAt: null, sessionStart: window }],
});

// Money that came in, refunded since or not: the set closeDrawer counts
const COLLECTED = ["COMPLETED", "PARTIALLY_REFUNDED", "REFUNDED"] as const;

// What an offline sale really collected (CashierPaymentService keeps it in
// the snapshot; the payment itself is recorded at the server's total)
function offlineSaleOf(snapshot: Prisma.JsonValue) {
    const capture = (snapshot as { offlineCapture?: { collectedAmount: number; variance: number; soldAt: string } } | null)?.offlineCapture;
    return capture ? { collectedAmount: capture.collectedAmount, variance: capture.variance, soldAt: capture.soldAt } : null;
}
 
// Sales per drawer and method, keyed "drawerUuid:METHOD". The drawer's own
// count columns are never written.
async function salesCounts(drawerUuids: string[]) {
    const groups = await prisma.payment.groupBy({
        by: ["drawerUuid", "paymentMethod"],
        where: { drawerUuid: { in: drawerUuids }, status: { in: [...COLLECTED] } },
        _count: { _all: true },
    });
    return new Map(groups.map((g) => [`${g.drawerUuid}:${g.paymentMethod}`, g._count._all]));
}

function varianceStatus(cashVariance: number | null, cardVariance: number) {
    if (cashVariance === null) return "NOT_COUNTED";
    const size = Math.abs(cashVariance + cardVariance);
    return size <= 100 ? "BALANCED" : size <= 500 ? "MINOR_VARIANCE" : "SIGNIFICANT_VARIANCE";
}

export class CashDrawerReportService {
    //SHIFT REPORT — generated when drawer is closed
    //This is the report a manager reviews before sign-off
    static async getShiftReport(drawerUuid: string) {
        const drawer = await prisma.cashDrawer.findUnique({
            where: { uuid: drawerUuid },
            include: {
                store: { select: { name: true, currency: true } },
                cashDrops: true,
            },
        });
    
        if (!drawer) {
            throw new Error("DRAWER_NOT_FOUND");
        }
    
        const session = sessionOf(drawer);
        const sessionStart = session.sessionStart ?? drawer.createdAt;
        const sessionEnd = session.sessionEnd ?? new Date();

        // Closing stores these; for a drawer still open, the same sums so far
        const totals = drawer.status === "OPEN"
            ? await CashDrawerService.expectedTotals(prisma, drawer)
            : { expectedCash: drawer.expectedCash, refunded: drawer.refunds ?? 0 };
    
        // Payments linked to this drawer (Payment.drawerUuid), the same set
        // closeDrawer counts expected cash from. Matching on terminalId instead
        // would pull in every terminal-less payment when the drawer has none.
        const payments = await prisma.payment.findMany({
            where: {
                tenantUuid: drawer.tenantUuid,
                storeUuid: drawer.storeUuid,
                drawerUuid: drawer.uuid,
                paymentFlow: "CASHIER",
                status: { in: [...COLLECTED, "VOIDED"] },
            },
            select: {
                uuid: true,
                amount: true,
                paymentMethod: true,
                status: true,
                processedBy: true,
                processedAt: true,
                amountTendered: true,
                changeGiven: true,
                voidedAt: true,
                voidReason: true,
                snapshot: true,
                order: {
                    select: { orderNumber: true },
                },
            },
            orderBy: { processedAt: "asc" },
        });
    
        // Separate active and voided
        const activePayments = payments.filter((p) => p.status !== "VOIDED");
        const voidedPayments = payments.filter((p) => p.status === "VOIDED");
    
        // Calculate totals
        const cashPayments = activePayments.filter((p) => p.paymentMethod === "CASH");
        const cardPayments = activePayments.filter((p) => p.paymentMethod === "CARD_TERMINAL");
    
        const cashTotal = cashPayments.reduce((s, p) => s + p.amount, 0);
        const cardTotal = cardPayments.reduce((s, p) => s + p.amount, 0);
        const voidedTotal = voidedPayments.reduce((s, p) => s + p.amount, 0);
    
        const offlineSales = activePayments.flatMap((p) => offlineSaleOf(p.snapshot) ?? []);

        // Duration
        const durationMinutes = dayjs(sessionEnd).diff(dayjs(sessionStart), "minute");
        const durationFormatted = `${Math.floor(durationMinutes / 60)}h ${durationMinutes % 60}m`;
    
        // Transaction rate
        const transactionsPerHour =
            durationMinutes > 0
                ? Math.round((activePayments.length / (durationMinutes / 60)) * 10) / 10
                : 0;
        
            return {
            drawer: {
                uuid: drawer.uuid,
                terminalId: drawer.terminalId,
                storeName: drawer.store.name,
                currency: drawer.store.currency,
                status: drawer.status,
            },
            session: {
                openedBy: drawer.openedBy,
                closedBy: drawer.closedBy,
                sessionStart: session.sessionStart,
                sessionEnd: session.sessionEnd,
                duration: durationFormatted,
                durationMinutes,
            },
            balances: {
                openingBalance: session.openingBalance,
                cashRefunds: totals.refunded,
                expectedCash: totals.expectedCash,
                expectedCard: drawer.expectedCard,
                actualCash: drawer.actualCash,
                actualCard: drawer.actualCard,
                cashVariance: session.cashVariance,
                cardVariance: drawer.cardVariance,
            },
            transactions: {
                total: activePayments.length,
                cash: {
                    count: cashPayments.length,
                    total: cashTotal,
                },
                card: {
                    count: cardPayments.length,
                    total: cardTotal,
                },
                voided: {
                    count: voidedPayments.length,
                    total: voidedTotal,
                    details: voidedPayments.map((p) => ({
                        orderNumber: p.order.orderNumber,
                        amount: p.amount,
                        voidedAt: p.voidedAt,
                        reason: p.voidReason,
                    })),
                },
                // Cash sales synced after being taken offline: variance is what
                // was collected minus what the server says the order cost
                offline: {
                    count: offlineSales.length,
                    variance: offlineSales.reduce((s, o) => s + o.variance, 0),
                },
                totalSales: cashTotal + cardTotal,
                averageTransaction:
                activePayments.length > 0
                    ? Math.round((cashTotal + cardTotal) / activePayments.length)
                    : 0,
                transactionsPerHour,
            },
            variance: {
                counted: session.cashVariance !== null,
                hasCashVariance: (session.cashVariance ?? 0) !== 0,
                hasCardVariance: drawer.cardVariance !== 0,
                cashVariance: session.cashVariance,
                cardVariance: drawer.cardVariance,
                totalVariance: session.cashVariance === null ? null : session.cashVariance + drawer.cardVariance,
                status: varianceStatus(session.cashVariance, drawer.cardVariance),
                approved: drawer.varianceApproved,
                approvedBy: drawer.varianceApprovedBy,
            },
            closingNotes: session.closingNotes,
            // Full transaction log for audit
            transactionLog: activePayments.map((p) => ({
                orderNumber: p.order.orderNumber,
                amount: p.amount,
                method: p.paymentMethod,
                processedBy: p.processedBy,
                processedAt: p.processedAt,
                amountTendered: p.amountTendered,
                changeGiven: p.changeGiven,
                status: p.status,
                offlineSale: offlineSaleOf(p.snapshot),
            })),
        };
    }
 
    //SESSION HISTORY — list of drawer sessions for a store
    static async getSessionHistory(input: {
        storeUuid: string;
        days?: number;
        terminalId?: string;
        limit?: number;
    }) {
        const days = input.days ?? 7;
        const since = dayjs().subtract(days, "day").startOf("day").toDate();

        // Not cached: a variance just approved must not show as still waiting
        const rows = await prisma.cashDrawer.findMany({
            where: {
                storeUuid: input.storeUuid,
                ...openedIn({ gte: since }),
                ...(input.terminalId && { terminalId: input.terminalId }),
            },
            orderBy: { createdAt: "desc" },
            take: input.limit ?? 50,
            select: {
                uuid: true,
                terminalId: true,
                drawerNumber: true,
                status: true,
                user: { select: { uuid: true, firstName: true, lastName: true } },
                openedBy: true,
                closedBy: true,
                openedAt: true,
                sessionStart: true,
                closedAt: true,
                startingCash: true,
                expectedCash: true,
                actualCash: true,
                variance: true,
                varianceApproved: true,
                varianceApprovedBy: true,
                totalSales: true,
                notes: true,
            },
        });
        const counts = await salesCounts(rows.map((r) => r.uuid));

        const sessions = rows.map(({ openedAt, closedAt, startingCash, variance, notes, sessionStart, ...drawer }) => ({
            ...drawer,
            ...sessionOf({ openedAt, closedAt, startingCash, variance, notes, sessionStart }),
            // Both are only worked out when the drawer closes
            expectedCash: drawer.status === "OPEN" ? null : drawer.expectedCash,
            totalSales: drawer.status === "OPEN" ? null : drawer.totalSales,
            cashSalesCount: counts.get(`${drawer.uuid}:CASH`) ?? 0,
            cardSalesCount: counts.get(`${drawer.uuid}:CARD_TERMINAL`) ?? 0,
        }));
        // RECONCILING: shut, with a variance a manager has to sign off
        const shut = sessions.filter((s) => s.status !== "OPEN");

        return {
            period: { days, since },
            sessions,
            summary: {
                totalSessions: sessions.length,
                openSessions: sessions.length - shut.length,
                closedSessions: shut.filter((s) => s.status === "CLOSED").length,
                awaitingApproval: shut.filter((s) => s.status === "RECONCILING").length,
                sessionsWithVariance: shut.filter((s) => Math.abs(s.cashVariance ?? 0) > 100).length,
                totalSalesVolume: shut.reduce((sum, s) => sum + (s.totalSales ?? 0), 0),
                totalCashVariance: shut.reduce((sum, s) => sum + Math.abs(s.cashVariance ?? 0), 0),
            },
        };
    }
 
    //TERMINAL PERFORMANCE — compare terminals in a store
    static async getTerminalPerformance(storeUuid: string, days: number = 30) {
        const since = dayjs().subtract(days, "day").startOf("day").toDate();
    
        const cacheKey = `drawer:terminal-perf:${storeUuid}:${days}d`;
    
        return withCache(cacheKey, 600, async () => {
            const sessions = await prisma.cashDrawer.findMany({
                where: {
                    storeUuid,
                    status: { in: ["CLOSED", "RECONCILING"] },
                    ...openedIn({ gte: since }),
                },
                select: {
                    uuid: true,
                    terminalId: true,
                    totalSales: true,
                    variance: true,
                    openedAt: true,
                    sessionStart: true,
                    closedAt: true,
                },
            });
            const counts = await salesCounts(sessions.map((s) => s.uuid));
        
            // Group by terminal
            const byTerminal = new Map<
                string,
                {
                    sessions: number;
                    totalSales: number;
                    totalTransactions: number;
                    totalVariance: number;
                    avgSessionDuration: number;
                }
            >();
    
            for (const s of sessions) {
                const terminalKey = s.terminalId ?? "UNASSIGNED";
                const existing = byTerminal.get(terminalKey) ?? {
                    sessions: 0,
                    totalSales: 0,
                    totalTransactions: 0,
                    totalVariance: 0,
                    avgSessionDuration: 0,
                };
        
                const duration = s.closedAt
                    ? dayjs(s.closedAt).diff(dayjs(s.openedAt ?? s.sessionStart), "minute")
                    : 0;
        
                existing.sessions++;
                existing.totalSales += s.totalSales ?? 0;
                existing.totalTransactions += (counts.get(`${s.uuid}:CASH`) ?? 0) + (counts.get(`${s.uuid}:CARD_TERMINAL`) ?? 0);
                existing.totalVariance += Math.abs(s.variance ?? 0);
                existing.avgSessionDuration += duration;
        
                byTerminal.set(terminalKey, existing);
            }
        
            // Calculate averages
            return Array.from(byTerminal.entries())
                .map(([terminalId, data]) => ({
                    terminalId,
                    sessions: data.sessions,
                    totalSales: data.totalSales,
                    avgSalesPerSession:
                        data.sessions > 0 ? Math.round(data.totalSales / data.sessions) : 0,
                    totalTransactions: data.totalTransactions,
                    avgTransactionsPerSession:
                        data.sessions > 0
                        ? Math.round(data.totalTransactions / data.sessions)
                        : 0,
                    totalVariance: data.totalVariance,
                    avgVariance:
                        data.sessions > 0
                        ? Math.round(data.totalVariance / data.sessions)
                        : 0,
                    avgSessionDurationMinutes:
                        data.sessions > 0
                        ? Math.round(data.avgSessionDuration / data.sessions)
                        : 0,
                }))
                .sort((a, b) => b.totalSales - a.totalSales);
        });
    }
 
    //DAILY DRAWER SUMMARY — all drawers for a store on a given day
    //localDate: YYYY-MM-DD where the store is; today there when omitted
    static async getDailySummary(storeUuid: string, localDate?: string) {
        const store = await prisma.store.findUniqueOrThrow({ where: { uuid: storeUuid }, select: { timezone: true } });
        const tz = DailyReconciliationService.safeTimezone(store.timezone);
        const day = localDate ?? dayjs().tz(tz).format("YYYY-MM-DD");
        const { start, end, dateKey } = DailyReconciliationService.localDayWindow(tz, day);
    
        const drawers = await prisma.cashDrawer.findMany({
            where: {
                storeUuid,
                ...openedIn({ gte: start, lt: end }),
            },
            orderBy: { createdAt: "asc" },
        });
    
        // RECONCILING ones are shut too: counted, waiting for a sign-off
        const closed = drawers.filter((d) => d.status !== "OPEN");
        const open = drawers.filter((d) => d.status === "OPEN");
    
        return {
            date: dateKey,
            timezone: tz,
            storeUuid,
            drawers: drawers.map((d) => ({
                uuid: d.uuid,
                terminalId: d.terminalId,
                status: d.status,
                openedBy: d.openedBy,
                closedBy: d.closedBy,
                sessionStart: d.openedAt ?? d.sessionStart,
                sessionEnd: d.closedAt,
                totalSales: d.totalSales,
                cashVariance: d.variance,
                cardVariance: d.cardVariance,
            })),
            summary: {
                totalSessions: drawers.length,
                openSessions: open.length,
                closedSessions: closed.length,
                totalSales: closed.reduce((s, d) => s + (d.totalSales ?? 0), 0),
                totalCashVariance: closed.reduce(
                (s, d) => s + (d.variance ?? 0),
                0
                ),
                totalCardVariance: closed.reduce(
                    (s, d) => s + (d.cardVariance ?? 0),
                    0
                ),
                hasOpenDrawers: open.length > 0,
            },
        };
    }
}