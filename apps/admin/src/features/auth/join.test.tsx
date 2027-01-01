// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { captureLinkToken, forgetLinkToken } from "@/lib/link-token";
import { account, failed, hasSession, heading, ME, member, open, PASSWORD, press, ROTATE, signedIn } from "@/test/open-app";

const token = "ab".repeat(32);
const follow = (path: string) => {
    window.history.replaceState(null, "", `${path}?token=${token}`);
    captureLinkToken();
};
const ok = { body: { success: true } };
const fill = async (type: ReturnType<typeof open>["type"], values: Record<string, string>) => {
    for (const [label, value] of Object.entries(values)) await type.type(await screen.findByLabelText(label), value);
};
beforeEach(forgetLinkToken);

describe("signing up", () => {
    const SET = "/api/auth/password/set";
    const details = { Code: "123456", "First name": "Ann", "Last name": "A", Email: "ann@test.co", Password: "long-enough" };
    const signup = { "/api/auth/signup/request-otp": ok, "/api/auth/signup/verify": signedIn };

    it("takes a code, the details and a password", async () => {
        const { type, sent } = open("/signup", { ...signup, [SET]: ok });
        await fill(type, { "Phone number": "252612345678" });
        await type.click(press("Send code"));
        await screen.findByText("Start with + and your country code");
        await type.clear(screen.getByLabelText("Phone number"));
        await fill(type, { "Phone number": "+252612345678{Enter}" });
        await heading("Your details");
        await fill(type, details);
        await type.click(press("Create account"));
        await heading("Tell us about your business");
        expect(sent("/api/auth/signup/verify")[0]).toMatchObject({ phoneNumber: "+252612345678", code: "123456", email: "ann@test.co" });
        expect(sent(SET)).toEqual([{ newPassword: "long-enough" }]);
    });

    it("doesn't sign up twice when only the password failed", async () => {
        const { type, sent } = open("/signup", { ...signup, [SET]: [failed(500, "INTERNAL_ERROR"), ok] });
        await fill(type, { "Phone number": "+252612345678{Enter}", ...details });
        await type.click(press("Create account"));
        await heading("Choose a password");
        await fill(type, { Password: "long-enough{Enter}" });
        await heading("Tell us about your business");
        expect(sent("/api/auth/signup/verify")).toHaveLength(1);
        expect(sent(SET)).toHaveLength(2);
    });
});

describe("emailed links", () => {
    it("lose their token from the address at once", () => {
        follow("/reset-password");
        expect(window.location.pathname + window.location.search).toBe("/reset-password");
    });

    it("a new password", async () => {
        follow("/reset-password");
        const RESET = "/api/auth/password/reset";
        const { type, sent } = open("/reset-password", { [RESET]: [failed(400, "INVALID_OR_EXPIRED_TOKEN"), ok] });
        await fill(type, { "New password": "long-enough{Enter}" });
        expect((await screen.findByRole("alert")).textContent).toContain("too old");
        await type.click(press("Save password"));
        await heading("Password changed");
        expect(sent(RESET).at(-1)).toEqual({ token, newPassword: "long-enough" });
    });

    it("don't work without a token", async () => {
        open("/reset-password", {});
        await heading("This link isn't complete");
    });

    it("an email is confirmed by a button, not by opening the link", async () => {
        follow("/verify-email");
        const { type, calls } = open("/verify-email", { [`/api/auth/email/verify?token=${token}`]: { body: { success: true, user: { uuid: "u1", email: "ann@test.co", emailVerified: true } } } });
        await heading("Confirm your email");
        expect(calls.some(({ path }) => path.includes(token))).toBe(false);
        await type.click(press("Confirm my email"));
        await heading("Email confirmed");
    });
});

describe("an invitation", () => {
    const ACCEPT = "/api/invitations/accept";
    const accepted = { body: { success: true, data: { tenantUuid: "t-Bean", role: "TENANT_ADMIN", storeUuids: [], user: { uuid: "u1", email: "ann@test.co", firstName: "Ann", lastName: "A" } } } };
    const joined = account([member("Bean", { role: "TENANT_ADMIN" })]);
    const person = { "First name": "Ann", "Last name": "A", "Phone number": "+252612345678", Password: "long-enough" };

    it("makes an account and signs in to the business", async () => {
        follow("/accept-invite");
        const { type, sent } = open("/accept-invite", { [ACCEPT]: accepted, [PASSWORD]: signedIn, [ME]: joined });
        await fill(type, person);
        await type.click(press("Create account and join"));
        await heading("Overview");
        expect(sent(ACCEPT)).toEqual([{ token, firstName: "Ann", lastName: "A", phoneNumber: "+252612345678", password: "long-enough" }]);
    });

    it("for someone with an account: sign in, come back, accept", async () => {
        follow("/accept-invite");
        const { type, sent, api } = open("/accept-invite", { [ACCEPT]: failed(409, "ACCOUNT_EXISTS"), [PASSWORD]: signedIn, [ME]: [account(), joined], [`${ACCEPT}/existing`]: accepted });
        await fill(type, person);
        await type.click(press("Create account and join"));
        await type.click(await screen.findByRole("link", { name: "Sign in to accept" }));
        await fill(type, { "Email or phone": "ann@test.co", Password: "secret{Enter}" });
        await type.click(await screen.findByRole("button", { name: "Accept as ann@test.co" }));
        await heading("Overview");
        expect(sent(`${ACCEPT}/existing`)).toEqual([{ token }]);
        expect(api.tenant.get()).toBe("t-Bean");
    });

    it("for another address says so and stays", async () => {
        follow("/accept-invite");
        const { type } = open("/accept-invite", { [ROTATE]: hasSession, [`${ACCEPT}/existing`]: failed(403, "EMAIL_MISMATCH") });
        await type.click(await screen.findByRole("button", { name: "Accept as ann@test.co" }));
        expect((await screen.findByRole("alert")).textContent).toContain("different email address");
        expect(press("Use another account")).toBeTruthy();
    });
});
