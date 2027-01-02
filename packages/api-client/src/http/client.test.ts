import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";
import { type ApiClientConfig, createApiClient, defineEndpoint, type FetchLike } from "./client.ts";
import { ApiError, ApiSchemaError, NetworkError, ReadOnlyError, TenantRequiredError, toApiError } from "./errors.ts";
import { newIdempotencyKey } from "./idempotency.ts";
import { nativeAuth, posAuth } from "./nativeAuth.ts";
import type { ClientAuth } from "./refresh.ts";
import { type LocksLike, webAuth } from "./webAuth.ts";

const NOW = Date.parse("2026-07-01T12:00:00Z");
const ok = z.object({ data: z.string() });
const getThing = defineEndpoint({ method: "GET", path: "/api/things/:thingUuid", scope: "tenant", response: ok, query: z.object({ status: z.string().optional() }) });
const pay = defineEndpoint({ method: "POST", path: "/api/pay", scope: "tenant", response: ok, body: z.object({ amount: z.number() }), idempotent: true });
const login = defineEndpoint({ method: "POST", path: "/api/auth/login", scope: "public", response: ok, body: z.object({ pin: z.string() }) });
const me = defineEndpoint({ method: "GET", path: "/api/me", scope: "user", response: ok });
const thing = { params: { thingUuid: "t1" } };

