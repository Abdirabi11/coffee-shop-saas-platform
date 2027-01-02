import { type ReactNode, useState } from "react";
import { formatMoney } from "@coffee-shop/api-client";
import {
    usePlatformAlerts, usePlatformGrowth, usePlatformHealth, usePlatformOverview, usePlatformRevenue, usePlatformRisk, usePlatformTenantHealth, useWebhookStatistics,
} from "@coffee-shop/api-client/react";
import { Link, useSearchParams } from "react-router";
import { Content } from "@/components/page";
import { QueryView } from "@/components/query-view";
import { Select } from "@/components/select";
import { Tile } from "@/features/dashboard/chart";
import { addDays } from "@/features/dashboard/range";

const RANGES = [["7", "Last 7 days"], ["30", "Last 30 days"], ["90", "Last 90 days"]] as const;
const ALERTS = 20;
// These endpoints don't name a currency. Orders are only ever in this one
// (docs/plan/RULES.md M8), and so are the plans' invoices.
const dollars = (minor: number) => formatMoney(minor, "USD");
const METHODS: Record<string, string> = { CASH: "Cash", CARD_TERMINAL: "Card reader" };

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
    return (
        <section aria-label={title} className="grid gap-3">
            <h2 className="font-medium">{title}</h2>
            {note && <p className="max-w-prose text-sm text-muted-foreground">{note}</p>}
            {children}
        </section>
    );
}
const Tiles = ({ children }: { children: ReactNode }) => <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{children}</div>;

export function OverviewPage() {
    const [params, setParams] = useSearchParams();
    const [days] = RANGES.find(([value]) => value === params.get("days")) ?? RANGES[1];
    // The platform has no time zone of its own, so its days are UTC days
    const [today] = useState(() => new Date().toISOString().slice(0, 10));
    const period = { dateFrom: `${addDays(today, 1 - Number(days))}T00:00:00.000Z`, dateTo: `${today}T23:59:59.999Z` };
    return (
        <Content title="Overview">
            <Now />
            <Failures />
            <div className="max-w-60"><Select label="Period" options={RANGES} value={days} onChange={(event) => setParams({ days: event.target.value })} /></div>
            <Period period={period} />
            <Alerts />
        </Content>
    );
}

function Now() {
    return (
        <Section title="Last 24 hours">
            <QueryView query={usePlatformHealth()}>
                {({ activity }) => (
                    <Tiles>
                        <Tile label="New businesses" value={activity.signups24h.toLocaleString()} />
                        <Tile label="Orders started" value={activity.orders24h.toLocaleString()} />
                        <Tile label="Till payments" value={activity.payments24h.toLocaleString()} />
                    </Tiles>
                )}
            </QueryView>
        </Section>
    );
}

// Each on its own: one that doesn't load mustn't hide the others
function Failures() {
    const health = usePlatformHealth();
    return (
        <Section title="What is failing">
            <Tiles>
                <QueryView query={usePlatformRisk()}>
                    {({ payments }) => <Tile label="Failed payments, last 7 days" value={payments.failed7d.toLocaleString()}>{health.data && `${health.data.issues.failedPayments24h.toLocaleString()} in the last 24 hours`}</Tile>}
                </QueryView>
                <QueryView query={useWebhookStatistics()}>
                    {({ dlqCount }) => <Tile label="Payment notices not processed" value={dlqCount.toLocaleString()}>Sent by Stripe or EVC Plus. <Link to="/platform/payment-notices" className="underline">See them</Link></Tile>}
                </QueryView>
                <QueryView query={usePlatformTenantHealth()}>
                    {({ pastDue }) => <Tile label="Subscriptions past due" value={pastDue.toLocaleString()}>Nothing is switched off because of it</Tile>}
                </QueryView>
            </Tiles>
        </Section>
    );
}

function Period({ period }: { period: { dateFrom: string; dateTo: string } }) {
    const growth = usePlatformGrowth(period);
    const revenue = usePlatformRevenue(period);
    return (
        <QueryView query={usePlatformOverview(period)}>
            {({ tenants, stores, users, orders, revenue: orderMoney, subscriptions }) => (
                <>
                    <Section title="Businesses">
                        <Tiles>
                            <Tile label="Businesses" value={tenants.total.toLocaleString()}>{tenants.active.toLocaleString()} active, {tenants.suspended.toLocaleString()} suspended</Tile>
                            <QueryView query={growth}>{({ tenants: joined }) => <Tile label="New in this period" value={joined.current.toLocaleString()} />}</QueryView>
                            <Tile label="Stores" value={stores.total.toLocaleString()}>{stores.active.toLocaleString()} in business</Tile>
                            <Tile label="People with an account" value={users.total.toLocaleString()}>Customers and staff</Tile>
                        </Tiles>
                    </Section>
                    <Section
                        title="Order money: the businesses' own"
                        note="What customers paid at tills. None of it is the platform's. Online payments aren't counted, nor is any payment that was refunded, even in part. Days are UTC days."
                    >
                        <Tiles>
                            <Tile label="Paid at tills in this period" value={dollars(orderMoney.period)}>{dollars(orderMoney.total)} since the start</Tile>
                            <Tile label="Completed orders in this period" value={orders.period.toLocaleString()}>{orders.total.toLocaleString()} since the start</Tile>
                            <QueryView query={revenue}>
                                {({ byMethod }) => byMethod.map(({ method, revenue: taken, count }) => (
                                    <Tile key={method} label={METHODS[method ?? ""] ?? method ?? "Other"} value={dollars(taken)}>{count.toLocaleString()} {count === 1 ? "payment" : "payments"}</Tile>
                                ))}
                            </QueryView>
                        </Tiles>
                    </Section>
                    <Section
                        title="Plan money: the platform's"
                        note="The platform doesn't charge businesses yet. This adds up invoices that were marked as paid, which doesn't show that any money arrived."
                    >
                        <Tiles>
                            <QueryView query={revenue}>
                                {({ invoices }) => <Tile label="Invoices marked as paid in this period" value={dollars(invoices.revenue)}>{invoices.count.toLocaleString()} {invoices.count === 1 ? "invoice" : "invoices"}</Tile>}
                            </QueryView>
                            <Tile label="Active subscriptions" value={subscriptions.active.toLocaleString()}>{subscriptions.trialing.toLocaleString()} more on a trial, {subscriptions.cancelled.toLocaleString()} ended</Tile>
                        </Tiles>
                    </Section>
                </>
            )}
        </QueryView>
    );
}

function Alerts() {
    return (
        <Section title="Open alerts" note={`The ${ALERTS} most urgent, at most. They can't be closed from here yet.`}>
            <QueryView query={usePlatformAlerts(ALERTS)}>
                {({ alerts }) => alerts.length === 0 ? <p className="text-sm">None.</p> : (
                    <ul className="grid gap-2">
                        {alerts.map(({ uuid, level, title, message, createdAt }) => (
                            <li key={uuid} className="rounded-lg border bg-card p-3 text-sm">
                                <p><strong>{title}</strong> <span className="text-muted-foreground">{level.toLowerCase()}, {new Date(createdAt).toLocaleString()}</span></p>
                                <p className="break-words">{message}</p>
                            </li>
                        ))}
                    </ul>
                )}
            </QueryView>
        </Section>
    );
}
