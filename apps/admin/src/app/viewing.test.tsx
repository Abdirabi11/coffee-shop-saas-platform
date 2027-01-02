// @vitest-environment jsdom
import { endpoints, ReadOnlyError } from "@coffee-shop/api-client";
import { screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { category, product } from "@/test/menu";
import { account, type Answer, failed, hasSession, heading, ME, member, open, press, ROTATE } from "@/test/open-app";
import { ACTIVE, detail, ok, row } from "@/test/orders";

const P = "/api/admin/platform";
const root = (memberships: object[] = []): Answer => {
    const { body } = account(memberships, "SUPER_ADMIN") as { body: { data: object } };
    return { body: { ...body, data: { ...body.data, has2FA: true } } };
};
const bean = (over: object = {}) => ok({ data: {
    uuid: "b1", name: "Bean", slug: "bean", email: "hi@bean.test", phone: null, status: "ACTIVE", createdAt: "2027-01-01T10:00:00.000Z", suspendedAt: null, suspendedReason: null, storesCount: 1, subscription: null, usage: [],
    owner: { uuid: "o1", firstName: "Amina", lastName: "Yusuf", email: null, phoneNumber: "+252611111111" },
    stores: [{ uuid: "s-North", name: "North", city: "Mogadishu", timezone: "UTC", status: "ACTIVE" }], ...over,
} });
const show = (path: string, answers: Record<string, Answer | Answer[] | "down"> = {}) =>
    open(path, { [ROTATE]: hasSession, [ME]: root(), [`${P}/maintenance`]: ok({ data: { enabled: false, message: null } }), [`${P}/tenants/b1`]: bean(), [ACTIVE]: ok({ orders: [row("o1", "PAID")] }), ...answers });
const banner = () => screen.findByRole("region", { name: "View only" });
const change = endpoints.orders.setStatus;

beforeEach(() => sessionStorage.clear());

describe("viewing a business", () => {
    it("starts from its page, asks in its name, and ends with one click", async () => {
        const { api, calls, router, type } = show("/platform/businesses/b1");
        await type.click(await screen.findByRole("link", { name: "View as this business" }));
        expect((await banner()).textContent).toContain("You're viewing Bean. Nothing can be changed here.");
        expect(router.state.location.pathname).toBe("/overview");
        await type.click(await screen.findByRole("link", { name: "North" }));
        await type.click(await screen.findByRole("link", { name: "Live orders" }));
        await screen.findByRole("link", { name: "N-o1" });
        expect(calls.find(({ path }) => path === ACTIVE)!.tenant).toBe("b1");
        expect(localStorage.getItem("cs:last-tenant")).toBeNull();

        await type.click(screen.getByRole("link", { name: "Stop viewing" }));
        await heading("Business");
        expect(router.state.location.pathname).toBe("/platform/businesses/b1");
        expect(screen.queryByRole("region", { name: "View only" })).toBeNull();
        expect([api.view.get(), api.tenant.get(), sessionStorage.length]).toEqual([null, null, 0]);
        await screen.findByRole("button", { name: "Suspend…" }); // the platform's own actions are back
    });

    it("sends no change, also when a page would offer one", async () => {
        const { api, calls } = show("/view-business/b1");
        await banner();
        await expect(api.client.request(change, { params: { orderUuid: "o1" }, body: { status: "READY" } })).rejects.toBeInstanceOf(ReadOnlyError);
        expect(calls.some(({ path }) => path.endsWith("/status"))).toBe(false);
    });

    it("goes on after a reload, in this tab only", async () => {
        sessionStorage.setItem("cs:viewed-tenant", "b1");
        show("/s/s-North/orders");
        await banner();
        await screen.findByRole("link", { name: "N-o1" });
    });

    it("shows an order and the menu without their actions", async () => {
        sessionStorage.setItem("cs:viewed-tenant", "b1");
        const store = ok({ data: { uuid: "s-North", name: "North", slug: "n", description: null, city: "X", address: null, latitude: null, longitude: null, timezone: "UTC", phone: null, email: null, currency: "USD", status: "ACTIVE", taxRate: 8, serviceChargeRate: 0, isOpen: true } });
        const { router } = show("/s/s-North/orders/o1", {
            "/api/order/o1": detail("PAID"), "/api/store/s-North": store, "/api/admin/menu/option-groups/store/s-North": ok({ optionGroups: [] }),
            "/api/admin/menu/categories/s-North": ok({ categories: [category("c1", "Coffee", [product("p1", "Latte")]), category("c2", "Tea")] }),
        });
        await screen.findByRole("region", { name: "Items" });
        const names = () => screen.getAllByRole("button").map((button) => button.getAttribute("aria-label") ?? button.textContent);
        expect(names()).toEqual(["Store: North", "Your account", "Show receipt"]);
        await router.navigate("/s/s-North/menu");
        await screen.findByText("Latte");
        expect(names()).toEqual(["Store: North", "Your account", "Coffee", "Tea"]);
        expect(screen.queryByRole("checkbox")).toBeNull();
    });

    it("works for one that is suspended, and says so", async () => {
        show("/view-business/b1", { [`${P}/tenants/b1`]: bean({ status: "SUSPENDED" }) });
        expect((await banner()).textContent).toContain("Bean, which is suspended");
        await heading("Overview");
    });

    it("can be left when it doesn't open", async () => {
        const { api, type } = show("/view-business/b9", { [`${P}/tenants/b9`]: failed(404, "TENANT_NOT_FOUND") });
        await heading("Can't open this business");
        await type.click(screen.getByRole("link", { name: "Stop viewing" }));
        await waitFor(() => expect(api.view.get()).toBeNull());
    });

    it("ends on a page that isn't the business's, and on signing out", async () => {
        const { api, router, type } = show("/view-business/b1", { "/api/auth/logout": ok({}) });
        await banner();
        await router.navigate("/account/password");
        await heading("Password");
        expect(api.view.get()).toBeNull();

        await router.navigate("/view-business/b1");
        await banner();
        await type.click(press("Your account"));
        await type.click(screen.getByRole("menuitem", { name: "Sign out" }));
        await waitFor(() => expect([api.view.get(), sessionStorage.length]).toEqual([null, 0]));
    });

    it("leaves a super admin's own business as it was", async () => {
        localStorage.setItem("cs:last-tenant", "t-Own");
        const { api, router } = show("/view-business/b1", { [ME]: root([member("Own", { role: "TENANT_ADMIN", stores: { Home: "ADMIN" } }), member("Other")]) });
        await banner();
        expect(screen.queryByRole("button", { name: /^Business:/ })).toBeNull();
        await router.navigate("/platform");
        await waitFor(() => expect(api.view.get()).toBeNull());
        await router.navigate("/overview");
        await waitFor(() => expect(api.tenant.get()).toBe("t-Own"));
        expect(localStorage.getItem("cs:last-tenant")).toBe("t-Own");
    });

    it("isn't there for anyone else", async () => {
        const { api } = show("/view-business/b1", { [ME]: account([member("Bean", { isOwner: true, stores: { North: "ADMIN" } })]) });
        await heading("Page not found");
        expect(api.view.get()).toBeNull();
    });
});
