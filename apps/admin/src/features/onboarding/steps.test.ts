import { describe, expect, it } from "vitest";
import { dayProblem } from "./hours-step";
import { currentStep, type Facts, reopened } from "./steps";
import { parsePercent } from "./tax-step";

const nothing: Facts = { hasBusiness: false, hasPlan: false, hasStore: false, hasHours: false, pricingConfirmed: false, hasProduct: false, sampleUnfinished: false };
const store = { ...nothing, hasBusiness: true, hasPlan: true, hasStore: true };

describe("where someone is in the wizard", () => {
    it.each([
        ["business", nothing],
        ["plan", { ...nothing, hasBusiness: true }],
        ["store", { ...nothing, hasBusiness: true, hasPlan: true }],
        ["hours", store],
        ["tax", { ...store, hasHours: true }],
        ["items", { ...store, hasHours: true, pricingConfirmed: true }],
        ["items", { ...store, pricingConfirmed: true }], // hours were skipped
        ["items", { ...store, hasProduct: true, sampleUnfinished: true }],
        ["done", { ...store, hasProduct: true }],
        ["done", { ...store, hasPlan: false, hasProduct: true }], // a plan that has ended isn't a first time
    ] as const)("%s", (step, facts) => expect(currentStep(facts)).toBe(step));

    it("goes past what is put off", () => {
        expect(currentStep(store, { hours: true })).toBe("tax");
        expect(currentStep({ ...store, hasProduct: true, sampleUnfinished: true }, { sample: true })).toBe("done");
    });

    it("reopens only what can be changed again", () => {
        expect(reopened("hours", store)).toBe("hours");
        expect(reopened("hours", nothing)).toBeUndefined();
        expect(reopened("business", store)).toBeUndefined();
        expect(reopened(null, store)).toBeUndefined();
    });
});

it("percentages", () => {
    expect(["8", "8.25", "8,5", "0", "100"].map(parsePercent)).toEqual([8, 8.25, 8.5, 0, 100]);
    expect(["", "-1", "101", "8.255", "abc", "1e1"].map(parsePercent)).toEqual([null, null, null, null, null, null]);
});

it("a day opens and closes on the same day", () => {
    const day = { dayOfWeek: "MONDAY", openTime: "08:00", closeTime: "23:59", isClosed: false, is24Hours: false } as const;
    expect(dayProblem(day)).toBeUndefined();
    expect(dayProblem({ ...day, closeTime: "01:00" })).toContain("23:59");
    expect(dayProblem({ ...day, closeTime: "08:00" })).toBeDefined();
    expect(dayProblem({ ...day, closeTime: "" })).toBeDefined();
    expect(dayProblem({ ...day, closeTime: "01:00", is24Hours: true })).toBeUndefined();
});
