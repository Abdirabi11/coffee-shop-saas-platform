import { z } from "zod";

// Whole minor units. Strict: a fraction or a string here is a server bug.
export const zMinor = z.int();

// A Prisma Decimal that goes out as a string ("8.25")
export const zDecimal = z.string().min(1).transform(Number).pipe(z.number());

// For showing: a value the server added later comes through as a plain string,
// so give it a fallback. Where money depends on the value use z.enum itself.
export const zOpenEnum = <const T extends Record<string, string>>(values: T) =>
    z.enum(values).or(z.string() as unknown as z.ZodType<string & {}, string>);

// The server wraps its answers under different names (data, product, order):
// callers get what is inside
export const inside = <K extends string, S extends z.ZodType>(key: K, schema: S) =>
    z.object({ [key]: schema } as Record<K, S>).transform((body) => (body as Record<K, z.output<S>>)[key]);

// Only says that it worked
export const zDone = z.object({ success: z.literal(true) }).transform(() => undefined);

export const zTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:mm, like 08:30");
export const zDate = z.iso.date(); // YYYY-MM-DD
