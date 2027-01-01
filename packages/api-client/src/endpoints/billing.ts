import { z } from "zod";
import { defineEndpoint } from "../http/client.ts";
import * as s from "../schemas/billing.ts";

export const plans = {
    list: defineEndpoint({ method: "GET", path: "/api/plans", scope: "public", query: z.object({ isPublic: z.literal(true) }), response: s.plans }),
};

export const subscriptions = {
    current: defineEndpoint({ method: "GET", path: "/api/subscriptions/current", scope: "tenant", response: s.subscription }),
    // Takes no payment. 409 SUBSCRIPTION_EXISTS while one is in force
    create: defineEndpoint({ method: "POST", path: "/api/subscriptions", scope: "tenant", body: s.createSubscriptionBody, response: s.subscription }),
};
