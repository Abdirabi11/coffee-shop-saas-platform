import { describe, expect, it } from "vitest";
import { changeDue, quickCashSuggestions } from "./cash.ts";
import { decimalMoney, formatMoney, parseMoneyInput } from "./money.ts";

describe("formatMoney", () => {
    it.each([
        [0, "$0.00"],
        [5, "$0.05"],
        [450, "$4.50"],
        [-1250, "-$12.50"],
        [123456789, "$1,234,567.89"],
    ])("%i", (minor, text) => {
        expect(formatMoney(minor, "USD", "en-US")).toBe(text);
    });

    it("follows the locale and the currency's decimals", () => {
        expect(formatMoney(450, "EUR", "de-DE").replace(/\s/g, " ")).toBe("4,50 €");
        expect(formatMoney(450, "JPY", "en-US")).toBe("¥450");
    });

    it.each([4.5, Number.NaN, Infinity])("refuses %d", (amount) => {
        expect(() => formatMoney(amount, "USD")).toThrow(RangeError);
    });
});

it("decimalMoney writes plain decimals for files", () => {
    expect([0, 5, 450, -1250, -5, 123456789].map((minor) => decimalMoney(minor, "USD"))).toEqual(["0.00", "0.05", "4.50", "-12.50", "-0.05", "1234567.89"]);
    expect(decimalMoney(450, "JPY")).toBe("450");
    expect(() => decimalMoney(4.5, "USD")).toThrow(RangeError);
});

describe("parseMoneyInput", () => {
    it.each([
        ["4", 400],
        ["4.5", 450],
        ["4,50", 450],
        ["4.05", 405],
        [" 12.34 ", 1234],
        [".5", 50],
        ["0", 0],
        ["007", 700],
        // 1.15 * 100 is 114.99999999999999
        ["1.15", 115],
    ])("%s", (text, minor) => {
        expect(parseMoneyInput(text)).toBe(minor);
    });

    it.each(["", " ", ".", "4.", "4.505", "1,234", "1,234.50", "4.5.0", "-4", "$4", "4e2", "abc", "99999999999999999"])(
        "refuses %j",
        (text) => {
            expect(parseMoneyInput(text)).toBeNull();
        }
    );
});

describe("cash", () => {
    it("change due", () => {
        expect(changeDue(1234, 2000)).toBe(766);
        expect(changeDue(1234, 1234)).toBe(0);
        expect(changeDue(1234, 1000)).toBeNull();
        expect(() => changeDue(12.34, 2000)).toThrow(RangeError);
    });

    it.each([
        [1234, [1234, 1300, 1500, 2000, 5000, 10000]],
        [2000, [2000, 5000, 10000]],
        [10001, [10001, 10100, 10500, 11000, 12000, 15000, 20000]],
        [0, []],
    ])("suggestions for %i", (total, amounts) => {
        expect(quickCashSuggestions(total)).toEqual(amounts);
    });
});