// A token the client can read; nothing here checks signatures
const jwt = (id: number, secondsLeft = 900, userUuid = "ann") => {
    const encode = (value: unknown) => btoa(JSON.stringify(value)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
    return `${encode({ alg: "none" })}.${encode({ exp: NOW / 1000 + secondsLeft, userUuid, id })}.x`;
};
declare function btoa(text: string): string;

type Reply = { status: number; body?: unknown; headers?: Record<string, string> } | Error;
type Call = Parameters<FetchLike>[1] & { url: string };

const envelope = (status: number, code: string): Reply => ({ status, body: { success: false, error: { code, message: code }, requestId: "r1" } });

// A server that knows one valid access token and hands out the next on rotate
function fakeServer(rotateReply?: () => Reply | undefined) {
    const calls: Call[] = [];
    const server = {
        calls,
        valid: jwt(0),
        rotations: 0,
        delayMs: 5,
        reply: (): Reply => ({ status: 200, body: { data: "ok" } }),
        count: (path: string) => calls.filter((call) => call.url.includes(path)).length,
        fetch: (async (url, init) => {
            const call = { ...init, url };
            calls.push(call);
            await new Promise<void>((resolve, reject) => {
                setTimeout(resolve, server.delayMs);
                init.signal.addEventListener("abort", () => reject(new Error("aborted")));
            });
            const result = answer(call);
            if (result instanceof Error) throw result;
            const { status, body, headers = {} } = result;
            return {
                status,
                headers: { get: (name) => headers[name] ?? null },
                text: async () => (typeof body === "string" ? body : body === undefined ? "" : JSON.stringify(body)),
            };
        }) satisfies FetchLike,
    };
    function answer(call: Call): Reply {
        if (call.url.endsWith("/token/rotate")) {
            const special = rotateReply?.();
            if (special) return special;
            server.rotations++;
            server.valid = jwt(server.rotations);
            return { status: 200, body: { success: true, accessToken: server.valid, refreshToken: `R${server.rotations + 1}` } };
        }
        if (call.url.endsWith("/auth/logout")) return { status: 200, body: { success: true } };
        const token = call.headers.Authorization?.slice("Bearer ".length);
        if (token && token !== server.valid) return envelope(401, "ACCESS_TOKEN_EXPIRED");
        return server.reply();
    }
    return server;
}

function memoryStorage(initial?: string) {
    const items = new Map(initial ? [["cs.refreshToken", initial]] : []);
    return {
        items,
        getItemAsync: async (key: string) => items.get(key) ?? null,
        setItemAsync: async (key: string, value: string) => void items.set(key, value),
        deleteItemAsync: async (key: string) => void items.delete(key),
    };
}

function clientFor(server: { fetch: FetchLike }, auth: ClientAuth = nativeAuth(memoryStorage("R1")), config: Partial<ApiClientConfig> = {}) {
    const onSignedOut = vi.fn();
    const client = createApiClient({
        baseUrl: "https://api.test", clientType: "native", getDeviceId: () => "device-1", auth, getTenantUuid: () => "tenant-1", onSignedOut, fetch: server.fetch, ...config,
    });
    return { client, onSignedOut };
}

// Lets fake time run until the promise settles
async function settle<T>(promise: Promise<T>): Promise<T> {
    promise.catch(() => {});
    await vi.runAllTimersAsync();
    return promise;
}
const failure = (promise: Promise<unknown>) => settle(promise.then(() => { throw new Error("should have failed"); }, (error) => error));

beforeEach(() => void vi.useFakeTimers({ now: NOW }));
afterEach(() => void vi.useRealTimers());

describe("requests", () => {
    it("sends the contract's headers, parameters and body", async () => {
        const server = fakeServer();
        const { client } = clientFor(server);
        await client.signIn({ accessToken: server.valid, refreshToken: "R1" });
        await settle(client.request(getThing, { params: { thingUuid: "a/b" }, query: { status: "PAID,READY" } }));
        await settle(client.request(pay, { body: { amount: 5 }, idempotencyKey: "key-1" }));
        expect(server.calls[0]).toMatchObject({
            url: "https://api.test/api/things/a%2Fb?status=PAID%2CREADY", method: "GET", credentials: "omit",
            headers: { Authorization: `Bearer ${server.valid}`, "x-tenant-uuid": "tenant-1", "x-client-type": "native", "x-device-id": "device-1", "x-fingerprint": "device-1" },
        });
        expect(server.calls[1]).toMatchObject({ body: '{"amount":5}', headers: { "Idempotency-Key": "key-1", "Content-Type": "application/json" } });
    });

    it("tenant scope without a tenant fails before any call", async () => {
        const server = fakeServer();
        const { client } = clientFor(server, undefined, { getTenantUuid: () => null });
        expect(await failure(client.request(getThing, thing))).toBeInstanceOf(TenantRequiredError);
        expect(server.calls).toHaveLength(0);
    });

    it("only reads while read-only, whatever the scope, and can still sign out", async () => {
        const server = fakeServer();
        let readOnly = true;
        const { client, onSignedOut } = clientFor(server, undefined, { isReadOnly: () => readOnly });
        await client.signIn({ accessToken: server.valid, refreshToken: "R1" });
        for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
            for (const scope of ["public", "user", "tenant"] as const) {
                expect(await failure(client.request(defineEndpoint({ method, path: "/api/things", scope, response: ok })))).toBeInstanceOf(ReadOnlyError);
            }
        }
        expect(server.calls).toHaveLength(0);
        await settle(client.request(getThing, thing));
        readOnly = false;
        await settle(client.request(pay, { body: { amount: 5 }, idempotencyKey: "k" }));
        expect(server.calls.map(({ method }) => method)).toEqual(["GET", "POST"]);
        readOnly = true;
        await settle(client.signOut());
        expect(server.count("/api/auth/logout")).toBe(1);
        expect(onSignedOut).toHaveBeenCalledOnce();
    });

    it("the types ask for a key, parameters and a body where they are needed", () => {
        const { client } = clientFor(fakeServer());
        const never = () => {
            // @ts-expect-error no idempotencyKey
            void client.request(pay, { body: { amount: 5 } });
            // @ts-expect-error a key where the server takes none
            void client.request(me, { idempotencyKey: "k" });
            // @ts-expect-error no params
            void client.request(getThing);
            // @ts-expect-error wrong body
            void client.request(pay, { body: { amount: "5" }, idempotencyKey: "k" });
            return client.request(me);
        };
        expectTypeOf(never).returns.resolves.toEqualTypeOf<{ data: string }>();
    });

    it("an answer that doesn't fit is reported and thrown, without its values", async () => {
        const server = fakeServer();
        server.reply = () => ({ status: 200, body: { data: 12345 } });
        const onSchemaError = vi.fn();
        const error = await failure(clientFor(server, undefined, { onSchemaError }).client.request(getThing, thing));
        expect(error).toBeInstanceOf(ApiSchemaError);
        expect(error).toMatchObject({ endpoint: "GET /api/things/:thingUuid", issues: [{ path: "data" }] });
        expect(error.message).not.toContain("12345");
        expect(onSchemaError).toHaveBeenCalledExactlyOnceWith(error);
    });

    it("gives back a 304 only when asked for the full response", async () => {
        const server = fakeServer();
        server.reply = () => ({ status: 304, headers: { etag: '"v1"' } });
        const { client } = clientFor(server);
        expect(await settle(client.requestFull(getThing, { ...thing, headers: { "If-None-Match": '"v1"' } }))).toEqual({ status: 304, etag: '"v1"', data: null });
    });

    it("measures the server's clock", async () => {
        const server = fakeServer();
        server.delayMs = 0;
        server.reply = () => ({ status: 200, body: { data: "ok" }, headers: { date: new Date(NOW + 120_000).toUTCString() } });
        const onClockOffset = vi.fn();
        const { client } = clientFor(server, undefined, { onClockOffset });
        await settle(client.request(getThing, thing));
        expect(onClockOffset).toHaveBeenLastCalledWith(client.getClockOffset());
        expect(Math.abs(client.getClockOffset() - 120_000)).toBeLessThan(1000);
    });
});

