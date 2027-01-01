import { ApiError, signedOutError, UPSTREAM_ERROR } from "./errors.ts";

export type Tokens = { accessToken: string; refreshToken?: string };
// Sends the refresh request. No token: the browser sends its cookie.
export type Rotate = (refreshToken?: string) => Promise<Tokens>;

// How createApiClient gets, renews and loses its token: webAuth, nativeAuth
// or posAuth
export interface ClientAuth {
    getAccessToken(): string | null;
    // A token newer than `stale`: refreshed, or already there. Null: this kind
    // of token can't be refreshed.
    readonly refresh: ((stale: string | null, rotate: Rotate) => Promise<string>) | null;
    signIn(tokens: Tokens): Promise<void>;
    // Signed out here whatever happens; false if the server wasn't told
    signOut(revoke: (refreshToken?: string) => Promise<unknown>): Promise<boolean>;
    // The server no longer accepts this token
    refused(token: string): Promise<void>;
    onEnded(listener: () => void): void;
}

// Runs one piece of work at a time. `waited`: another was running first.
export type Exclusive = <T>(work: (waited: boolean) => Promise<T>) => Promise<T>;

let queue: Promise<unknown> = Promise.resolve();
let queued = 0;

// One at a time in this app process or tab
export const moduleMutex: Exclusive = (work) => {
    const waited = queued++ > 0;
    const run = queue.then(() => work(waited)).finally(() => queued--);
    queue = run.catch(() => undefined);
    return run;
};

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

// For timing and display only: nothing here checks the signature
export function readClaims(token: string): { exp?: number; userUuid?: string; tenantUuid?: string } {
    let bits = 0;
    let value = 0;
    let json = "";
    for (const char of token.split(".")[1] ?? "") {
        value = ((value << 6) | BASE64.indexOf(char)) & 0xfff;
        if ((bits += 6) >= 8) json += String.fromCharCode((value >> (bits -= 8)) & 0xff);
    }
    try {
        const { exp, userUuid, tenantUuid } = JSON.parse(json);
        return { ...(typeof exp === "number" && { exp }), ...(typeof userUuid === "string" && { userUuid }), ...(typeof tenantUuid === "string" && { tenantUuid }) };
    } catch {
        return {};
    }
}

// The refresh token itself was turned down. Anything else (no network, 429,
// 5xx, a proxy's page) says nothing about it, so nobody is signed out.
export const isRefused = (error: unknown) =>
    error instanceof ApiError && [400, 401, 403].includes(error.status) && error.code !== UPSTREAM_ERROR;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// What web and native have in common: one refresh at a time (the server takes
// a refresh token twice for theft and revokes the whole family), and a
// sign-out that a late answer can't undo.
export function createSession(options: {
    exclusive: Exclusive;
    // Native: where the refresh token is kept
    store?: { get(): Promise<string | null>; set(token: string | null): Promise<void> };
    // Web: tells the other tabs
    announce?: (message: { type: "token"; token: string } | { type: "signed-out" }) => void;
}) {
    const { exclusive, store, announce } = options;
    let token: string | null = null;
    let ended = false;
    let epoch = 0; // changes on every sign-in and sign-out
    let refreshing: Promise<string> | undefined;
    let listener = () => {};

    const newerThan = (stale: string | null) => (token !== stale ? token : null);

    function end() {
        if (ended) return;
        token = null;
        ended = true;
        epoch++;
        listener();
    }

    async function endEverywhere() {
        end();
        announce?.({ type: "signed-out" });
        await store?.set(null);
    }

    const renew = (stale: string | null, rotate: Rotate) => exclusive(async (waited) => {
        // Another tab may have just refreshed; its message can come after the lock
        for (let i = 0; waited && announce && !newerThan(stale) && !ended && i < 10; i++) await sleep(20);
        if (ended) throw signedOutError();
        const newer = newerThan(stale);
        if (newer) return newer;

        const started = epoch;
        const current = store ? await store.get() : undefined;
        if (current === null) {
            end();
            throw signedOutError();
        }
        let tokens: Tokens;
        try {
            tokens = await rotate(current);
        } catch (error) {
            if (isRefused(error) && epoch === started) await endEverywhere();
            throw error;
        }
        if (store) {
            if (!tokens.refreshToken) throw new Error("The refresh answer has no refresh token");
            // Saved before anyone can use the access token, as the old one is
            // spent; and before the check below, for a sign-out to revoke
            await store.set(tokens.refreshToken);
        }
        // Signed out, or in as someone else, in the meantime
        if (epoch !== started) throw signedOutError();
        token = tokens.accessToken;
        announce?.({ type: "token", token });
        return token;
    });

    const auth: ClientAuth = {
        getAccessToken: () => token,
        refresh: async (stale, rotate) => {
            if (ended) throw signedOutError();
            return newerThan(stale) ?? (refreshing ??= renew(stale, rotate).finally(() => (refreshing = undefined)));
        },
        signIn: (tokens) => {
            epoch++;
            return exclusive(async () => {
                if (store) {
                    if (!tokens.refreshToken) throw new Error("A native sign-in needs the refresh token");
                    await store.set(tokens.refreshToken);
                }
                token = tokens.accessToken;
                ended = false;
                announce?.({ type: "token", token });
            });
        },
        signOut: (revoke) => {
            end();
            announce?.({ type: "signed-out" });
            // After any refresh under way, so it is the last token that is revoked
            return exclusive(async () => {
                const current = (await store?.get()) ?? undefined;
                await store?.set(null);
                return revoke(current).then(() => true, () => false);
            });
        },
        refused: async (used) => {
            if (used === token) await endEverywhere(); // else someone has signed in since
        },
        onEnded: (callback) => void (listener = callback),
    };

    // From another tab
    function adopt(received: string) {
        // Someone else signed in there: this tab still shows the first person's data
        if (token && readClaims(token).userUuid !== readClaims(received).userUuid) return end();
        token = received;
        ended = false;
    }

    return { auth, adopt, end };
}
