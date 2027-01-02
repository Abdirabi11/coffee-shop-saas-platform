// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { type Answer, account, failed, hasSession, ME, member, open, press, ROTATE } from "@/test/open-app";
import { at, drawers, HISTORY, ok, row } from "@/test/orders";
import { ticksFor } from "./chart";
import { fileName, money, text, toCsv } from "./csv";
import { everyDay, lastDays } from "./range";

const profile = (name: string, timezone = "Africa/Mogadishu") => ({ uuid: `s-${name}`, name, slug: name, description: null, city: `${name} city`, address: null, latitude: null, longitude: null, timezone, phone: null, email: null, currency: "USD", status: "ACTIVE" });
const revenue = { gross: 9000, refunds: 1000, providerFees: 250, payments: 4 };
const DAY = "dateFrom=2026-12-31T21%3A00%3A00.000Z&dateTo=2027-01-01T";
const AT = "/api/dashboards/store/s-North";
const today = ok({ data: { date: "2027-01-01", timezone: "Africa/Mogadishu", orders: { active: 1, today: 5, completed: 3 }, revenue: { today: 7750, ...revenue }, performance: {} } });
const store: Record<string, Answer | Answer[]> = {
    ...at("MANAGER"), "/api/store/s-North": ok({ data: { ...profile("North"), taxRate: 0, serviceChargeRate: 0, isOpen: true } }),
    [`${AT}/overview`]: today,
    [`${AT}/peak-hours?${DAY}20%3A59%3A59.999Z`]: ok({ data: [{ hour: 9, orders: 4, revenue: 1 }, { hour: 8, orders: 1, revenue: 1 }] }),
    [`${AT}/products?${DAY}21%3A00%3A00.000Z`]: ok({ data: [{ product: { uuid: "p1", name: "=Latte" }, quantitySold: 6, revenue: 2700 }, { quantitySold: 1, revenue: 300 }] }),
    "/api/order/stats?storeUuid=s-North&startDate=2026-12-31T21%3A00%3A00.000Z&endDate=2027-01-01T20%3A59%3A59.999Z": ok({ stats: { completedOrders: 3, averageOrderValue: 2583 } }),
    "/api/staff/time-entry/active/s-North": ok({ entries: [{ uuid: "e1", clockInAt: "2027-01-01T05:00:00.000Z", hourlyRate: 9, user: { firstName: "Cy", lastName: "Till" } }] }),
    [HISTORY]: drawers,
};
const saved = () => {
    const files: Array<{ name: string; blob: Blob }> = [];
    let blob: Blob;
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: (next: Blob) => { blob = next; return "blob:x"; }, revokeObjectURL: () => {} }));
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { files.push({ name: this.download, blob }); });
    return files;
};
const tile = async (name: string) => (await screen.findByRole("group", { name })).textContent;

it("shows a store's own day, as the server counted it", async () => {
    const files = saved(), { type } = open("/s/s-North", store);
    expect(await tile("Net sales")).toBe("Net sales$77.50$90.00 taken, $10.00 refunded, $2.50 in provider fees");
    expect(screen.getByText(/January 1, 2027 \(Africa\/Mogadishu\)/)).toBeTruthy();
    expect([await tile("Orders placed"), await tile("Average completed order"), (await tile("Staff clocked in"))?.replace(/\s/g, " "), await tile("Open cash drawers")])
        .toEqual(["Orders placed53 completed", "Average completed order$25.83", "Staff clocked in1Cy Till since Fri 8:00 AM", "Open cash drawers1T1: Cy Till"]);

    const hours = within(await screen.findByRole("region", { name: "Orders by hour" }));
    hours.getByRole("group").focus();
    await type.keyboard("{ArrowRight>9/}");
    expect(hours.getByRole("status").textContent).toBe("1 08:00");
    await type.click(hours.getByRole("button", { name: "Show as table" }));
    expect(hours.getAllByRole("row")).toHaveLength(25);
    expect(hours.getByRole("row", { name: "09:00 4" })).toBeTruthy();

    const products = within(screen.getByRole("region", { name: "Top products" }));
    expect(products.getByText("Deleted product")).toBeTruthy();
    await type.click(products.getByRole("button", { name: "Download CSV" }));
    expect(files[0]!.name).toBe("North_top-products_2027-01-01_Africa-Mogadishu.csv");
    expect(await files[0]!.blob.text()).toContain("Product,Sold,Sales (USD)\r\n'=Latte,6,27.00\r\nDeleted product,1,3.00");
});

it("keeps the rest when one part fails, and isn't for a supervisor", async () => {
    const { calls } = open("/s/s-North", { ...store, "/api/staff/time-entry/active/s-North": failed(500, "INTERNAL_ERROR") });
    await screen.findByRole("region", { name: "Top products" });
    expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
    expect(await tile("Open cash drawers")).toContain("1");
    calls.length = 0;
    document.body.innerHTML = "";
    open("/s/s-North", { ...store, ...at("SHIFT_SUPERVISOR") });
    await screen.findByText(/shift supervisor here/);
    expect(calls.filter(({ path }) => path.includes("dashboards"))).toEqual([]);
});