describe("failures", () => {
    const failing = (reply: Reply) => {
        const server = fakeServer();
        server.reply = () => reply;
        return { server, client: clientFor(server).client };
    };

    it.each([
        ["no connection", new TypeError("fetch failed")],
        ["503", envelope(503, "NOT_READY")],
    ])("a GET is tried three times on %s, a mutation once", async (_name, reply) => {
        const { server, client } = failing(reply);
        await failure(client.request(getThing, thing));
        expect(server.count("/things")).toBe(3);
        await failure(client.request(pay, { body: { amount: 5 }, idempotencyKey: "k" }));
        expect(server.count("/pay")).toBe(1);
    });

    it("no answer to a mutation: nobody knows", async () => {
        const { client } = failing(new TypeError("fetch failed"));
        const error = await failure(client.request(pay, { body: { amount: 5 }, idempotencyKey: "k" }));
        expect(error).toBeInstanceOf(NetworkError);
        expect(error.outcome).toBe("unknown");
    });

    it("gives up after 20 seconds", async () => {
        const server = fakeServer();
        const { client } = clientFor(server);
        await client.signIn({ accessToken: server.valid, refreshToken: "R1" });
        server.delayMs = 60_000;
        expect(await failure(client.request(pay, { body: { amount: 5 }, idempotencyKey: "k" }))).toMatchObject({ outcome: "unknown", message: "No answer within 20000 ms" });
    });

    it("an abort by the caller is not a network error, and isn't retried", async () => {
        const server = fakeServer();
        const { client } = clientFor(server);
        await client.signIn({ accessToken: server.valid, refreshToken: "R1" });
        const controller = new AbortController();
        const request = client.request(getThing, { ...thing, signal: controller.signal });
        setTimeout(() => controller.abort(), 1);
        expect((await failure(request)).name).toBe("AbortError");
        expect(server.count("/things")).toBe(1);
    });

    it("a page instead of JSON is UPSTREAM_ERROR, whatever its status", async () => {
        for (const status of [200, 401, 502]) {
            const { client } = failing({ status, body: "<html>Bad gateway</html>" });
            expect(await failure(client.request(pay, { body: { amount: 5 }, idempotencyKey: "k" }))).toMatchObject({ status, code: "UPSTREAM_ERROR" });
        }
    });

    it.each<[string, number, unknown, object]>([
        ["envelope", 409, { success: false, error: { code: "ORDER_CHANGED", message: "It changed", details: { a: 1 } }, requestId: "r9" }, { code: "ORDER_CHANGED", message: "It changed", details: { a: 1 }, requestId: "r9" }],
        ["code", 404, { error: "STORE_NOT_FOUND" }, { code: "STORE_NOT_FOUND", message: "STORE_NOT_FOUND" }],
        ["code and message", 404, { success: false, error: "STORE_NOT_FOUND", message: "Store not found" }, { code: "STORE_NOT_FOUND", message: "Store not found" }],
        ["code with a detail", 409, { error: "ORDER_NOT_PAYABLE: CANCELLED" }, { code: "ORDER_NOT_PAYABLE", message: "CANCELLED" }],
        ["sentence", 400, { error: "Name is required" }, { code: "BAD_REQUEST", message: "Name is required" }],
        ["message only", 401, { message: "Unauthorized" }, { code: "UNAUTHENTICATED", message: "Unauthorized" }],
        ["errors", 400, { error: "VALIDATION_ERROR", errors: [{ field: "name" }] }, { code: "VALIDATION_ERROR", details: [{ field: "name" }] }],
        ["details", 409, { error: "STORE_HAS_OPEN_WORK", details: { openDrawers: 1 } }, { details: { openDrawers: 1 } }],
        ["retryAfter", 429, { error: "RATE_LIMITED", retryAfter: 30 }, { code: "RATE_LIMITED", retryAfter: 30 }],
        ["nothing useful", 500, {}, { code: "INTERNAL_ERROR" }],
    ])("reads the error shape: %s", (_name, status, body, expected) => {
        expect(toApiError(status, body, () => null)).toMatchObject({ status, ...expected });
    });

    it("takes Retry-After and the request id from the headers", () => {
        const headers: Record<string, string> = { "retry-after": "300", "x-request-id": "r7" };
        expect(toApiError(503, { error: "MAINTENANCE_MODE" }, (name) => headers[name] ?? null)).toMatchObject({ retryAfter: 300, requestId: "r7" });
        headers["retry-after"] = new Date(NOW + 60_000).toUTCString();
        expect(toApiError(503, {}, (name) => headers[name] ?? null).retryAfter).toBe(60);
    });
});

