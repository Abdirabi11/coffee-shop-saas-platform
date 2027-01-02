// The only file that touches the browser's storage, and all that is kept there.
// Never a token (docs/plan/RULES.md F6).
type Key = "cs:device-id" | "cs:last-tenant" | "cs:last-store";

// Storage can be switched off or full: then a value lasts as long as the tab
const memory = new Map<Key, string>();

export function readStored(key: Key): string | null {
    try {
        return localStorage.getItem(key) ?? memory.get(key) ?? null;
    } catch {
        return memory.get(key) ?? null;
    }
}

export function store(key: Key, value: string) {
    try {
        localStorage.setItem(key, value);
        memory.delete(key);
    } catch {
        memory.set(key, value);
    }
}

// The business a super admin is viewing in this tab, so that reloading goes on
// viewing it. Not in localStorage: the other tabs aren't viewing it.
const VIEWED = "cs:viewed-tenant";

export function readViewed(): string | null {
    try {
        return sessionStorage.getItem(VIEWED);
    } catch {
        return null;
    }
}

export function storeViewed(tenantUuid: string | null) {
    try {
        if (tenantUuid) sessionStorage.setItem(VIEWED, tenantUuid);
        else sessionStorage.removeItem(VIEWED);
    } catch { /* then it ends with the page */ }
}

// One per browser profile, for good
export function deviceId(): string {
    const known = readStored("cs:device-id");
    if (known) return known;
    const id = crypto.randomUUID();
    store("cs:device-id", id);
    return id;
}
