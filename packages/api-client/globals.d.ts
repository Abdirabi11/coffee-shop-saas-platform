// The only globals this package may use: they exist in browsers, React Native
// and Node alike. Anything else platform-specific is passed in, and doesn't
// type-check here. Apps use their own platform's types instead of this file.

declare function setTimeout(callback: () => void, ms: number): unknown;
declare function clearTimeout(timer: unknown): void;

interface AbortSignal {
    readonly aborted: boolean;
    readonly reason?: unknown; // not in every React Native version
    addEventListener(type: "abort", listener: () => void): void;
    removeEventListener(type: "abort", listener: () => void): void;
}
declare class AbortController {
    readonly signal: AbortSignal;
    abort(reason?: unknown): void;
}
