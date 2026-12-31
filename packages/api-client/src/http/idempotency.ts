// The parts of the platform's Web Crypto this uses. React Native has none of
// its own: pass expo-crypto.
export type RandomSource = { randomUUID?: () => string; getRandomValues?: (bytes: Uint8Array<ArrayBuffer>) => unknown };

// One key per thing the user meant to do, made and stored together with it: a
// retry sends the same key again, a changed cart gets a new one. The client
// never makes one itself, so a retry can't turn into a second payment.
export function newIdempotencyKey(random = (globalThis as { crypto?: RandomSource }).crypto): string {
    // Browsers only have randomUUID on https and localhost
    if (random?.randomUUID) return random.randomUUID();
    if (!random?.getRandomValues) throw new Error("No secure random source here: pass one to newIdempotencyKey");

    const bytes = new Uint8Array(16);
    random.getRandomValues(bytes);
    const hex = [...bytes].map((byte, i) => {
        const value = i === 6 ? (byte & 0x0f) | 0x40 : i === 8 ? (byte & 0x3f) | 0x80 : byte; // UUID version 4
        return value.toString(16).padStart(2, "0");
    }).join("");
    return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}
