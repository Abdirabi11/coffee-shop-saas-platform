// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { failed, hasSession, heading, open, press, ROTATE } from "@/test/open-app";

const ok = { body: { success: true } };

it("a first password is offered to someone who turns out to have none", async () => {
    const { type, sent } = open("/account/password", { [ROTATE]: hasSession, "/api/auth/password/change": failed(400, "NO_PASSWORD_SET"), "/api/auth/password/set": ok });
    await type.type(await screen.findByLabelText("Current password"), "what");
    await type.type(screen.getByLabelText("New password"), "long-enough{Enter}");
    expect((await screen.findByRole("alert")).textContent).toContain("You don't have a password yet");
    expect(screen.queryByLabelText("Current password")).toBeNull();
    await type.click(press("Save password"));
    await screen.findByText("Your password is saved.");
    expect(sent("/api/auth/password/set")).toEqual([{ newPassword: "long-enough" }]);
});

it("a session is ended, and everywhere means here too", async () => {
    const session = { uuid: "x1", deviceName: null, deviceType: "web", deviceOS: "macOS", deviceBrowser: "Safari", ipAddress: "10.0.0.1", lastActivityAt: "2026-01-01T10:00:00Z", createdAt: "2026-01-01T10:00:00Z" };
    const list = (...data: object[]) => ({ body: { success: true, data } });
    const { type, router } = open("/account/sessions", { [ROTATE]: hasSession, "/api/auth/sessions": [list(session), list()], "/api/auth/sessions/x1/revoke": ok, "/api/auth/logout/all": ok });
    await type.click(await screen.findByRole("button", { name: /^End: Safari on macOS/ }));
    await screen.findByText("No sessions.");
    await type.click(screen.getByRole("link", { name: "Sign out everywhere" }));
    await heading("Sign out everywhere");
    await type.click(press("Sign out everywhere"));
    await heading("Sign in");
    expect(router.state.location.search).toBe("");
});
