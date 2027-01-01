// The only file that touches localStorage, and all that is kept there.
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

// One per browser profile, for good
export function deviceId(): string {
    const known = readStored("cs:device-id");
    if (known) return known;
    const id = crypto.randomUUID();
    store("cs:device-id", id);
    return id;
}
