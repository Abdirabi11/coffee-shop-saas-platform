// @vitest-environment node
// Against a real Socket.IO server that answers like DashboardSocket.ts
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { rooms, SOCKET_PATH } from "@coffee-shop/shared-types";
import { Server } from "socket.io";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, NetworkError } from "../http/errors.ts";
import { createRealtime } from "./realtime.ts";

type Result = { ok: boolean; code?: string };
const open: Array<() => unknown> = [];
afterEach(async () => {
    for (const stop of open.splice(0).reverse()) await stop();
});

async function setup({ token = "good" as string | null, refresh = async (): Promise<string> => "good", answer = (() => ({ ok: true })) as (room: string) => Result | Promise<Result> } = {}) {
    const http = createServer();
    const server = new Server(http, { path: SOCKET_PATH });
    const handshakes: unknown[] = [];
    const asked: string[] = [];
    server.use((socket, next) => {
        handshakes.push(socket.handshake.auth.token);
        next(String(socket.handshake.auth.token).startsWith("good") ? undefined : new Error("Invalid token"));
    });
    server.on("connection", (socket) => {
        socket.on("subscribe", async (room: string, ack: (result: Result) => void) => {
            asked.push(`+${room}`);
            const result = await answer(room);
            if (result.ok) await socket.join(room);
            ack(result);
        });
        socket.on("unsubscribe", (room: string) => {
            asked.push(`-${room}`);
            void socket.leave(room);
        });
    });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    const held = { token };
    const refreshes = vi.fn(async () => (held.token = await refresh()));
    const log = vi.fn();
    const realtime = createRealtime({ origin: `http://127.0.0.1:${(http.address() as AddressInfo).port}`, getAccessToken: () => held.token, refresh: refreshes, log, retryMs: 30 });
    const seen: string[] = [];
    realtime.status.subscribe(() => seen.push(realtime.status.get()));
    open.push(() => server.close(), realtime.close);
    const reaches = (status: string) => vi.waitFor(() => expect(realtime.status.get()).toBe(status), { timeout: 4_000 });
    return { server, realtime, handshakes, asked, held, refreshes, log, seen, reaches };
}
const A = rooms.store("a");
const B = rooms.store("b");
const at = "2026-01-01T00:00:00.000Z";
const changed = (orderUuid: string) => ({ orderUuid, from: "PAID", to: "PREPARING", timestamp: at });
const jwt = (claims: object) => `good.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.x`;