it("shows the business, and says that each store counts its own day", async () => {
    const files = saved(), TENANT = "/api/dashboards/tenant";
    const query = (days: string) => `dateFrom=${days}T21%3A00%3A00.000Z&dateTo=2027-01-02T00%3A00%3A00.000Z`;
    const parts = (from: string) => ({
        [`${TENANT}/revenue?${query(from)}`]: ok({ data: { data: [{ period: "2026-12-30", revenue: -500, gross: 0, refunds: 500, providerFees: 0, orderCount: 0, averageOrderValue: 0 }, { period: "2027-01-01", revenue: 7750, ...revenue, orderCount: 4, averageOrderValue: 1 }], totals: { revenue: 7250, orders: 4 } } }),
        [`${TENANT}/stores?${query(from)}`]: ok({ data: [{ storeUuid: "s-North", storeName: "North", revenue: 7750, orderCount: 4, staffOnShift: 1, activeOrders: 0 }, { storeUuid: "s-Dock", storeName: "Dock", revenue: -500, orderCount: 0, staffOnShift: 0, activeOrders: 0 }] }),
    });
    const { type, router } = open("/overview", {
        [ROTATE]: hasSession, [ME]: account([member("Bean", { role: "TENANT_ADMIN", stores: { North: "ADMIN", Dock: "ADMIN" } })]),
        "/api/store": ok({ data: [profile("North"), profile("Dock", "UTC")].map((one) => ({ ...one, taxRate: "0", serviceChargeRate: "0", isActive: true })) }),
        [`${TENANT}/overview`]: ok({ data: { revenue: 7750, revenueDetail: revenue, completedOrders: 3, averageOrderValue: 2583.33, generatedAt: "2027-01-01T12:00:00.000Z" } }),
        ...parts("2026-12-02"), ...parts("2026-12-25"),
    });
    expect(await tile("Average completed order")).toContain("$25.83");
    expect(screen.getByText(/2 time zones, and each counts its own day/)).toBeTruthy();
    await type.selectOptions(screen.getByLabelText("Period"), "7");
    expect(router.state.location.search).toBe("?days=7");
    const trend = within(await screen.findByRole("region", { name: "Net sales by day" }));
    expect(trend.getByText(/^\$72\.50 in all, from 4 payments/)).toBeTruthy();
    await type.click(trend.getByRole("button", { name: "Show as table" }));
    expect(trend.getAllByRole("row").slice(5, 9).map(({ textContent }) => textContent)).toEqual(["2026-12-30$0.00$5.00$0.00-$5.000", "2026-12-31$0.00$0.00$0.00$0.000", "2027-01-01$90.00$10.00$2.50$77.504"]);
    await type.click(within(screen.getByRole("region", { name: "Stores compared" })).getByRole("button", { name: "Download CSV" }));
    expect(files[0]!.name).toBe("Bean_stores_2026-12-26-to-2027-01-01_each-stores-time.csv");
    expect(await files[0]!.blob.text()).toContain("Dock,-5.00,0,0");
});

it("leaves the figures out for a regional manager, who may not ask for them", async () => {
    const { calls } = open("/overview", { [ROTATE]: hasSession, [ME]: account([member("Bean", { role: "REGIONAL_MANAGER", stores: { North: "MANAGER" } })]) });
    await screen.findAllByRole("link", { name: "North" });
    expect(calls.some(({ path }) => path.includes("dashboards"))).toBe(false);
});

it("exports the orders on the page, named after the filters", async () => {
    const files = saved();
    const { type } = open("/s/s-North/all-orders?status=COMPLETED&page=2", { ...at("MANAGER"), "/api/order?storeUuid=s-North&status=COMPLETED&page=2&limit=20": ok({ orders: [row("o1", "COMPLETED", { customerName: 'Sam "S", Jr' })], pagination: { page: 2, limit: 20, total: 21, totalPages: 2 } }) });
    await screen.findByText("N-o1");
    await type.click(press("Download these 1 as CSV"));
    await waitFor(() => expect(files).toHaveLength(1));
    expect(files[0]!.name).toBe("North_orders_COMPLETED_page-2_UTC.csv");
    expect(await files[0]!.blob.text()).toContain('N-o1,2027-01-01 09:30,Dine in,"Sam ""S"", Jr",Completed,None,12.42');
});

it("has round scales that reach zero and every value", () => {
    expect([ticksFor([5]), ticksFor([0, 0]), ticksFor([12_345], 100), ticksFor([-700, 1500], 100)]).toEqual([[0, 2, 4, 6], [0, 1], [0, 5000, 10_000, 15_000], [-1000, 0, 1000, 2000]]);
});

it("asks for whole days in every zone, across a clock change", () => {
    const range = lastDays(7, "2026-03-10T03:00:00Z", ["America/New_York", "Africa/Mogadishu"]);
    expect([range.from, range.to, range.start.toISOString(), range.end.toISOString()]).toEqual(["2026-03-03", "2026-03-10", "2026-03-03T05:00:00.000Z", "2026-03-10T21:00:00.000Z"]);
    expect(everyDay([{ period: "2026-03-02", n: 1 }, { period: "2026-03-04", n: 2 }], "2026-03-03", "2026-03-04")).toEqual([{ period: "2026-03-02", n: 1 }, { period: "2026-03-03" }, { period: "2026-03-04", n: 2 }]);
});

it("writes files that a spreadsheet reads and doesn't run", () => {
    expect(toCsv([text("A,b", (v: number) => (v < 0 ? "@x" : "a\nb")), money("Net", "USD", (v: number) => v)], [-5, 1000])).toBe('"A,b",Net (USD)\r\n\'@x,-0.05\r\n"a\nb",10.00');
    expect(fileName("Café / 1", undefined, "x:y")).toBe("Café-1_x-y.csv");
});
