import { z, type ZodType } from "zod";
import { ApiError, ApiSchemaError, NetworkError, ReadOnlyError, signedOutError, TenantRequiredError, toApiError, UPSTREAM_ERROR } from "./errors.ts";
import { type ClientAuth, readClaims, type Tokens } from "./refresh.ts";

export type FetchLike = (url: string, init: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    credentials: "same-origin" | "omit";
    signal: AbortSignal;
}) => Promise<{ status: number; headers: { get(name: string): string | null }; text(): Promise<string> }>;

export type EndpointDef = {
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    path: string; // "/api/order/:orderUuid"
    // public: no token, the tenant if one is selected. user: a signed-in
    // person. tenant: a signed-in person in the selected tenant.
    scope: "public" | "user" | "tenant";
    response: ZodType;
    body?: ZodType;
    query?: ZodType;
    idempotent?: true; // the server wants an Idempotency-Key
};

export const defineEndpoint = <const D extends EndpointDef>(def: D): D => def;

type PathParam<P extends string> = P extends `${string}:${infer Name}/${infer Rest}`
    ? Name | PathParam<`/${Rest}`>
    : P extends `${string}:${infer Name}` ? Name : never;

export type RequestOptions = { signal?: AbortSignal; timeoutMs?: number; headers?: Record<string, string> };

export type EndpointArgs<D extends EndpointDef> = RequestOptions
    & ([PathParam<D["path"]>] extends [never] ? unknown : { params: Record<PathParam<D["path"]>, string> })
    & (D extends { body: infer B extends ZodType } ? { body: z.input<B> } : unknown)
    & (D extends { query: infer Q extends ZodType } ? { query?: z.input<Q> } : unknown)
    & (D extends { idempotent: true } ? { idempotencyKey: string } : { idempotencyKey?: never });

type Args<D extends EndpointDef> = Partial<EndpointArgs<D>> extends EndpointArgs<D> ? [args?: EndpointArgs<D>] : [args: EndpointArgs<D>];
type AnyArgs = RequestOptions & { params?: Record<string, string>; body?: unknown; query?: unknown; idempotencyKey?: string };

// 304 only happens when the caller sent If-None-Match
export type FullResponse<T> = { status: number; etag: string | null; data: T } | { status: 304; etag: string | null; data: null };

export type ApiClientConfig = {
    baseUrl: string; // "" for the page's own origin
    clientType: "web" | "native";
    getDeviceId: () => string | Promise<string>; // one per install or browser profile, for good
    auth: ClientAuth;
    getTenantUuid: () => string | null;
    // While true only GET requests are sent. Signing out and refreshing the
    // session still work.
    isReadOnly?: () => boolean;
    onSignedOut: () => void;
    fetch?: FetchLike;
    // An answer that doesn't fit its schema is thrown as well; report it here
    onSchemaError?: (error: ApiSchemaError) => void;
    onClockOffset?: (offsetMs: number) => void; // server time minus device time
};

export type ApiClient = ReturnType<typeof createApiClient>;

const TIMEOUT_MS = 20_000;
const REFRESH_EARLY_MS = 60_000;
const GET_RETRY_DELAYS_MS = [300, 900];
const TEMPORARY = [502, 503, 504];

// 401s about something the person typed, not about their session
const WRONG_ANSWER = new Set([
    "INVALID_CREDENTIALS", "INVALID_CURRENT_PASSWORD", "INVALID_PIN", "INVALID_2FA_TOKEN",
    "INVALID_BIOMETRIC_TOKEN", "INVALID_GOOGLE_TOKEN", "INVALID_APPLE_TOKEN",
]);

const tokensSchema = z.object({ accessToken: z.string().min(1), refreshToken: z.string().min(1).optional() });

