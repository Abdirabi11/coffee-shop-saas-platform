import { StoreRole } from "@coffee-shop/shared-types";
import { describe, expect, it } from "vitest";
import { clockedIn, invitations, inviteBody, loginResult, me, setHoursBody, staffProfile, zDecimal, zMinor, zOpenEnum, zTime } from "./index.ts";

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

    const membership = {
        uuid: "m1", role: "STAFF", isOwner: false, tenant: { uuid: "t1", name: "Alpha", slug: "alpha", status: "ACTIVE" },
        stores: [{ uuid: "s1", name: "North", role: "CASHIER", timezone: "Africa/Mogadishu" }],
    };

    it("me leaves out what isn't declared, such as pay", () => {
        const answer = me.parse({ success: true, data: {
            uuid: "u1", phoneNumber: "+252", email: null, name: null, firstName: "Ann", lastName: "A", globalRole: "CUSTOMER", emailVerified: false, has2FA: false,
            tenantUsers: [{ ...membership, payRate: 1500 }],
        } });
        expect(answer.memberships).toEqual([membership]);
    });

    it("who is clocked in comes without their pay", () => {
        const entry = { uuid: "e1", userUuid: "u1", clockInAt: "2027-01-01T09:00:00.000Z", payRate: 1500, clockInLat: 2.04, breakEntries: [] };
        expect(clockedIn.parse({ success: true, entries: [entry] })).toEqual([{ userUuid: "u1", clockInAt: entry.clockInAt, onBreak: false }]);
    });
    it("someone who has left has no membership", () => {
        const person = { uuid: "u1", firstName: "Cy", lastName: "Lee", email: null, phoneNumber: "+12025550100", employmentStatus: "ACTIVE", hireDate: null, hasPin: true };
        expect(staffProfile.parse({ success: true, profile: { ...person, tenantUsers: [], userStores: [] } })).toEqual({ ...person, member: undefined, stores: [] });
    });
    it("an invitation never carries its token on", () => {
        const invitation = { uuid: "i1", email: "a@b.co", role: "STAFF", storeRole: "CASHIER", status: "PENDING", expiresAt: "2027-01-05T00:00:00.000Z", createdAt: "2026-12-29T00:00:00.000Z" };
        expect(invitations.parse({ success: true, data: [{ ...invitation, storeAccess: ["s1"], token: "hash" }] })).toEqual([{ ...invitation, storeUuids: ["s1"] }]);
    });

    it("hours the server would refuse are refused first", () => {
        const day = { dayOfWeek: "MONDAY", openTime: "08:00", closeTime: "17:00", isClosed: false, is24Hours: false };
        const ok = (change: object) => setHoursBody.safeParse({ schedule: [{ ...day, ...change }] }).success;
        expect([ok({}), ok({ openTime: null, closeTime: null, isClosed: true }), ok({ openTime: null, is24Hours: true })]).toEqual([true, true, true]);
        expect([ok({ openTime: null }), ok({ closeTime: "24:00" }), ok({ openTime: "18:00", closeTime: "02:00" })]).toEqual([false, false, false]);
    });

    it("a store role needs a store", () => {
        expect(inviteBody.safeParse({ email: "a@b.co", role: "STAFF", storeRole: "CASHIER" }).error?.issues[0]?.path).toEqual(["storeUuids"]);
    });
});
