import { describe, expect, it } from "vitest";
import { pickTenant, startPath } from "./access";

type Account = Parameters<typeof startPath>[0];
type Membership = Account["memberships"][number];
const member = (name: string, role: Membership["role"], isOwner: boolean, ...roles: string[]): Membership => ({
    uuid: name, role, isOwner, tenant: { uuid: name, name, slug: name, status: "ACTIVE" },
    stores: roles.map((storeRole, i) => ({ uuid: `${name}${i + 1}`, name: storeRole, role: storeRole, timezone: "UTC" })) as Membership["stores"],
});
const account = (...memberships: Membership[]): Account => ({ globalRole: "CUSTOMER", memberships });
const start = (of: Account, last: string | null = null) => startPath(of, pickTenant(of, null, null), last);

describe("where someone starts", () => {
    it.each([
        ["the platform's admin", { ...account(), globalRole: "SUPER_ADMIN" } as Account, "/platform"],
        ["no business", account(), "/onboarding"],
        ["the owner of one", account(member("a", "STAFF", true, "ADMIN")), "/overview"],
        ["a tenant admin", account(member("a", "TENANT_ADMIN", false)), "/overview"],
        ["a regional manager", account(member("a", "REGIONAL_MANAGER", false, "MANAGER")), "/overview"],
        ["a store manager", account(member("a", "STAFF", false, "BARISTA", "MANAGER")), "/s/a2"],
        ["a supervisor", account(member("a", "STAFF", false, "SHIFT_SUPERVISOR")), "/s/a1"],
        ["a cashier and barista", account(member("a", "STAFF", false, "CASHIER", "BARISTA")), "/use-pos"],
        ["a member with no store", account(member("a", "STAFF", false)), "/use-pos"],
        ["several businesses", account(member("a", "TENANT_ADMIN", false), member("b", "TENANT_ADMIN", false)), "/select-business"],
    ])("%s", (_, of, path) => expect(start(of)).toBe(path));

    it("goes back to the last store, if it is still theirs", () => {
        const of = account(member("a", "STAFF", false, "MANAGER", "MANAGER"));
        expect(start(of, "a2")).toBe("/s/a2");
        expect(start(of, "elsewhere")).toBe("/s/a1");
    });

    it("picks the selected business, then the last, and none that isn't theirs", () => {
        const of = account(member("a", "TENANT_ADMIN", false), member("b", "TENANT_ADMIN", false));
        expect(pickTenant(of, "a", "b")).toBe("a");
        expect(pickTenant(of, null, "b")).toBe("b");
        expect(pickTenant(of, "gone", "gone")).toBeNull();
    });
});