export function createApiClient(config: ApiClientConfig) {
    const { auth } = config;
    const send: FetchLike = config.fetch ?? ((url, init) => (globalThis as unknown as { fetch: FetchLike }).fetch(url, init));
    let clockOffset = 0;
    auth.onEnded(config.onSignedOut);

    // One HTTP exchange, body included. Rejects only when there was no answer.
    async function exchange(method: string, path: string, options: RequestOptions & { body?: string }) {
        const { signal, body } = options;
        const aborted = () => signal?.reason ?? Object.assign(new Error("Aborted"), { name: "AbortError" });
        const deviceId = await config.getDeviceId();
        if (signal?.aborted) throw aborted();

        const controller = new AbortController();
        const abort = () => controller.abort();
        signal?.addEventListener("abort", abort);
        const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, timeoutMs);
        const sentAt = Date.now();
        try {
            const response = await send(config.baseUrl + path, {
                method,
                headers: {
                    Accept: "application/json",
                    ...(body !== undefined && { "Content-Type": "application/json" }),
                    "x-client-type": config.clientType,
                    "x-device-id": deviceId,
                    "x-fingerprint": deviceId,
                    ...options.headers,
                },
                ...(body !== undefined && { body }),
                // The refresh cookie; native apps have none
                credentials: config.clientType === "web" ? "same-origin" : "omit",
                signal: controller.signal,
            });
            const serverTime = Date.parse(response.headers.get("date") ?? "");
            if (!Number.isNaN(serverTime)) {
                // The header drops the fraction of the second: half of one on average
                clockOffset = Math.round(serverTime + 500 - (sentAt + Date.now()) / 2);
                config.onClockOffset?.(clockOffset);
            }
            const text = await response.text();
            let json: unknown;
            try {
                json = text ? JSON.parse(text) : undefined;
            } catch {
                json = NOT_JSON;
            }
            return { status: response.status, header: (name: string) => response.headers.get(name), json };
        } catch (error) {
            if (signal?.aborted) throw aborted();
            throw new NetworkError("unknown", timedOut ? `No answer within ${timeoutMs} ms` : "No connection", error);
        } finally {
            clearTimeout(timer);
            signal?.removeEventListener("abort", abort);
        }
    }

    type Answer = Awaited<ReturnType<typeof exchange>>;

    // The parsed body of a 2xx, or the error it stands for
    function read<T>(endpoint: string, schema: ZodType<T>, { status, header, json }: Answer): T {
        if (status < 200 || status > 299) throw toApiError(status, json, header);
        if (json === NOT_JSON) {
            throw new ApiError({ status, code: UPSTREAM_ERROR, message: `${endpoint} didn't answer with JSON`, requestId: header("x-request-id") ?? undefined });
        }
        const parsed = schema.safeParse(json);
        if (parsed.success) return parsed.data;
        const error = new ApiSchemaError(endpoint, parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
        config.onSchemaError?.(error);
        throw error;
    }

    async function rotate(refreshToken?: string): Promise<Tokens> {
        const path = "/api/auth/token/rotate";
        return read(`POST ${path}`, tokensSchema, await exchange("POST", path, { body: JSON.stringify({ refreshToken }) }));
    }

    async function refreshed(stale: string | null): Promise<string> {
        if (!auth.refresh) throw signedOutError();
        try {
            return await auth.refresh(stale, rotate);
        } catch (error) {
            // It is the refresh that got no answer. The request it was for was
            // not sent, or was refused before anything happened.
            throw error instanceof NetworkError ? new NetworkError("not_sent", error.message, error) : error;
        }
    }

    async function usableToken(): Promise<string> {
        const token = auth.getAccessToken();
        if (!token || !auth.refresh) return token ?? refreshed(null);
        const { exp } = readClaims(token);
        const left = exp === undefined ? Infinity : exp * 1000 - (Date.now() + clockOffset);
        if (left >= REFRESH_EARLY_MS) return token;
        return refreshed(token).catch((error) => {
            // Early, so it may still do
            if (left > 0 && auth.getAccessToken() === token) return token;
            throw error;
        });
    }

    async function requestFull<D extends EndpointDef>(def: D, ...[args]: Args<D>): Promise<FullResponse<z.output<D["response"]>>> {
        const endpoint = `${def.method} ${def.path}`;
        if (def.method !== "GET" && config.isReadOnly?.()) throw new ReadOnlyError(endpoint);
        const { params, body, query, idempotencyKey, ...options }: AnyArgs = args ?? {};

        const headers: Record<string, string> = { ...options.headers };
        const tenantUuid = def.scope === "user" ? null : config.getTenantUuid();
        if (tenantUuid) headers["x-tenant-uuid"] = tenantUuid;
        else if (def.scope === "tenant") throw new TenantRequiredError(endpoint);
        if (def.idempotent) {
            if (!idempotencyKey) throw new Error(`${endpoint} needs an idempotencyKey`);
            headers["Idempotency-Key"] = idempotencyKey;
        }
        const path = def.path.replace(/:(\w+)/g, (_match, name: string) => {
            const value = params?.[name];
            if (!value) throw new Error(`${endpoint} needs params.${name}`);
            return encodeURIComponent(value);
        }) + queryString(def.query ? def.query.parse(query ?? {}) : undefined);
        const payload = def.body && JSON.stringify(def.body.parse(body));

        const attempt = async (token: string | null) => {
            for (let retry = 0; ; retry++) {
                const delay = def.method === "GET" ? GET_RETRY_DELAYS_MS[retry] : undefined;
                try {
                    const answer = await exchange(def.method, path, {
                        ...options,
                        body: payload,
                        headers: { ...headers, ...(token && { Authorization: `Bearer ${token}` }) },
                    });
                    if (delay === undefined || !TEMPORARY.includes(answer.status)) return answer;
                } catch (error) {
                    if (delay === undefined || !(error instanceof NetworkError)) throw error;
                }
                await new Promise<void>((resolve) => setTimeout(resolve, delay));
            }
        };

        let token = def.scope === "public" ? null : await usableToken();
        let answer = await attempt(token);
        if (token && answer.status === 401) {
            let error = toApiError(401, answer.json, answer.header);
            if (error.code === "ACCESS_TOKEN_EXPIRED" && auth.refresh) {
                token = await refreshed(token);
                answer = await attempt(token);
                error = toApiError(answer.status, answer.json, answer.header);
            }
            // A page put in between by a proxy says nothing about the session
            if (answer.status === 401 && !WRONG_ANSWER.has(error.code) && error.code !== UPSTREAM_ERROR) await auth.refused(token);
        }

        const etag = answer.header("etag");
        if (answer.status === 304) return { status: 304, etag, data: null };
        return { status: answer.status, etag, data: read(endpoint, def.response, answer) as z.output<D["response"]> };
    }

    return {
        async request<D extends EndpointDef>(def: D, ...args: Args<D>): Promise<z.output<D["response"]>> {
            const response = await requestFull(def, ...args);
            if (response.data === null && response.status === 304) throw new Error(`${def.path}: use requestFull with If-None-Match`);
            return response.data as z.output<D["response"]>;
        },
        // With the status and ETag, for conditional requests
        requestFull,
        // After a login endpoint has answered with tokens
        signIn: (tokens: Tokens) => auth.signIn(tokens),
        signOut: () => auth.signOut(async (refreshToken) => {
            const answer = await exchange("POST", "/api/auth/logout", { body: JSON.stringify({ refreshToken }) });
            if (answer.status !== 200) throw toApiError(answer.status, answer.json, answer.header);
        }),
        getAccessToken: () => auth.getAccessToken(),
        // For the socket, after it was refused: shares the one refresh
        refresh: (stale: string | null) => refreshed(stale),
        getClockOffset: () => clockOffset,
    };
}

const NOT_JSON = Symbol("not JSON");

function queryString(query: unknown): string {
    const pairs = Object.entries((query ?? {}) as Record<string, unknown>)
        .filter(([, value]) => value !== undefined && value !== null)
        .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
    return pairs.length > 0 ? `?${pairs.join("&")}` : "";
}
