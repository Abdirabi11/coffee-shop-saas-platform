// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { createApiClient, type FetchLike, posAuth } from "../index.ts";
import { ApiProvider, createTenantSelection, tenantKeys, useApi, useCreateStore, useStores } from "./index.ts";

const store = (tenant: string) => ({
    uuid: `store-of-${tenant}`, name: tenant, slug: "s", description: null, city: "Mogadishu", address: null, latitude: null, longitude: null,
    timezone: "UTC", phone: null, email: null, currency: "USD", status: "ACTIVE", taxRate: "5", serviceChargeRate: "0", isActive: true,
});

async function setup(initial: string | null) {
    const tenant = createTenantSelection(initial);
    const calls: string[] = [];
    const fetch: FetchLike = async (path, { method, headers }) => {
        const asked = headers["x-tenant-uuid"] ?? "none";
        calls.push(`${method} ${path} ${asked}`);
        return { status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ data: method === "GET" ? [store(asked)] : store(asked) }) };
    };
    const client = createApiClient({
        baseUrl: "", clientType: "web", getDeviceId: () => "d1", auth: posAuth({ onPosSessionEnded: () => {} }), getTenantUuid: tenant.get, onSignedOut: () => {}, fetch,
    });
    await client.signIn({ accessToken: "a" });
    const queries = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) =>
        createElement(QueryClientProvider, { client: queries }, createElement(ApiProvider, { client, tenant }, children));
    return { tenant, calls, queries, wrapper };
}

describe("tenant hooks", () => {
    it("wait for a business, then never show one's data for another", async () => {
        const { tenant, calls, queries, wrapper } = await setup(null);
        const seen: Array<[string | null, string | undefined]> = [];
        const { result } = renderHook(() => {
            const stores = useStores();
            seen.push([tenant.get(), stores.data?.[0]?.name]);
            return stores;
        }, { wrapper });
        expect(calls).toEqual([]);

        act(() => tenant.set("t1"));
        await waitFor(() => expect(result.current.data?.[0]?.name).toBe("t1"));
        act(() => tenant.set("t2"));
        await waitFor(() => expect(result.current.data?.[0]?.name).toBe("t2"));

        expect(calls).toEqual(["GET /api/store t1", "GET /api/store t2"]);
        expect(seen.every(([selected, shown]) => shown === undefined || shown === selected)).toBe(true);
        expect(queries.getQueryCache().getAll().every((query) => query.queryKey[0] === "t")).toBe(true);
    });

    it("a refetch that starts after the switch isn't stored under the old business", async () => {
        const { tenant, calls, queries, wrapper } = await setup("t1");
        const { result, unmount } = renderHook(() => useStores(), { wrapper });
        await waitFor(() => expect(result.current.isSuccess).toBe(true));
        unmount(); // so nothing renders the new selection
        tenant.set("t2");
        await queries.refetchQueries({ queryKey: tenantKeys("t1").storeList, type: "all" });
        expect(calls).toEqual(["GET /api/store t1"]);
        expect(queries.getQueryData(tenantKeys("t1").storeList)).toMatchObject([{ name: "t1" }]);
    });

    it("a change refetches what it made stale", async () => {
        const { calls, wrapper } = await setup("t1");
        const { result } = renderHook(() => ({ stores: useStores(), create: useCreateStore() }), { wrapper });
        await waitFor(() => expect(result.current.stores.isSuccess).toBe(true));
        await act(async () => void (await result.current.create.mutateAsync({ name: "Two", city: "Hargeisa" })));
        await waitFor(() => expect(calls).toEqual(["GET /api/store t1", "POST /api/store t1", "GET /api/store t1"]));
    });

    it("useApi says what is missing", () => {
        expect(() => renderHook(() => useApi())).toThrow("ApiProvider");
    });
});
