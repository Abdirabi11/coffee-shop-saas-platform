// @vitest-environment jsdom
import { act, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { account, failed, fromOtherTab, hasSession, heading, ME, member, open, posted, press, ROTATE } from "@/test/open-app";

const two = account([member("Bean", { stores: { North: "MANAGER", South: "MANAGER" } }), member("Leaf", { role: "TENANT_ADMIN", stores: { Dock: "ADMIN" } })]);
const storeOf = (name: string) => ({ body: { success: true, data: {
    uuid: `s-${name}`, name, slug: name, description: null, city: `${name} city`, address: null, latitude: null, longitude: null, timezone: "UTC",
    phone: null, email: null, currency: "USD", status: "ACTIVE", taxRate: 0, serviceChargeRate: 0, isOpen: true,
} } });
const answers = { [ROTATE]: hasSession, [ME]: two, "/api/store/s-North": storeOf("North"), "/api/store/s-Dock": storeOf("Dock") };

describe("changing business", () => {
    it("leaves nothing of the old one, and tells the other tabs", async () => {
        localStorage.setItem("cs:last-tenant", "t-Bean");
        const { api, calls, router, type } = open("/", answers);
        await screen.findByText("North city");
        expect(router.state.location.pathname).toBe("/s/s-North");

        await type.click(press("Business: Bean"));
        const before = calls.length;
        await type.click(await screen.findByRole("menuitem", { name: "Leaf" }));
        await heading("Overview");
        expect(screen.queryByText("North city")).toBeNull();
        expect(JSON.stringify(api.queries.getQueryCache().getAll().map(({ queryKey, state }) => [queryKey, state.data]).filter(([key]) => JSON.stringify(key).includes("t-Bean")))).toBe("[]");
        expect(api.tenant.get()).toBe("t-Leaf");
        expect(localStorage.getItem("cs:last-tenant")).toBe("t-Leaf");
        expect(JSON.stringify(posted)).toContain("t-Leaf");
        expect(calls.slice(before).some(({ tenant }) => tenant === "t-Bean")).toBe(false);

        await type.click(screen.getAllByRole("link", { name: "Dock" })[0]!);
        await screen.findByText("Dock city");
        expect(calls.find(({ path }) => path === "/api/store/s-Dock")).toMatchObject({ tenant: "t-Leaf" });
    });

    it("in another tab stops this one, which doesn't follow by itself", async () => {
        localStorage.setItem("cs:last-tenant", "t-Bean");
        const { api, type } = open("/", answers);
        await screen.findByText("North city");
        await type.click(press("Business: Bean"));
        await type.click(await screen.findByRole("menuitem", { name: "Leaf" }));
        await heading("Overview");
        // What this tab sent is what another one hears
        const sent = JSON.parse(JSON.stringify(posted.at(-1)).replace("t-Leaf", "t-Bean"));
        fromOtherTab(sent);
        await heading("Business changed in another tab");
        expect(press("Reload")).toBeTruthy();
        expect(api.tenant.get()).toBe("t-Leaf");
    });

    it("is asked for when there are several and none was used before", async () => {
        const { router, type } = open("/", answers);
        await heading("Choose a business");
        await type.click(press("Leaf"));
        await heading("Overview");
        expect(router.state.location.pathname).toBe("/overview");
    });
});

describe("the shell", () => {
    it("has a store switcher, and All stores only for who sees the whole business", async () => {
        localStorage.setItem("cs:last-tenant", "t-Bean");
        const { router, type } = open("/", { ...answers, "/api/store/s-South": storeOf("South") });
        await screen.findByText("North city");
        expect(screen.queryByRole("link", { name: "Overview" })).toBeNull();
        await type.click(press("Store: North"));
        expect(screen.queryByRole("menuitem", { name: "All stores" })).toBeNull();
        await type.click(await screen.findByRole("menuitem", { name: "South" }));
        await screen.findByText("South city");
        expect(router.state.location.pathname).toBe("/s/s-South");
        await waitFor(() => expect(document.activeElement?.textContent).toBe("South"));
    });

    it("says no access inside the page, for a store or page that isn't theirs and for a 403", async () => {
        const one = account([member("Bean", { stores: { North: "MANAGER" } })]);
        const { router } = open("/s/s-Elsewhere", { ...answers, [ME]: one, "/api/store/s-North": failed(403, "FORBIDDEN") });
        for (const path of [null, "/overview", "/s/s-North"]) {
            if (path) await router.navigate(path);
            expect((await screen.findByRole("alert")).textContent).toContain("You don't have access");
            expect(screen.getByRole("navigation", { name: "Main" })).toBeTruthy();
        }
    });

    it("gives way to a full page when the business is suspended, with a way to another", async () => {
        const suspended = account([member("Bean", { status: "SUSPENDED", stores: { North: "MANAGER" } }), member("Leaf", { role: "TENANT_ADMIN" })]);
        localStorage.setItem("cs:last-tenant", "t-Bean");
        // Found out while working in it
        const { type } = open("/", { ...answers, [ME]: [two, suspended], "/api/store/s-North": failed(403, "TENANT_SUSPENDED") });
        await heading("Bean is suspended");
        expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();
        await type.click(press("Leaf"));
        await heading("Overview");
    });

    it("signs out to a login page that doesn't lead back here", async () => {
        localStorage.setItem("cs:last-tenant", "t-Leaf");
        const { api, router, type } = open("/", { ...answers, "/api/auth/logout": { body: { success: true } } });
        await heading("Overview");
        await type.click(press("Your account"));
        await type.click(await screen.findByRole("menuitem", { name: "Sign out" }));
        await heading("Sign in");
        expect(router.state.location.pathname + router.state.location.search).toBe("/login");
        expect(api.tenant.get()).toBeNull();
    });

    it("listens to the business and the store on screen, and to nothing of the last ones", async () => {
        localStorage.setItem("cs:last-tenant", "t-Leaf");
        const { calls, live, type } = open("/", answers);
        await heading("Overview");
        expect(live.rooms).toEqual(["tenant:t-Leaf"]);
        await type.click(screen.getAllByRole("link", { name: "Dock" })[0]!);
        await screen.findByText("Dock city");
        expect(live.rooms).toEqual(["tenant:t-Leaf", "store:s-Dock"]);

        // Events may have been missed: what is on screen is fetched again
        const before = calls.length;
        act(() => live.resync());
        await waitFor(() => expect(calls.slice(before).map(({ path }) => path)).toContain("/api/store/s-Dock"));
        live.set("reconnecting");
        await screen.findByText("Reconnecting to live updates…");

        live.log.length = 0;
        await type.click(press("Business: Leaf"));
        await type.click(await screen.findByRole("menuitem", { name: "Bean" }));
        await screen.findByText("North city");
        expect(live.log[0]).toBe("close");
        expect(live.log.slice(-1)).toEqual(["join store:s-North"]); // a store manager: no tenant room
        expect(live.rooms).toEqual(["store:s-North"]);
    });
});
