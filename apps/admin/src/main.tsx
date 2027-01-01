import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { createAdminApi } from "@/app/admin-api";
import { routes } from "@/app/routes";
import { AdminProvider } from "@/app/session";
import { captureLinkToken } from "@/lib/link-token";
import "./index.css";

captureLinkToken();
const api = createAdminApi();
void api.start(); // once per page load, not per render

const router = createBrowserRouter(routes);
createRoot(document.getElementById("root") as HTMLElement).render(
    <StrictMode>
        <AdminProvider api={api}>
            <RouterProvider router={router} />
        </AdminProvider>
    </StrictMode>,
);
