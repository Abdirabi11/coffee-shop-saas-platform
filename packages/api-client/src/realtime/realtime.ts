import { rooms, type ServerEventName, type ServerEventPayload, SOCKET_PATH } from "@coffee-shop/shared-types";
import { io, type Socket } from "socket.io-client";
import { isRefused, readClaims } from "../http/refresh.ts";
import { serverEvents } from "../schemas/realtime.ts";

// offline       nothing to listen to, or the server can't be reached (it keeps
//               trying)
// live          in every room asked for, so nothing is being missed
// unauthorized  refused with a fresh token too. Joining a room tries again.
export type RealtimeStatus = "offline" | "connecting" | "live" | "reconnecting" | "unauthorized";

export type RealtimeConfig = {
    origin: string; // "" for the page's own
    getAccessToken: () => string | null;
    refresh: (stale: string | null) => Promise<string>; // ApiClient.refresh: shares the one refresh
    log?: (message: string) => void;
    retryMs?: number; // for tests
};

// The dashboard socket (docs/plan/ARCHITECTURE.md §7). Events are hints and
// HTTP is the truth: what happens while disconnected isn't sent again, so
// `onResync` says when to fetch anew.
export function createRealtime({ origin, getAccessToken, refresh, log = () => {}, retryMs = 3_000 }: RealtimeConfig) {
    type Room = { name: string; members: Set<() => void>; answered: boolean };
    const joined = new Map<string, Room>();
    const handlers = new Map<ServerEventName, Set<(payload: never) => void>>();
    const statusListeners = new Set<() => void>();
    let status: RealtimeStatus = "offline";
    let socket: Socket | undefined;
    let lingering: ReturnType<typeof setTimeout> | undefined;

    function setStatus(next: RealtimeStatus) {
        if (next === status) return;
        status = next;
        for (const listener of [...statusListeners]) listener();
    }
    const resync = () => {
        for (const onResync of [...joined.values()].flatMap(({ members }) => [...members])) onResync();
    };
    const settled = () => joined.size > 0 && [...joined.values()].every(({ answered }) => answered);

    function open() {
        const own = io(origin || undefined, {
            path: SOCKET_PATH,
            forceNew: true,
            autoConnect: false,
            reconnectionDelay: retryMs / 3,
            // Called for every attempt: a fixed token would be stale by the first reconnect
            auth: (send) => {
                used = getAccessToken();
                send({ token: used });
            },
        });
        socket = own;
        const current = () => socket === own;
        let used: string | null = null;
        let refreshedOnce = false;
        let failures = 0;
        let wasLive = false;

        const waiting = () => setStatus(failures >= 3 ? "offline" : wasLive ? "reconnecting" : "connecting");
        const later = (work: () => void) => void setTimeout(() => current() && work(), retryMs);

        function subscribe(room: Room) {
            own.timeout(10_000).emit("subscribe", room.name, (late: unknown, result?: { ok: boolean; code?: string }) => {
                if (!current()) return;
                // Left while the server was still letting it in
                if (!joined.has(room.name)) return void own.emit("unsubscribe", room.name);
                if (joined.get(room.name) !== room || !own.connected) return;
                if (late || result?.code === "ERROR") {
                    return later(() => { if (own.connected && joined.get(room.name) === room && !room.answered) subscribe(room); });
                }
                // A refusal is final; the HTTP calls about it say why
                if (!result?.ok) log(`No access to ${room.name}`);
                room.answered = true;
                settle();
            });
        }

        function settle() {
            if (!own.connected || !settled()) return;
            // The server puts a socket in the room of the business named in
            // its token, which needn't be the one selected
            const { tenantUuid } = readClaims(used ?? "");
            const claimed = tenantUuid && rooms.tenant(tenantUuid);
            if (claimed && !joined.has(claimed)) own.emit("unsubscribe", claimed);
            failures = 0;
            wasLive = true;
            setStatus("live");
            resync();
        }

        // Refused, which the server also says of a token that has run out
        function reauthorize() {
            if (refreshedOnce) return setStatus("unauthorized");
            refreshedOnce = true;
            refresh(used).then(
                () => void (current() && own.connect()),
                (error: unknown) => {
                    if (!current()) return;
                    if (isRefused(error)) return setStatus("unauthorized");
                    // No answer: that says nothing about the session
                    refreshedOnce = false;
                    failures++;
                    waiting();
                    later(reauthorize);
                },
            );
        }

        own.on("connect", () => {
            refreshedOnce = false;
            waiting();
            for (const room of joined.values()) subscribe(room);
        });
        own.on("connect_error", () => {
            if (!current()) return;
            if (!own.active) return reauthorize();
            failures++;
            waiting();
        });
        own.on("disconnect", () => {
            if (!current()) return;
            for (const room of joined.values()) room.answered = false;
            waiting();
            // Cut off by the server, after which the library doesn't try again:
            // access may have changed, and connecting finds out
            if (!own.active) later(() => own.connect());
        });
        for (const event of Object.keys(serverEvents) as ServerEventName[]) own.on(event, (payload: unknown) => receive(event, payload));

        waiting();
        own.connect();
        return { subscribe, settle };
    }
    let connection: ReturnType<typeof open> | undefined;

    function receive(event: ServerEventName, payload: unknown) {
        // While rooms change it may still be from one just left, and most
        // events don't say. The resync that follows makes up for it.
        if (!settled()) return;
        const parsed = serverEvents[event].safeParse(payload);
        if (!parsed.success) {
            log(`Unexpected ${event}: ${parsed.error.issues.map(({ path, message }) => `${path.join(".")} ${message}`).join("; ")}`);
            return resync();
        }
        for (const handler of [...(handlers.get(event) ?? [])]) handler(parsed.data as never);
    }

    function close() {
        clearTimeout(lingering);
        joined.clear();
        const closing = socket;
        socket = undefined;
        closing?.removeAllListeners();
        closing?.disconnect();
        setStatus("offline");
    }

    return {
        // Listens to a room (`rooms` in shared-types) until the returned
        // function is called; connects for the first one. `onResync` is called
        // whenever events may have been missed, also once it is first joined.
        join(name: string, onResync: () => void): () => void {
            clearTimeout(lingering);
            const member = () => onResync(); // the same function may join twice
            let room = joined.get(name);
            if (!room) {
                room = { name, members: new Set(), answered: false };
                joined.set(name, room);
                if (socket?.connected) {
                    setStatus("connecting");
                    connection?.subscribe(room);
                }
            }
            room.members.add(member);
            if (!socket || status === "unauthorized") {
                socket?.removeAllListeners();
                connection = open();
            }
            const own = room;
            return () => {
                if (!own.members.delete(member) || own.members.size > 0 || joined.get(name) !== own) return;
                joined.delete(name);
                // Not at once: the next page usually joins one of its own
                if (joined.size === 0) lingering = setTimeout(close, 1_000);
                if (own.answered) socket?.emit("unsubscribe", name);
                if (status !== "live") connection?.settle(); // it may have been the one waited for
            };
        },
        on<E extends ServerEventName>(event: E, handler: (payload: ServerEventPayload<E>) => void): () => void {
            const all = handlers.get(event) ?? new Set();
            handlers.set(event, all.add(handler));
            return () => void all.delete(handler);
        },
        // Out of every room at once: signing out, or changing business
        close,
        status: {
            get: () => status,
            subscribe: (listener: () => void) => {
                statusListeners.add(listener);
                return () => void statusListeners.delete(listener);
            },
        },
    };
}
export type Realtime = ReturnType<typeof createRealtime>;
