import { StoreRole } from "@coffee-shop/shared-types";
import { describe, expect, it } from "vitest";
import { inviteBody, loginResult, me, zDecimal, zMinor, zOpenEnum, zTime } from "./index.ts";

describe("shared pieces", () => {
    it("money is a whole number, never text", () => {
        expect(zMinor.parse(450)).toBe(450);
        for (const bad of [4.5, "450", null, Number.NaN]) expect(zMinor.safeParse(bad).success).toBe(false);
    });

    it("a Decimal is text that becomes a number", () => {
        expect(["0", "8.25", "-1.5"].map((text) => zDecimal.parse(text))).toEqual([0, 8.25, -1.5]);
        for (const bad of ["", "abc", 8.25, null]) expect(zDecimal.safeParse(bad).success).toBe(false);
    });

    it("a role added on the server doesn't break a screen", () => {
        expect(zOpenEnum(StoreRole).parse("BARISTA")).toBe("BARISTA");
        expect(zOpenEnum(StoreRole).parse("ROASTER")).toBe("ROASTER");
        expect(zOpenEnum(StoreRole).safeParse(5).success).toBe(false);
    });

    it("times are HH:mm, as the server compares them as text", () => {
        expect(["00:00", "23:59", "8:00", "24:00", "12:60"].map((time) => zTime.safeParse(time).success)).toEqual([true, true, false, false, false]);
    });
});

describe("answers", () => {
    const user = { uuid: "u1", phoneNumber: "+252", email: null, name: "Ann", role: "CUSTOMER" };

    it("a login either needs a second factor or is done", () => {
        expect(loginResult.parse({ success: true, requires2FA: true, tempToken: "t", user })).toEqual({ requires2FA: true, tempToken: "t", user: { uuid: "u1", name: "Ann" } });
        expect(loginResult.parse({ success: true, accessToken: "a", user })).toEqual({ requires2FA: false, accessToken: "a", user });
        expect(loginResult.safeParse({ success: true, user }).success).toBe(false);
    });

    it("me leaves out what isn't declared, such as pay", () => {
        const answer = me.parse({ success: true, data: {
            uuid: "u1", phoneNumber: "+252", email: null, name: null, firstName: "Ann", lastName: "A", globalRole: "CUSTOMER", emailVerified: false, has2FA: false,
            tenantUsers: [{ uuid: "m1", role: "STAFF", payRate: 1500, tenant: { uuid: "t1", name: "Alpha", slug: "alpha" } }],
        } });
        expect(answer.memberships).toEqual([{ uuid: "m1", role: "STAFF", tenant: { uuid: "t1", name: "Alpha", slug: "alpha" } }]);
    });

    it("a store role needs a store", () => {
        expect(inviteBody.safeParse({ email: "a@b.co", role: "STAFF", storeRole: "CASHIER" }).error?.issues[0]?.path).toEqual(["storeUuids"]);
    });
});
