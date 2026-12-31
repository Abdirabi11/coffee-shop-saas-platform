import { type ClientAuth, createSession, type Exclusive, moduleMutex } from "./refresh.ts";

export const REFRESH_LOCK = "cs:refresh";
export const AUTH_CHANNEL = "cs:auth";

// navigator.locks and new BroadcastChannel(AUTH_CHANNEL), passed in because
// this package also runs where there are none
export type LocksLike = {
    request<T>(name: string, options: { ifAvailable?: boolean }, callback: (lock: unknown) => Promise<T>): Promise<T>;
};
export type ChannelLike = {
    postMessage(message: unknown): void;
    addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
};

export type WebAuth = ClientAuth & { announceTenant(tenantUuid: string | null): void };

// The admin app: the access token in memory only, the refresh token in an
// HttpOnly cookie. All tabs share that cookie, so they take turns refreshing
// and tell each other the result.
export function webAuth({ locks, channel, onTenantChanged, log }: {
    locks: LocksLike | undefined;
    channel: ChannelLike | undefined;
    onTenantChanged?: (tenantUuid: string | null) => void; // chosen in another tab
    log?: (message: string) => void;
}): WebAuth {
    if (!locks) log?.("Web Locks are missing: tabs can't take turns refreshing, so one may sign the others out");

    const acrossTabs: Exclusive | undefined = locks && (async (work) => {
        const free = await locks.request(REFRESH_LOCK, { ifAvailable: true }, async (lock) => (lock ? { value: await work(false) } : null));
        return free ? free.value : locks.request(REFRESH_LOCK, {}, () => work(true));
    });
    const { auth, adopt, end } = createSession({
        exclusive: acrossTabs ?? moduleMutex,
        announce: (message) => channel?.postMessage(message),
    });

    channel?.addEventListener("message", ({ data }) => {
        const message = data as { type?: unknown; token?: unknown; tenantUuid?: unknown } | null;
        if (message?.type === "token" && typeof message.token === "string") adopt(message.token);
        if (message?.type === "signed-out") end();
        if (message?.type === "tenant-changed") onTenantChanged?.(typeof message.tenantUuid === "string" ? message.tenantUuid : null);
    });

    return { ...auth, announceTenant: (tenantUuid) => channel?.postMessage({ type: "tenant-changed", tenantUuid }) };
}