describe("refresh", () => {
    async function signedIn(rotateReply?: () => Reply | undefined, token = jwt(-1)) {
        const server = fakeServer(rotateReply);
        const storage = memoryStorage();
        const { client, onSignedOut } = clientFor(server, nativeAuth(storage));
        await client.signIn({ accessToken: token, refreshToken: "R1" });
        return { server, storage, client, onSignedOut };
    }
    const twenty = (client: ReturnType<typeof clientFor>["client"]) => Array.from({ length: 20 }, () => client.request(getThing, thing));

    it("20 calls with an expired token: one rotate, and each is sent again once", async () => {
        const { server, storage, client, onSignedOut } = await signedIn();
        expect(await settle(Promise.all(twenty(client)))).toHaveLength(20);
        expect(server.count("/token/rotate")).toBe(1);
        expect(server.count("/things")).toBe(40);
        expect(server.calls.find((call) => call.url.endsWith("/rotate"))?.body).toBe('{"refreshToken":"R1"}');
        expect(storage.items.get("cs.refreshToken")).toBe("R2");
        expect(onSignedOut).not.toHaveBeenCalled();
    });

    it("refused: signed out once, and later calls don't reach the server", async () => {
        const { server, storage, client, onSignedOut } = await signedIn(() => envelope(401, "TOKEN_REUSE_DETECTED"));
        const results = await settle(Promise.allSettled(twenty(client)));
        expect(results.every((r) => r.status === "rejected" && r.reason instanceof ApiError)).toBe(true);
        expect(server.count("/token/rotate")).toBe(1);
        expect(onSignedOut).toHaveBeenCalledTimes(1);
        expect(storage.items.size).toBe(0);
        const before = server.calls.length;
        expect(await failure(client.request(getThing, thing))).toMatchObject({ status: 401, code: "AUTH_REQUIRED" });
        expect(server.calls).toHaveLength(before);
    });

    it.each<[string, Reply, object]>([
        ["503", envelope(503, "NOT_READY"), { status: 503 }],
        ["429", envelope(429, "RATE_LIMITED"), { status: 429 }],
        ["a proxy's 403 page", { status: 403, body: "<html>" }, { code: "UPSTREAM_ERROR" }],
        ["no connection", new TypeError("fetch failed"), { name: "NetworkError", outcome: "not_sent" }],
    ])("%s: still signed in, and it works again later", async (_name, reply, expected) => {
        let broken = true;
        const { server, storage, client, onSignedOut } = await signedIn(() => (broken ? reply : undefined));
        const results = await settle(Promise.allSettled(twenty(client)));
        for (const result of results) expect(result).toMatchObject({ status: "rejected", reason: expected });
        expect(server.count("/token/rotate")).toBe(1);
        expect(onSignedOut).not.toHaveBeenCalled();
        expect(storage.items.get("cs.refreshToken")).toBe("R1");
        broken = false;
        expect(await settle(client.request(getThing, thing))).toEqual({ data: "ok" });
    });

    it("refreshes a token with under a minute left before using it", async () => {
        const { server, client } = await signedIn(undefined, jwt(-1, 59));
        await settle(client.request(getThing, thing));
        expect(server.calls.map((call) => call.url.split("/").pop())).toEqual(["rotate", "t1"]);
    });

    it("...but uses it if that refresh fails", async () => {
        const { server, client } = await signedIn(() => envelope(503, "NOT_READY"), jwt(-1, 59));
        server.valid = jwt(-1, 59);
        expect(await settle(client.request(getThing, thing))).toEqual({ data: "ok" });
    });

    it("any other 401 signs out without a refresh, once", async () => {
        const { server, client, onSignedOut } = await signedIn(undefined, jwt(0));
        server.reply = () => envelope(401, "TOKEN_REVOKED");
        await settle(Promise.allSettled(twenty(client)));
        expect(server.count("/token/rotate")).toBe(0);
        expect(onSignedOut).toHaveBeenCalledTimes(1);
    });

    it("a wrong password is not the end of the session", async () => {
        const { server, client, onSignedOut } = await signedIn(undefined, jwt(0));
        server.reply = () => envelope(401, "INVALID_CURRENT_PASSWORD");
        expect(await failure(client.request(me))).toMatchObject({ code: "INVALID_CURRENT_PASSWORD" });
        server.reply = () => envelope(401, "INVALID_CREDENTIALS");
        expect(await failure(client.request(login, { body: { pin: "1" } }))).toMatchObject({ code: "INVALID_CREDENTIALS" });
        expect(onSignedOut).not.toHaveBeenCalled();
    });

    it("signing out during a refresh stays signed out, and revokes the newest token", async () => {
        const { server, storage, client, onSignedOut } = await signedIn();
        const request = client.request(getThing, thing);
        request.catch(() => {});
        await vi.advanceTimersByTimeAsync(7); // the rotate is on its way
        expect(server.count("/token/rotate")).toBe(1);
        expect(await settle(client.signOut())).toBe(true);
        expect(await failure(request)).toMatchObject({ code: "AUTH_REQUIRED" });
        expect(client.getAccessToken()).toBeNull();
        expect(storage.items.size).toBe(0);
        expect(server.calls.at(-1)).toMatchObject({ url: "https://api.test/api/auth/logout", body: '{"refreshToken":"R2"}' });
        expect(onSignedOut).toHaveBeenCalledTimes(1);
    });

    it("a till has nothing to refresh with: its session ends", async () => {
        const server = fakeServer();
        const onPosSessionEnded = vi.fn();
        const { client, onSignedOut } = clientFor(server, posAuth({ onPosSessionEnded }));
        server.valid = jwt(0, 30);
        await client.signIn({ accessToken: server.valid });
        await settle(client.request(getThing, thing));
        server.reply = () => envelope(401, "POS_SESSION_ENDED");
        await settle(Promise.allSettled(twenty(client)));
        expect(server.count("/token/rotate")).toBe(0);
        expect(onPosSessionEnded).toHaveBeenCalledTimes(1);
        expect(onSignedOut).not.toHaveBeenCalled();
    });
});

