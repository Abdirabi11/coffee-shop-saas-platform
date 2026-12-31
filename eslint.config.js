import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import { defineConfig, globalIgnores } from "eslint/config";
import globals from "globals";
import tseslint from "typescript-eslint";

const USE_CLIENT = "All traffic goes through @coffee-shop/api-client (docs/plan/RULES.md F1).";

// Every enabled rule of a config, as a warning
function asWarnings(configs) {
    return configs.map((config) => ({
        ...config,
        rules: Object.fromEntries(
            Object.entries(config.rules ?? {}).map(([name, setting]) => {
                const [level, ...options] = [setting].flat();
                return [name, level === "off" || level === 0 ? "off" : ["warn", ...options]];
            })
        ),
    }));
}

const recommended = [js.configs.recommended, ...tseslint.configs.recommended];

export default defineConfig(
    globalIgnores(["**/dist/", "**/node_modules/", "**/.expo/", "**/coverage/", "backend/docs/", "docs/", "**/.history/"]),

    // Older than the linter: warnings only, so nobody mass-reformats it
    {
        files: ["backend/**/*.{ts,mts,js,mjs}"],
        extends: asWarnings(recommended),
        languageOptions: { globals: globals.node },
        linterOptions: { reportUnusedDisableDirectives: "warn" },
    },

    {
        files: ["apps/**/*.{ts,tsx,js,jsx}", "packages/**/*.{ts,tsx}", "*.js"],
        extends: recommended,
    },
    {
        files: ["apps/**/*.{ts,tsx,js,jsx}", "packages/api-client/src/react/**/*.{ts,tsx}"],
        extends: [reactHooks.configs.flat.recommended],
    },
    {
        files: ["apps/**/*.{ts,tsx,js,jsx}"],
        rules: {
            "no-restricted-globals": ["error", ...["fetch", "XMLHttpRequest"].map((name) => ({ name, message: USE_CLIENT }))],
            "no-restricted-properties": [
                "error",
                ...["window", "globalThis", "self", "global"].flatMap((object) =>
                    ["fetch", "XMLHttpRequest"].map((property) => ({ object, property, message: USE_CLIENT }))
                ),
            ],
            "no-restricted-imports": [
                "error",
                { paths: [{ name: "axios", message: USE_CLIENT }], patterns: [{ group: ["axios/*"], message: USE_CLIENT }] },
            ],
        },
    }
);
