// Asks a running server for everything the platform console reads, and holds
// the answers against the schemas. It changes nothing there. Needs
//   CONTRACT_BASE_URL                     such as http://localhost:5004
//   CONTRACT_EMAIL and CONTRACT_PASSWORD  of a super admin on that server
//   CONTRACT_CODE                         from their authenticator app, if they use one
import { beforeAll, describe, expect, it } from "vitest";
import { createSessionApi } from "../endpoints/session.ts";
import { platform } from "../endpoints/platform.ts";
import { createApiClient } from "../http/client.ts";
import { nativeAuth } from "../http/nativeAuth.ts";

declare const process: { env: Record<string, string | undefined> };
const setting = (name: string) => {
    const value = process.env[name];
    if (!value) throw new Error(`Set ${name}: see the top of platform.contract.ts`);
    return value;
};

const kept = new Map<string, string>();
const client = createApiClient({
    baseUrl: setting("CONTRACT_BASE_URL").replace(/\/$/, ""), clientType: "native", getDeviceId: () => "contract-test", getTenantUuid: () => null, onSignedOut: () => {},
    auth: nativeAuth({ getItemAsync: async (key) => kept.get(key) ?? null, setItemAsync: async (key, value) => void kept.set(key, value), deleteItemAsync: async (key) => void kept.delete(key) }),
});

beforeAll(async () => {
    const session = createSessionApi(client);
    const result = await session.loginWithPassword({ email: setting("CONTRACT_EMAIL"), password: setting("CONTRACT_PASSWORD") });
    if (result.requires2FA) await session.verifySecondFactor({ tempToken: result.tempToken, code: setting("CONTRACT_CODE") });
});

const period = { dateFrom: new Date(Date.now() - 30 * 86_400_000).toISOString(), dateTo: new Date().toISOString() };
const page = { limit: 100, offset: 0 };
type Reads = { [K in keyof typeof platform]: (typeof platform)[K]["method"] extends "GET" ? K : never }[keyof typeof platform];
// Typed by what there is, so that a new one can't be left out
const reads: Record<Exclude<Reads, "tenant">, () => Promise<unknown>> = {
    overview: () => client.request(platform.overview, { query: period }),
    health: () => client.request(platform.health),
    revenue: () => client.request(platform.revenue, { query: period }),
    growth: () => client.request(platform.growth, { query: period }),
    risk: () => client.request(platform.risk),
    tenantHealth: () => client.request(platform.tenantHealth),
    alerts: () => client.request(platform.alerts, { query: { limit: 20 } }),
    webhookStatistics: () => client.request(platform.webhookStatistics),
    tenants: () => client.request(platform.tenants, { query: page }),
    users: () => client.request(platform.users, { query: page }),
    plans: () => client.request(platform.plans),
    failedWebhooks: () => client.request(platform.failedWebhooks, { query: { page: 1, limit: 100 } }),
    maintenance: () => client.request(platform.maintenance),
};

describe("what the platform console reads", () => {
    it.each(Object.entries(reads))("%s", async (_name, read) => { await read(); });

    it("tenant, for some with and some without a subscription", async () => {
        const { tenants } = await client.request(platform.tenants, { query: page });
        const some = [true, false].flatMap((subscribed) => tenants.filter(({ subscription }) => !!subscription === subscribed).slice(0, 3));
        expect(some.length, "no tenant to ask for").toBeGreaterThan(0);
        for (const { uuid, name } of some) expect((await client.request(platform.tenant, { params: { tenantUuid: uuid } })).name).toBe(name);
    });
});

describe("what it is refused", () => {
    const none = "00000000-0000-4000-8000-000000000000";
    it.each([
        ["an unknown tenant", 404, "TENANT_NOT_FOUND", () => client.request(platform.suspendTenant, { params: { tenantUuid: none }, body: { reason: "Contract test" } })],
        ["an unknown person", 404, "USER_NOT_FOUND", () => client.request(platform.banUser, { params: { userUuid: none }, body: { reason: "Contract test" } })],
        ["an unknown plan", 404, "PLAN_NOT_FOUND", () => client.request(platform.setPlanVisibility, { params: { planUuid: none }, body: { isPublic: true } })],
        ["an unknown limit", 404, "PLAN_QUOTA_NOT_FOUND", () => client.request(platform.setPlanQuota, { params: { planUuid: none, quotaKey: "maxStores" }, body: { limit: 1 } })],
    ] as const)("%s", async (_name, status, code, ask) => {
        await expect(ask()).rejects.toMatchObject({ status, code });
    });
});
