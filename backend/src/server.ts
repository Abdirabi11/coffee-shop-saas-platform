// First: checks the environment before any other module reads it
import { env } from "./config/env.ts";
import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import helmet from "helmet";
import { createServer } from "http";
import authRoutes from "./routes/auth/auth.routes.ts"
import tenantRoutes from "./routes/tenant/tenant.routes.ts"
import invitationRoutes from "./routes/tenant/invitation.routes.ts";
import storeRoutes from "./routes/store/store.routes.ts"
import menuRoutes from "./routes/menu/menu.routes.ts"
import menuAdminRoutes from "./routes/menu/menuAdmin.routes.ts";
import inventoryRoutes from "./routes/inventory/inventory.routes.ts";
import staffRoutes from "./routes/staff/staff.routes.ts";
import orderRoutes from "./routes/order/order.routes.ts"
import kitchenRoutes from "./routes/kitchen/kitchen.routes.ts";
import posRoutes from "./routes/pos/pos.routes.ts";
import paymentRoutes from "./routes/payment/Payment.routes.ts";
import cashierPaymentRoutes from "./routes/payment/CashierPayment.routes.ts";
import financialRoutes from "./routes/payment/Financial.routes.ts";
import storeDashboardRoutes from "./routes/dashboards/store.routes.ts";
import tenantDashboardRoutes from "./routes/dashboards/tenant.routes.ts";
import staffDashboardRoutes from "./routes/dashboards/staff.routes.ts";
import superAdminDashboardRoutes from "./routes/dashboards/superadmin.routes.ts";
import platformAdminRoutes from "./routes/superAdmin/superAdmin.routes.ts";
import superAdminAnalyticsRoutes from "./routes/superAdmin/superAdminAnalytics.routes.ts";
import securityRoutes from "./routes/auth/security.routes.ts";
import planRoutes from "./routes/billing/plan.routes.ts";
import subscriptionRoutes from "./routes/billing/subscription.routes.ts";
import metricsRoutes from "./routes/metrics/metrics.routes.ts";
import publicCategoryRoutes from "./routes/public/category.routes.ts";
import { startScheduler } from "./jobs/scheduler.ts"
import { MetricsService } from "./infrastructure/observability/MetricsService.ts";
import { compressionMiddleware } from "./middlewares/compression.middleware.ts";
import { errorEnvelope } from "./middlewares/errorEnvelope.middleware.ts";
import { securityHeadersMiddleware } from "./middlewares/securityHeaders.middleware.ts";
import { requestIdMiddleware } from "./middlewares/requestId.middleware.ts";
import { traceContext } from "./middlewares/traceContext.ts";
import { responseTimeMiddleware } from "./middlewares/responseTime.middleware.ts";
import { rawBodyParser } from "./middlewares/rawBodyParser.middleware.ts";
import { sanitizeInput } from "./middlewares/sanitization.middleware.ts";
import { maintenanceGuard } from "./middlewares/maintainence.ts";
import { deviceFingerprintMiddleware } from "./middlewares/deviceFingerprint.middleware.ts";
import { notFoundHandler, errorHandler } from "./middlewares/errorHandler.middleware.ts";
import webhookRoutes from "./routes/webhooks/webhook.routes.ts";
import webhookAdminRoutes from "./routes/webhooks/webhookAdmin.routes.ts";
import { DashboardSocket } from "./websockets/DashboardSocket.ts";
import { registerEventHandlers } from "./events/registerEvents.ts";
import { trustProxyHops } from "./utils/clientIp.ts";
import healthRoutes from "./routes/health/health.routes.ts";
import { installShutdownHandlers } from "./shutdown.ts";



const app = express();
const PORT = env.PORT;

// Number of reverse proxies in front of the app, so req.ip is the real
// client (see utils/clientIp.ts). Default 0, no proxy: the TCP peer, with
// X-Forwarded-For ignored. Behind Nginx or a load balancer set
// TRUST_PROXY_HOPS=1. Never `true`: that trusts a client-supplied
// X-Forwarded-For and lets callers pick their own rate-limit bucket.
const TRUST_PROXY_HOPS = trustProxyHops();
app.set("trust proxy", TRUST_PROXY_HOPS);
console.log(`🌐 trust proxy: ${TRUST_PROXY_HOPS} hop(s)`);

