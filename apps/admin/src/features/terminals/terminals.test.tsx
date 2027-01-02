// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { failed, open, press } from "@/test/open-app";
import { at, ok } from "@/test/orders";

const LIST = "/api/pos/terminals?storeUuid=00000000-0000-4000-8000-00000000000a";
const PAGE = "/s/00000000-0000-4000-8000-00000000000a/tills";
const as = (role: string) => JSON.parse(JSON.stringify(at(role)).replaceAll("s-North", "00000000-0000-4000-8000-00000000000a")) as ReturnType<typeof at>;
const till = { uuid: "t1", name: "Front", lastSeenAt: "2027-01-01T09:30:00.000Z", revokedAt: null, createdAt: "2026-12-01T08:00:00.000Z" };
const list = (...terminals: object[]) => ok({ data: { terminals } });

it("lists the tills and removes one after asking", async () => {
    const { sent, type } = open(PAGE, { ...as("MANAGER"), [LIST]: [list(till, { ...till, uuid: "t2", name: "Back", lastSeenAt: null }), list({ ...till, revokedAt: "2027-01-01T10:00:00.000Z" })], "/api/pos/terminals/t1/revoke": [failed(503, "MAINTENANCE_MODE"), ok({ data: {} })] });
    expect(await screen.findByText(/Last seen Jan 1, 2027, 9:30/)).toBeTruthy();
    expect(screen.getByText(/Not used yet/)).toBeTruthy();
    expect(screen.getByRole("region", { name: "Add a till" }).textContent).toContain("registered on the tablet itself");
    await type.click(press("Remove Front…"));
    expect(sent("/api/pos/terminals/t1/revoke")).toEqual([]);
    await type.click(press("Remove this till"));
    expect(await screen.findByText(/doing maintenance/)).toBeTruthy();
    await type.click(press("Remove this till"));
    expect(await screen.findByText(/^Removed Jan 1/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove Front…" })).toBeNull();
});

it("is not for supervisors", async () => {
    const { calls } = open(PAGE, as("SHIFT_SUPERVISOR"));
    expect(await screen.findByText(/You don't have access/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Tills" })).toBeNull();
    expect(calls.some(({ path }) => path.includes("terminals"))).toBe(false);
});