describe("tabs", () => {
    // Web Locks and a BroadcastChannel whose messages arrive late
    function browser() {
        let tail: Promise<unknown> = Promise.resolve();
        let held = 0;
        const locks: LocksLike = {
            request: (_name, { ifAvailable }, callback) => {
                if (ifAvailable && held > 0) return callback(null);
                held++;
                const run = tail.then(() => callback({})).finally(() => held--);
                tail = run.catch(() => {});
                return run;
            },
        };
        const listeners: Array<(event: { data: unknown }) => void> = [];
        const channel = () => {
            let own: (event: { data: unknown }) => void = () => {};
            return {
                addEventListener: (_type: "message", listener: typeof own) => void listeners.push((own = listener)),
                postMessage: (data: unknown) => {
                    for (const listener of listeners) if (listener !== own) setTimeout(() => listener({ data }), 30);
                },
            };
        };
        return { locks, channel };
    }

    function twoTabs(server: ReturnType<typeof fakeServer>, useLocks = true) {
        const { locks, channel } = browser();
        const log = vi.fn();
        const tab = () => {
            const onTenantChanged = vi.fn();
            const auth = webAuth({ locks: useLocks ? locks : undefined, channel: channel(), onTenantChanged, log });
            return { auth, onTenantChanged, ...clientFor(server, auth, { clientType: "web", baseUrl: "" }) };
        };
        return { a: tab(), b: tab(), log };
    }

    it("both find the token expired: one rotate", async () => {
        const server = fakeServer();
        const { a, b } = twoTabs(server);
        await settle(a.client.signIn({ accessToken: jwt(-1) }));
        await settle(Promise.all([a.client.request(getThing, thing), b.client.request(getThing, thing), b.client.request(getThing, thing)]));
        expect(server.count("/token/rotate")).toBe(1);
        expect(b.client.getAccessToken()).toBe(a.client.getAccessToken());
        expect(server.calls.find((call) => call.url.endsWith("/rotate"))).toMatchObject({ body: "{}", credentials: "same-origin" });
    });

    it("after a page load the cookie brings the session back", async () => {
        const server = fakeServer();
        const { a } = twoTabs(server);
        expect(await settle(a.client.request(getThing, thing))).toEqual({ data: "ok" });
        expect(server.calls.map((call) => call.url)).toEqual(["/api/auth/token/rotate", "/api/things/t1"]);
    });

    it("signing out in one signs out the other", async () => {
        const { a, b } = twoTabs(fakeServer());
        await settle(a.client.signIn({ accessToken: jwt(0) }));
        await settle(a.client.signOut());
        expect([a.onSignedOut.mock.calls.length, b.onSignedOut.mock.calls.length]).toEqual([1, 1]);
        expect(b.client.getAccessToken()).toBeNull();
    });

    it("someone else signing in ends the other tab's session instead of mixing them", async () => {
        const { a, b } = twoTabs(fakeServer());
        await settle(a.client.signIn({ accessToken: jwt(0) }));
        await settle(b.client.signIn({ accessToken: jwt(1, 900, "ben") }));
        expect(a.client.getAccessToken()).toBeNull();
        expect(a.onSignedOut).toHaveBeenCalledTimes(1);
    });

    it("the chosen tenant is passed on", async () => {
        const { a, b } = twoTabs(fakeServer());
        a.auth.announceTenant("tenant-2");
        await vi.runAllTimersAsync();
        expect(b.onTenantChanged).toHaveBeenCalledExactlyOnceWith("tenant-2");
    });

    it("without Web Locks it says so and still refreshes once per tab", async () => {
        const server = fakeServer();
        const { a, log } = twoTabs(server, false);
        await settle(Promise.all([a.client.request(getThing, thing), a.client.request(getThing, thing)]));
        expect(server.count("/token/rotate")).toBe(1);
        expect(log).toHaveBeenCalled();
    });
});

describe("newIdempotencyKey", () => {
    const uuid4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

    it("is a new UUID each time, with or without randomUUID", () => {
        expect(newIdempotencyKey()).toMatch(uuid4);
        expect(newIdempotencyKey()).not.toBe(newIdempotencyKey());
        expect(newIdempotencyKey({ getRandomValues: (bytes) => bytes.fill(255) })).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff");
    });

    it("never falls back to something guessable", () => {
        expect(() => newIdempotencyKey({})).toThrow("random source");
    });
});
