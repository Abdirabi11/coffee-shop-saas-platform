// Where to go after signing in, from the address bar: anyone can put anything
// there, so only a path on this site counts
export function safeReturnTo(value: string | null): string {
    if (!value?.startsWith("/")) return "/";
    try {
        const url = new URL(value, window.location.origin);
        // "/\evil.com" resolves elsewhere, and "/.//evil.com" to a path that
        // would do so the next time it is read
        if (url.origin !== window.location.origin || url.pathname.startsWith("//") || url.pathname === "/login") return "/";
        return url.pathname + url.search + url.hash;
    } catch {
        return "/";
    }
}

export const loginPath = (from: { pathname: string; search: string }) =>
    from.pathname === "/" ? "/login" : `/login?returnTo=${encodeURIComponent(from.pathname + from.search)}`;
