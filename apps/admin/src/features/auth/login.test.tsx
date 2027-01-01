// @vitest-environment jsdom
import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { type Answer, failed, hasSession, heading, ME, open, PASSWORD, press, ROTATE, signedIn, user } from "@/test/open-app";

const secondFactor: Answer = { body: { success: true, requires2FA: true, tempToken: "t1", user } };
const attempt = "7f3f3c52-3a57-4a5c-9b0e-1f5f0f6a2b11";

describe("opening the app", () => {
    it("shows no login page to someone who has a session", async () => {
        const { calls } = open("/", { [ROTATE]: hasSession });
        expect((await screen.findByRole("status")).textContent).toBe("Loading…");
        await heading("Tell us about your business");
        expect(calls.map((call) => call.path)).toEqual([ROTATE, ME]);
    });

    it("asks to sign in without a session", async () => {
        const { router } = open("/missing", {});
        await heading("Page not found");
        await router.navigate("/");
        await heading("Sign in");
        expect(router.state.location.pathname).toBe("/login");
    });

    it("doesn't take a server that is down for a sign-out", async () => {
        const answers = { [ROTATE]: "down" as const };
        const { type, router } = open("/", answers);
        await heading("Can't load your account");
        expect(router.state.location.pathname).toBe("/");
        await type.click(press("Try again"));
        await heading("Can't load your account");
    });
});

describe("signing in", () => {
    it("with an email and password, then on to the page asked for", async () => {
        const { type, router, sent } = open("/login?returnTo=%2Forders", { [PASSWORD]: signedIn });
        await type.type(await screen.findByLabelText("Email or phone"), "ann@test.co");
        await type.type(screen.getByLabelText("Password"), "secret{Enter}");
        await heading("Orders");
        expect(router.state.location.pathname).toBe("/orders");
        expect(sent(PASSWORD)).toEqual([{ email: "ann@test.co", password: "secret" }]);
        expect(Object.keys(localStorage)).toEqual(["cs:device-id"]);
    });

    it("never leaves the site", async () => {
        const { type, router } = open("/login?returnTo=https%3A%2F%2Fevil.com", { [PASSWORD]: signedIn });
        await type.type(await screen.findByLabelText("Email or phone"), "+252 61-234 5678");
        await type.type(screen.getByLabelText("Password"), "secret{Enter}");
        await heading("Tell us about your business");
        expect(router.state.location.pathname).toBe("/onboarding");
    });

    it("a phone number is sent without its spaces; nothing is sent while a field is wrong", async () => {
        const { type, sent } = open("/login", { [PASSWORD]: failed(401, "INVALID_CREDENTIALS") });
        const box = await screen.findByLabelText("Email or phone");
        await type.type(box, "ann@");
        await type.click(press("Sign in"));
        await screen.findByText("That doesn't look like an email address");
        expect(document.activeElement).toBe(box);
        expect(sent(PASSWORD)).toEqual([]);

        await type.clear(box);
        await type.type(box, "+252 61-234 5678");
        await type.type(screen.getByLabelText("Password"), "nope{Enter}");
        const alert = await screen.findByRole("alert");
        expect(alert.textContent).toBe("That email, phone number or password isn't right.");
        expect(document.activeElement).toBe(alert);
        expect(sent(PASSWORD)).toEqual([{ phoneNumber: "+252612345678", password: "nope" }]);
    });

    it("waits as long as the server says, and gives a reference for the unknown", async () => {
        const { type } = open("/login", { [PASSWORD]: [failed(500, "INTERNAL_ERROR"), failed(429, "RATE_LIMITED", { details: { retryAfter: 90 } })] });
        await type.type(await screen.findByLabelText("Email or phone"), "ann@test.co");
        await type.type(screen.getByLabelText("Password"), "secret{Enter}");
        expect((await screen.findByRole("alert")).textContent).toContain("Reference: req_1");
        await type.click(press("Sign in"));
        await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/Too many attempts\.Try again in 1:(30|29)/));
        expect(press("Sign in")).toHaveProperty("disabled", true);
    });

    it("with a code by SMS, which can't be asked for again at once", async () => {
        const { type, sent } = open("/login", {
            "/api/auth/login/request-otp": { body: { success: true, attemptUuid: attempt } },
            "/api/auth/login/verify": [failed(400, "INVALID_OTP"), signedIn],
        });
        await type.click(await screen.findByRole("button", { name: "Use a code instead" }));
        await type.type(screen.getByLabelText("Phone number"), "+252612345678{Enter}");
        await heading("Enter the code");
        expect(screen.getByRole("button", { name: /Send another code in 0:/ })).toHaveProperty("disabled", true);
        const code = screen.getByLabelText("Code");
        await type.type(code, "111111{Enter}");
        await screen.findByText("That code isn't right.");
        await type.clear(code);
        await type.type(code, "123456{Enter}");
        await heading("Tell us about your business");
        expect(sent("/api/auth/login/verify")).toEqual([{ attemptUuid: attempt, code: "111111" }, { attemptUuid: attempt, code: "123456" }]);
    });

    it("with a second factor: the app's code or a backup code", async () => {
        const { type, sent } = open("/login", { [PASSWORD]: secondFactor, "/api/auth/login/2fa": [failed(401, "INVALID_2FA_TOKEN"), signedIn] });
        await type.type(await screen.findByLabelText("Email or phone"), "ann@test.co");
        await type.type(screen.getByLabelText("Password"), "secret{Enter}");
        await type.type(await screen.findByLabelText("Code from your authenticator app"), "000000{Enter}");
        await screen.findByRole("alert");
        await type.click(press("Use a backup code"));
        await type.type(screen.getByLabelText("Backup code"), "A1B2C3D4{Enter}");
        await heading("Tell us about your business");
        expect(sent("/api/auth/login/2fa")).toEqual([
            { tempToken: "t1", code: "000000", isBackupCode: false }, { tempToken: "t1", code: "A1B2C3D4", isBackupCode: true },
        ]);
    });

    it("starts again, saying why, when the second factor took too long", async () => {
        const { type } = open("/login", { [PASSWORD]: secondFactor, "/api/auth/login/2fa": failed(401, "INVALID_TEMP_TOKEN") });
        await type.type(await screen.findByLabelText("Email or phone"), "ann@test.co");
        await type.type(screen.getByLabelText("Password"), "secret{Enter}");
        await type.type(await screen.findByLabelText("Code from your authenticator app"), "000000{Enter}");
        await heading("Sign in");
        expect(screen.getByRole("alert").textContent).toContain("Sign in again");
    });
});

it("signing out leaves nothing of the account behind", async () => {
    const { api, type, router } = open("/", { [ROTATE]: hasSession, "/api/auth/logout": { body: { success: true } } });
    await type.click(await screen.findByRole("button", { name: "Sign out" }));
    await heading("Sign in");
    expect(router.state.location.pathname).toBe("/login");
    expect(api.queries.getQueryCache().getAll()).toEqual([]);
    expect(api.client.getAccessToken()).toBeNull();
});
