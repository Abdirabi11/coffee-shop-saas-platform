import { decimalMoney, formatMoney } from "@coffee-shop/api-client";

// One column, for the table on screen and for the file
export type Column<T> = { name: string; csvName?: string; show: (row: T) => string; csv: (row: T) => string; number?: boolean };
// A name can start like a formula, which a spreadsheet would run
const harmless = (text: string) => (/^[=+\-@\t\r]/.test(text) ? `'${text}` : text);
export const text = <T>(name: string, of: (row: T) => string): Column<T> => ({ name, show: of, csv: (row) => harmless(of(row)) });
export const count = <T>(name: string, of: (row: T) => number): Column<T> => ({ name, number: true, show: (row) => of(row).toLocaleString(), csv: (row) => String(of(row)) });
export const money = <T>(name: string, currency: string, of: (row: T) => number): Column<T> =>
    ({ name, csvName: `${name} (${currency})`, number: true, show: (row) => formatMoney(of(row), currency), csv: (row) => decimalMoney(of(row), currency) });

const quoted = (cell: string) => (/[",\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell);
export const toCsv = <T>(columns: Column<T>[], rows: T[]) =>
    [columns.map(({ name, csvName }) => csvName ?? name), ...rows.map((row) => columns.map(({ csv }) => csv(row)))].map((line) => line.map(quoted).join(",")).join("\r\n");

// What the rows are, how they were filtered, and whose days and times they use
export const fileName = (...parts: Array<string | undefined>) =>
    `${parts.filter(Boolean).join("_").replace(/[^\p{L}\p{N}_.-]+/gu, "-").slice(0, 180)}.csv`;

export function download(name: string, csv: string) {
    // The mark makes Excel read it as UTF-8
    const url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv" }));
    Object.assign(document.createElement("a"), { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
