import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The browser tests run an API of their own
const API = process.env.API_ORIGIN ?? "http://localhost:5004";

export default defineConfig({
    plugins: [react(), tailwindcss()],
    // The same alias as in tsconfig.json; shadcn components are written with it
    resolve: { tsconfigPaths: true },
    server: {
        port: 5173,
        strictPort: true, // the API's CORS_ORIGINS names this port
        // One origin, as in production behind Caddy
        proxy: {
            "/api": API,
            "/socket.io": { target: API, ws: true },
        },
    },
});
