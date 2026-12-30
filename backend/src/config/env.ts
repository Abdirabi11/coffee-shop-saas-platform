import "dotenv/config";
import { z } from "zod";

// The one place process.env is parsed. Import it first in an entrypoint: a
// missing or invalid variable stops the process with a list of names, never
// values. Files that still read process.env directly move here when touched.

const required = z.string({ error: "is missing" });
const requiredUrl = z.url({ protocol: /^https?$/, error: "is missing or not an http(s) URL" });
const optionalUrl = z.url({ protocol: /^https?$/, error: "is not an http(s) URL" }).optional();

// scheme://host[:port], as browsers send it in Origin. No wildcard: these
// origins may send credentials.
const ORIGIN = /^[a-z][a-z0-9+.-]*:\/\/[^\s/*?#]+$/i;
const origins = z
    .string()
    .transform((list) => list.split(",").map((origin) => origin.trim().replace(/\/$/, "")).filter(Boolean))
    .refine((list) => list.every((origin) => ORIGIN.test(origin)), "must be a comma-separated list of origins (scheme://host:port)")
    .optional();

const schema = z.object({
    NODE_ENV: z.enum(["development", "test", "production"], "must be development, test or production").default("development"),
    PORT: z.coerce.number("is not a port").int("is not a port").min(1, "is not a port").max(65535, "is not a port").default(5004),
    // Only `false` switches the scheduled jobs off
    RUN_JOBS: z.enum(["true", "false"], "must be true or false").default("true").transform((value) => value === "true"),

    DATABASE_URL: required,
    ACCESS_TOKEN_SECRET: required,
    REFRESH_TOKEN_SECRET: required,
    UPSTASH_REDIS_REST_URL: requiredUrl,
    UPSTASH_REDIS_REST_TOKEN: required,
    // The Stripe client is constructed on import
    STRIPE_SECRET_KEY: required,
    STRIPE_WEBHOOK_SECRET: z.string().optional(),

    // Frontend origin, for links in emails only
    APP_URL: optionalUrl,
    // Public origin of this API, for provider callbacks
    API_PUBLIC_URL: optionalUrl,
    CORS_ORIGINS: origins,
    CORS_ORIGIN: origins, // deprecated: CORS_ORIGINS

    EVC_PLUS_API_URL: optionalUrl,
    EVC_PLUS_API_KEY: z.string().optional(),
    EVC_PLUS_MERCHANT_UUID: z.string().optional(),

    // Menu image uploads answer 503 until all three are set
    CLOUDINARY_CLOUD_NAME: z.string().regex(/^[A-Za-z0-9_-]+$/, "is not a Cloudinary cloud name").optional(),
    CLOUDINARY_API_KEY: z.string().optional(),
    CLOUDINARY_API_SECRET: z.string().optional(),
});

// Optional while developing; in production a missing one breaks emailed
// links, provider callbacks or webhook verification without any error at boot
const REQUIRED_IN_PRODUCTION = ["APP_URL", "API_PUBLIC_URL", "STRIPE_WEBHOOK_SECRET"] as const;

export class EnvError extends Error {}

export function parseEnv(source: Record<string, string | undefined>) {
    // `NAME=` in .env means unset
    const set = Object.fromEntries(Object.entries(source).filter(([, value]) => value?.trim()));

    const result = schema.safeParse(set);
    const problems = new Map<string, string>();
    for (const issue of result.error?.issues ?? []) problems.set(String(issue.path[0]), issue.message);
    if (set.NODE_ENV === "production") {
        for (const name of REQUIRED_IN_PRODUCTION) if (!set[name]) problems.set(name, "is missing");
    }
    if (!result.success || problems.size > 0) {
        throw new EnvError(
            `Invalid environment, see .env.example:\n${[...problems].map(([name, problem]) => `  ${name} ${problem}`).join("\n")}`
        );
    }

    const { CORS_ORIGIN, CORS_ORIGINS, API_PUBLIC_URL, ...rest } = result.data;
    return {
        ...rest,
        // Empty: no cross-origin access
        CORS_ORIGINS: CORS_ORIGINS ?? CORS_ORIGIN ?? [],
        API_PUBLIC_URL: (API_PUBLIC_URL ?? `http://localhost:${rest.PORT}`).replace(/\/+$/, ""),
        usesDeprecatedCorsOrigin: !CORS_ORIGINS && !!CORS_ORIGIN,
    };
}

function load() {
    try {
        return parseEnv(process.env);
    } catch (error) {
        if (!(error instanceof EnvError)) throw error;
        console.error(error.message);
        process.exit(1);
    }
}

export const env = load();

if (env.usesDeprecatedCorsOrigin) {
    console.warn("CORS_ORIGIN is deprecated: rename it to CORS_ORIGINS (comma-separated)");
}