// First, so every error below it gets the envelope, and with it the request
// id, body-parser errors included
app.use(errorEnvelope);
app.use(requestIdMiddleware);

app.use(helmet());
app.use(securityHeadersMiddleware);

// The only CORS middleware. Socket.IO uses the same origins.
app.use(cors({
  origin: env.CORS_ORIGINS,
  credentials: true,
  maxAge: 86400,
  // docs/plan/ARCHITECTURE.md §5.1
  allowedHeaders: [
    "Content-Type",
    "Authorization",
    "x-tenant-uuid",
    "x-tenant-id", // /api/public/categories, until it takes x-tenant-uuid
    "x-client-type",
    "x-device-id",
    "x-fingerprint",
    "Idempotency-Key",
    "x-terminal-uuid",
    "x-terminal-secret",
    "x-request-id",
  ],
  exposedHeaders: ["ETag", "Retry-After", "X-RateLimit-Limit", "X-RateLimit-Remaining", "X-Request-Id", "Date"],
}));

app.use(compressionMiddleware);

// Before the maintenance guard: during maintenance the process is still
// healthy, and a failing probe would get it restarted
app.use("/api/health", healthRoutes);

// Stripe requires the exact, unparsed request bytes to verify its signature.
// This must run BEFORE the global JSON body parser below — once express.json()
// consumes the stream for this path, the raw bytes are gone for good.
app.use("/api/payments/webhooks/stripe", rawBodyParser);
// EVC Plus signs the raw body too (HMAC over the exact bytes)
app.use("/api/payments/webhooks/evc", rawBodyParser);

app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));
app.use(cookieParser());

app.use(traceContext);
app.use(responseTimeMiddleware);

app.use(sanitizeInput);

app.use(maintenanceGuard);
 
app.use(deviceFingerprintMiddleware);

// Event listeners: see events/registerEvents.ts for what is (and isn't) on
registerEventHandlers();

app.use("/api", authRoutes);
app.use("/api/store", storeRoutes);
app.use("/api/tenant", tenantRoutes);
app.use("/api/invitations", invitationRoutes);
app.use("/api/menu", menuRoutes);
app.use("/api/admin/menu", menuAdminRoutes);
app.use("/api/inventory", inventoryRoutes);
app.use("/api/staff", staffRoutes);
app.use("/api/order", orderRoutes);
app.use("/api/kitchen", kitchenRoutes);
app.use("/api/pos", posRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/cashier", cashierPaymentRoutes);
app.use("/api/financial", financialRoutes);
app.use("/api/dashboards/store", storeDashboardRoutes);
app.use("/api/dashboards/tenant", tenantDashboardRoutes);
app.use("/api/dashboards/staff", staffDashboardRoutes);
app.use("/api/admin/dashboard", superAdminDashboardRoutes);
app.use("/api/admin/analytics", superAdminAnalyticsRoutes);
app.use("/api/admin/platform", platformAdminRoutes); // maintenance, flags, suspend/ban
app.use("/api/webhooks", webhookRoutes);
app.use("/api/admin/webhooks", webhookAdminRoutes);
app.use("/api", securityRoutes); // /api/security/*
app.use("/api", metricsRoutes); // /api/metrics
app.use("/api/plans", planRoutes);
app.use("/api/subscriptions", subscriptionRoutes);

// PUBLIC ROUTES (no auth; tenant from the x-tenant-id header). The customer
// menu itself is public under /api/menu.
app.use("/api/public/categories", publicCategoryRoutes);

// app.use("/api/admin", adminRoutes);
// app.use("/api/product", productRoutes);

//UNMATCHED ROUTES
app.use(notFoundHandler);

//ERROR HANDLER (must be registered last)
app.use(errorHandler);


if (env.RUN_JOBS) startScheduler();
else console.log("⏸️  Scheduled jobs are off in this process (RUN_JOBS=false)");
MetricsService.initialize();
 
const httpServer = createServer(app);
const dashboardSocket = new DashboardSocket(httpServer);
installShutdownHandlers(httpServer, dashboardSocket);
 
httpServer.listen(PORT, () => {
  console.log(`☕ Coffee API running on port ${PORT}`);
  console.log(`🔌 WebSocket ready`);
  if (env.RUN_JOBS) console.log(`🕒 Cron scheduler active`);
});
