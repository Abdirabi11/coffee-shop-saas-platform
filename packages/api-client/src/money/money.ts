// Money is a whole number of minor units (cents) everywhere. These are the
// only places it becomes text or comes from text.

// Throws rather than round: a fraction here is a bug in the caller
export function assertMinor(amount: number, name = "amount"): void {
    if (!Number.isSafeInteger(amount)) throw new RangeError(`${name} must be a whole number of minor units, got ${amount}`);
}

const formats = new Map<string, Intl.NumberFormat>();

function formatOf(currency: string, locale?: string): Intl.NumberFormat {
    const key = `${locale ?? ""}|${currency}`;
    let format = formats.get(key);
    if (!format) formats.set(key, (format = new Intl.NumberFormat(locale, { style: "currency", currency })));
    return format;
}
// 2 for USD, 0 for JPY
const digitsOf = (format: Intl.NumberFormat) => format.resolvedOptions().maximumFractionDigits ?? 2;

export function formatMoney(minor: number, currency: string, locale?: string): string {
    assertMinor(minor);
    const format = formatOf(currency, locale);
    return format.format(minor / 10 ** digitsOf(format));
}

// For files: "-12.50", the same everywhere, without the currency
export function decimalMoney(minor: number, currency: string): string {
    assertMinor(minor);
    const digits = digitsOf(formatOf(currency));
    const text = String(Math.abs(minor)).padStart(digits + 1, "0");
    return `${minor < 0 ? "-" : ""}${digits ? `${text.slice(0, -digits)}.${text.slice(-digits)}` : text}`;
}

// What someone typed, for a currency with two decimals: "4.5" and "4,50" are
// 450. Null for anything else, "4.505" and "1,234" included: with a comma
// allowed as the decimal point, a thousands separator can't be told apart.
export function parseMoneyInput(text: string): number | null {
    const match = text.trim().match(/^(\d*)(?:[.,](\d{1,2}))?$/);
    if (!match || (!match[1] && !match[2])) return null;
    const minor = Number(`${match[1]}${(match[2] ?? "").padEnd(2, "0")}`);
    return Number.isSafeInteger(minor) ? minor : null;
}
