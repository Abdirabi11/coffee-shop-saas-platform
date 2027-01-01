// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { loginPath, safeReturnTo } from "./return-to";

describe("safeReturnTo", () => {
    it("keeps paths on this site, with their query and hash", () => {
        expect(safeReturnTo("/s/1/orders?day=2027-01-02#top")).toBe("/s/1/orders?day=2027-01-02#top");
    });

    it("rejects everything that could lead elsewhere", () => {
        const bad = [
            null, "", "orders", "https://evil.com", "//evil.com", "/\\evil.com", "\\\\evil.com", "/\t/evil.com", "/.//evil.com", "/a/..//evil.com",
            "javascript:alert(1)", `${window.location.origin}/orders`, " /orders",
        ];
        expect(bad.map((value) => safeReturnTo(value))).toEqual(bad.map(() => "/"));
    });

    it("doesn't lead back to the login page", () => {
        expect(safeReturnTo("/login?returnTo=/login")).toBe("/");
    });

    it("survives the trip through the login address", () => {
        const url = new URL(loginPath({ pathname: "/s/1", search: "?a=b&c=d" }), window.location.origin);
        expect(safeReturnTo(url.searchParams.get("returnTo"))).toBe("/s/1?a=b&c=d");
        expect(loginPath({ pathname: "/", search: "" })).toBe("/login");
    });
});