describe("the realtime client", () => {
    it("is offline until a room is joined, then live once inside it, and resyncs", async () => {
        const { realtime, seen, reaches, handshakes } = await setup();
        expect(handshakes).toEqual([]);
        const resync = vi.fn(() => expect(realtime.status.get()).toBe("live"));
        realtime.join(A, resync);
        await reaches("live");
        expect(seen).toEqual(["connecting", "live"]);
        expect(resync).toHaveBeenCalledTimes(1);
    });

    it("hands on events that fit; for one that doesn't it resyncs", async () => {
        const { server, realtime, reaches, log } = await setup();
        const resync = vi.fn();
        const got = vi.fn();
        realtime.join(A, resync);
        const off = realtime.on("order:status-changed", got);
        await reaches("live");
        server.to(A).emit("order:status-changed", { ...changed("o1"), extra: 1 });
        await vi.waitFor(() => expect(got).toHaveBeenCalledWith(changed("o1")));
        server.to(A).emit("order:status-changed", { ...changed("o2"), to: "TELEPORTED" });
        await vi.waitFor(() => expect(resync).toHaveBeenCalledTimes(2));
        expect(log.mock.calls[0]![0]).toContain("order:status-changed");
        off();
        server.to(A).emit("order:status-changed", changed("o3"));
        server.to(A).emit("order:completed", { storeUuid: 5, timestamp: at }); // arrives after it
        await vi.waitFor(() => expect(resync).toHaveBeenCalledTimes(3));
        expect(got).toHaveBeenCalledTimes(1);
    });

    it("joins again after a lost connection, with the token of that moment", async () => {
        const { server, realtime, asked, held, handshakes, seen, reaches } = await setup();
        const resync = vi.fn();
        realtime.join(A, resync);
        await reaches("live");
        held.token = "good-2";
        for (const socket of server.sockets.sockets.values()) socket.conn.close();
        await vi.waitFor(() => expect(resync).toHaveBeenCalledTimes(2));
        expect(handshakes).toEqual(["good", "good-2"]);
        expect(asked).toEqual([`+${A}`, `+${A}`]);
        expect(seen).toEqual(["connecting", "live", "reconnecting", "live"]);
    });

    it("comes back after the server cut it off", async () => {
        const { server, realtime, seen, reaches } = await setup();
        realtime.join(A, () => {});
        await reaches("live");
        server.disconnectSockets(true);
        await vi.waitFor(() => expect(seen).toEqual(["connecting", "live", "reconnecting", "live"]));
    });

    it("refreshes a token that was refused, once", async () => {
        const fresh = await setup({ token: "old" });
        fresh.realtime.join(A, () => {});
        await fresh.reaches("live");
        expect(fresh.handshakes).toEqual(["old", "good"]);

        const never = await setup({ token: "old", refresh: async () => "bad" });
        never.realtime.join(A, () => {});
        await never.reaches("unauthorized");
        expect(never.handshakes).toEqual(["old", "bad"]);
        expect(never.refreshes).toHaveBeenCalledExactlyOnceWith("old");
        // Another page is a reason to try again
        never.held.token = "good";
        never.realtime.join(B, () => {});
        await never.reaches("live");
    });

    it("tells a refused refresh from one that got no answer", async () => {
        const out = await setup({ token: null, refresh: () => Promise.reject(new ApiError({ status: 401, code: "AUTH_REQUIRED", message: "" })) });
        out.realtime.join(A, () => {});
        await out.reaches("unauthorized");

        const answers = [() => Promise.reject(new NetworkError("not_sent", "")), async () => "good"];
        const away = await setup({ token: "old", refresh: () => answers.shift()!() });
        away.realtime.join(A, () => {});
        await away.reaches("live");
        expect(away.refreshes).toHaveBeenCalledTimes(2);
    });

    it("asks again for a room when the server failed, not when it refused", async () => {
        const answers: Result[] = [{ ok: false, code: "ERROR" }, { ok: true }];
        const { realtime, asked, reaches } = await setup({ answer: (room) => (room === A ? answers.shift()! : { ok: false, code: "DENIED" }) });
        realtime.join(A, () => {});
        realtime.join(B, () => {});
        await reaches("live");
        expect(asked).toEqual([`+${A}`, `+${B}`, `+${A}`]);
    });

    it("drops what may come from the store just left", async () => {
        let admit: (result: Result) => void = () => {};
        const { server, realtime, asked, reaches } = await setup({ answer: (room) => (room === A ? { ok: true } : new Promise((resolve) => (admit = resolve))) });
        const got = vi.fn();
        const resync = vi.fn();
        realtime.on("order:status-changed", ({ orderUuid }) => got(orderUuid));
        const leave = realtime.join(A, () => {});
        await reaches("live");
        server.to(A).emit("order:status-changed", changed("late")); // under way
        leave();
        realtime.join(B, resync);
        await vi.waitFor(() => expect(asked).toEqual([`+${A}`, `-${A}`, `+${B}`]));
        expect(resync).not.toHaveBeenCalled();
        admit({ ok: true });
        await reaches("live");
        expect(resync).toHaveBeenCalledTimes(1);
        server.to(B).emit("order:status-changed", changed("b1"));
        await vi.waitFor(() => expect(got.mock.calls).toEqual([["b1"]]));
    });

    it("a room left before the server let it in is left again, and holds nothing up", async () => {
        let admit: (result: Result) => void = () => {};
        const { realtime, asked, reaches } = await setup({ answer: (room) => (room === A ? { ok: true } : new Promise((resolve) => (admit = resolve))) });
        realtime.join(A, () => {});
        await reaches("live");
        const leave = realtime.join(B, () => {});
        await vi.waitFor(() => expect(asked).toContain(`+${B}`));
        leave();
        expect(realtime.status.get()).toBe("live");
        admit({ ok: true });
        await vi.waitFor(() => expect(asked.at(-1)).toBe(`-${B}`));
    });

    it("leaves the room of the token's business when another is selected", async () => {
        const { realtime, asked, reaches } = await setup({ token: jwt({ tenantUuid: "one" }) });
        realtime.join(rooms.tenant("two"), () => {});
        await reaches("live");
        await vi.waitFor(() => expect(asked).toEqual([`+${rooms.tenant("two")}`, `-${rooms.tenant("one")}`]));
    });

    it("close() ends everything at once; leaving the last room does a little later", async () => {
        const { server, realtime, reaches } = await setup();
        const resync = vi.fn();
        const leave = realtime.join(A, resync);
        await reaches("live");
        realtime.close();
        expect(realtime.status.get()).toBe("offline");
        await vi.waitFor(() => expect(server.sockets.sockets.size).toBe(0));
        leave(); // the page goes away after it
        expect(resync).toHaveBeenCalledTimes(1);

        const again = realtime.join(A, () => {});
        await reaches("live");
        again();
        expect(server.sockets.sockets.size).toBe(1);
        await reaches("offline");
        await vi.waitFor(() => expect(server.sockets.sockets.size).toBe(0));
    });
});
