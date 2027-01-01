// The real client and routes on a server made of canned answers
import { act, cleanup, configure, render, screen } from "@testing-library/react";
import type { ServerEventName, ServerEventPayload } from "@coffee-shop/shared-types";
import type { Realtime, RealtimeStatus } from "@coffee-shop/api-client/realtime";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, vi } from "vitest";
import { createAdminApi } from "@/app/admin-api";
import { routes } from "@/app/routes";
import { AdminProvider } from "@/app/session";

// A file's first page is slow to come up while the other files start as well
configure({ asyncUtilTimeout: 3000 });

export type Answer = { status?: number; body: unknown };
export const failed = (status: number, code: string, extra: object = {}): Answer => ({ status, body: { success: false, error: { code, message: code, ...extra }, requestId: "req_1" } });
export const user = { uuid: "u1", phoneNumber: "+252612345678", email: "ann@test.co", name: "Ann", role: "CUSTOMER" };
export const signedIn: Answer = { body: { success: true, accessToken: "a1", user } };
// One membership of /auth/me, named by its business
export const member = (name: string, { role = "STAFF", status = "ACTIVE", isOwner = false, stores = {} }: { role?: string; status?: string; isOwner?: boolean; stores?: Record<string, string> } = {}) => ({
    uuid: `m-${name}`, role, isOwner, tenant: { uuid: `t-${name}`, name, slug: name, status },
    stores: Object.entries(stores).map(([store, storeRole]) => ({ uuid: `s-${store}`, name: store, role: storeRole, timezone: "UTC" })),
});
export const account = (tenantUsers: object[] = [], globalRole = "CUSTOMER"): Answer => ({ body: { success: true, data: {
    uuid: "u1", phoneNumber: user.phoneNumber, email: user.email, name: "Ann", firstName: "Ann", lastName: "A", globalRole, emailVerified: true, has2FA: false, tenantUsers,
} } });

export const ROTATE = "/api/auth/token/rotate";
export const ME = "/api/auth/me";
export const PASSWORD = "/api/auth/login/password";
export const hasSession: Answer = { body: { success: true, accessToken: "a1" } };
const noSession = failed(400, "REFRESH_TOKEN_REQUIRED");

// A list of answers is used up from the front; its last answer stays. A body
// can be a promise, for an answer that takes its time.
export function open(path: string, answers: Record<string, Answer | Answer[] | "down">) {
    const calls: Array<{ path: string; body: unknown; tenant: string | undefined; key: string | undefined }> = [];
    const all: typeof answers = { [ROTATE]: noSession, [ME]: account(), ...answers };
    const handlers = new Set<[event: string, handler: unknown]>();
    // What the socket was told, and the means to be the server
    const live = { rooms: [] as string[], log: [] as string[], resync: () => {}, set: (() => {}) as (next: RealtimeStatus) => void,
        emit: <E extends ServerEventName>(event: E, payload: ServerEventPayload<E>) => act(() => { for (const [name, handler] of handlers) if (name === event) (handler as (payload: ServerEventPayload<E>) => void)(payload); }) };
    let status: RealtimeStatus = "live";
    const changed = new Set<() => void>();
    const realtime: Realtime = {
        join: (room, onResync) => {
            live.rooms.push(room);
            live.log.push(`join ${room}`);
            live.resync = onResync;
            return () => {
                live.rooms = live.rooms.filter((other) => other !== room);
                live.log.push(`leave ${room}`);
            };
        },
        on: (event, handler) => {
            const entry: [string, unknown] = [event, handler];
            handlers.add(entry);
            return () => void handlers.delete(entry);
        },
        close: () => void live.log.push("close"),
        status: { get: () => status, subscribe: (listener) => { changed.add(listener); return () => void changed.delete(listener); } },
    };
    live.set = (next) => act(() => { status = next; changed.forEach((listener) => listener()); });
    const api = createAdminApi({ realtime, fetch: async (url, { body, headers }) => {
        calls.push({ path: url, body: body && JSON.parse(body), tenant: headers["x-tenant-uuid"], key: headers["Idempotency-Key"] });
        const answer = all[url];
        if (!answer || answer === "down") throw new TypeError("no connection");
        const { status = 200, body: json } = Array.isArray(answer) ? (answer.length > 1 ? answer.shift()! : answer[0]!) : answer;
        return { status, headers: { get: () => null }, text: async () => JSON.stringify(await json) };
    } });
    void api.start();
    const router = createMemoryRouter([...routes, { path: "/orders", element: <h1>Orders</h1> }], { initialEntries: [path] });
    render(<AdminProvider api={api}><RouterProvider router={router} /></AdminProvider>);
    const sent = (to: string) => calls.filter((call) => call.path === to).map((call) => call.body);
    return { live, api, router, calls, sent, type: userEvent.setup() };
}
export const heading = (name: string) => screen.findByRole("heading", { name });
export const press = (name: string) => screen.getByRole("button", { name });

// A real one would connect one test's tab to the next one's
class Channel {
    postMessage(message: unknown) { posted.push(message); }
    addEventListener(_: string, listener: (event: { data: unknown }) => void) { hear = (data) => listener({ data }); }
}
export const posted: unknown[] = [];
let hear: (data: unknown) => void = () => {};
export const fromOtherTab = (message: unknown) => act(() => hear(message));

beforeEach(() => {
    posted.length = 0;
    localStorage.clear();
    vi.stubGlobal("BroadcastChannel", Channel);
    vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});
