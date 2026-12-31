import { registerInventoryEventHandlers } from "./inventory.handlers.ts";
import { registerDashboardCacheHandlers } from "./dashboardCache.handlers.ts";
import { registerReceiptHandlers } from "./receipt.handlers.ts";

// Single place where event listeners are switched on at startup. Only
// listeners that have been reviewed against the current order/payment flow
// belong here.
//
// Don't add a PAYMENT_CONFIRMED / PAYMENT_FAILED listener that moves the order
// or commits stock: PaymentService already does both inside its transaction.
let registered = false;

export function registerEventHandlers() {
    if (registered) return; // EventBus.on appends; registering twice doubles every side effect
    registered = true;

    registerInventoryEventHandlers();
    // Only bumps dashboard cache versions
    registerDashboardCacheHandlers();
    // Queues one receipt email per completed payment (outbox, not inline)
    registerReceiptHandlers();
}
