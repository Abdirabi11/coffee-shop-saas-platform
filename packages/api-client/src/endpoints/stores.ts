import { defineEndpoint } from "../http/client.ts";
import { zDone } from "../schemas/common.ts";
import * as s from "../schemas/store.ts";

export const stores = {
    list: defineEndpoint({ method: "GET", path: "/api/store", scope: "tenant", response: s.storeList }), // tenant-level roles only
    get: defineEndpoint({ method: "GET", path: "/api/store/:storeUuid", scope: "tenant", response: s.storeDetail }),
    create: defineEndpoint({ method: "POST", path: "/api/store", scope: "tenant", body: s.createStoreBody, response: s.savedStore }),
    update: defineEndpoint({ method: "PATCH", path: "/api/store/:storeUuid", scope: "tenant", body: s.updateStoreBody, response: s.savedStore }),
    setPricing: defineEndpoint({ method: "PATCH", path: "/api/store/:storeUuid/pricing", scope: "tenant", body: s.pricingBody, response: s.pricing }),
    // 409 STORE_HAS_OPEN_WORK while a drawer, order or time entry is open
    deactivate: defineEndpoint({ method: "POST", path: "/api/store/:storeUuid/deactivate", scope: "tenant", body: s.deactivateBody, response: s.storeStatus }),
    reactivate: defineEndpoint({ method: "POST", path: "/api/store/:storeUuid/reactivate", scope: "tenant", response: s.storeStatus }),

    hours: defineEndpoint({ method: "GET", path: "/api/store/:storeUuid/hours", scope: "tenant", response: s.storeHours }),
    setHours: defineEndpoint({ method: "PUT", path: "/api/store/:storeUuid/hours/bulk", scope: "tenant", body: s.setHoursBody, response: s.storeHours }),
    openStatus: defineEndpoint({ method: "GET", path: "/api/store/:storeUuid/hours/status", scope: "tenant", response: s.openStatus }),
    exceptions: defineEndpoint({ method: "GET", path: "/api/store/:storeUuid/hours/exceptions", scope: "tenant", response: s.hourExceptions }),
    addException: defineEndpoint({ method: "POST", path: "/api/store/:storeUuid/hours/exceptions", scope: "tenant", body: s.addExceptionBody, response: s.hourException }),
    removeException: defineEndpoint({ method: "DELETE", path: "/api/store/:storeUuid/hours/exceptions/:exceptionUuid", scope: "tenant", response: zDone }),
};
