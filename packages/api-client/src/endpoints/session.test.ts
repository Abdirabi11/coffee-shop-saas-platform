import { describe, expect, it } from "vitest";
import { createApiClient } from "../http/client.ts";
import { nativeAuth } from "../http/nativeAuth.ts";
import { auth } from "./auth.ts";
import { createSessionApi } from "./session.ts";

const user = { uuid: "u1", phoneNumber: "+252", email: null, name: "Ann", role: "CUSTOMER" };

function setup(answers: Record<string, { status?: number; body: unknown }>) {
    const stored = new Map<string, string>();
    const calls: Array<{ path: string; token?: string }> = [];
    const client = createApiClient({
        baseUrl: "", clientType: "native", getDeviceId: () => "d1", getTenantUuid: () => null, onSignedOut: () => {},
        auth: nativeAuth({
            getItemAsync: async (key) => stored.get(key) ?? null,
            setItemAsync: async (key, value) => void stored.set(key, value),
            deleteItemAsync: async (key) => void stored.delete(key),
        }),
        fetch: async (path, { headers }) => {
            calls.push({ path, token: headers.Authorization });
            const { status = 200, body } = answers[path] ?? { status: 404, body: {} };
            return { status, headers: { get: () => null }, text: async () => JSON.stringify(body) };
        },
    });
    return { client, session: createSessionApi(client), stored, calls };
}
const signedIn = (n: number) => ({ body: { success: true, accessToken: `a${n}`, refreshToken: `r${n}`, user } });
const credentials = { email: "ann@test.co", password: "secret" };

describe("session", () => {
    it("keeps the tokens and doesn't hand them out", async () => {
        const { client, session, stored } = setup({ "/api/auth/login/password": signedIn(1) });
        expect(await session.loginWithPassword(credentials)).toEqual({ requires2FA: false, user });
        expect(client.getAccessToken()).toBe("a1");
        expect([...stored.values()]).toEqual(["r1"]);
    });

    it("isn't signed in until the second factor is given", async () => {
        const { client, session } = setup({
            "/api/auth/login/password": { body: { success: true, requires2FA: true, tempToken: "t", user } },
            "/api/auth/login/2fa": signedIn(1),
        });
        expect(await session.loginWithPassword(credentials)).toMatchObject({ requires2FA: true, tempToken: "t" });
        expect(client.getAccessToken()).toBeNull();
        expect(await session.verifySecondFactor({ tempToken: "t", code: "123456" })).toEqual({ user });
        expect(client.getAccessToken()).toBe("a1");
    });

    it("goes on with the new tokens after a password change", async () => {
        const { client, session, stored } = setup({
            "/api/auth/login/password": signedIn(1),
            "/api/auth/password/change": { body: { success: true, accessToken: "a2", refreshToken: "r2" } },
        });
        await session.loginWithPassword(credentials);
        await session.changePassword({ currentPassword: "secret", newPassword: "longer-secret" });
        expect(client.getAccessToken()).toBe("a2");
        expect([...stored.values()]).toEqual(["r2"]);
    });

    it("a first password leaves the session as it is", async () => {
        const { client, session, stored } = setup({
            "/api/auth/login/password": signedIn(1),
            "/api/auth/password/set": { body: { success: true, message: "Password set" } },
        });
        await session.loginWithPassword(credentials);
        await client.request(auth.setPassword, { body: { newPassword: "longer-secret" } });
        expect(client.getAccessToken()).toBe("a1");
        expect([...stored.values()]).toEqual(["r1"]);
    });

    it("stays signed in if the other sessions could not be ended", async () => {
        const answers: Record<string, { status?: number; body: unknown }> = {
            "/api/auth/login/password": signedIn(1),
            "/api/auth/logout/all": { status: 500, body: { error: "LOGOUT_FAILED" } },
            "/api/auth/logout": { body: { success: true } },
        };
        const { client, session, calls } = setup(answers);
        await session.loginWithPassword(credentials);
        await expect(session.signOutEverywhere()).rejects.toMatchObject({ code: "LOGOUT_FAILED" });
        expect(client.getAccessToken()).toBe("a1");

        answers["/api/auth/logout/all"] = { body: { success: true } };
        await session.signOutEverywhere();
        expect(client.getAccessToken()).toBeNull();
        expect(calls.map((call) => call.path).slice(-2)).toEqual(["/api/auth/logout/all", "/api/auth/logout"]);
    });
});
