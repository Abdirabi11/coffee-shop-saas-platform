// Enums here match backend/prisma/schema.prisma: scripts/check-prisma-enums.ts

export const GlobalRole = {
    SUPER_ADMIN: "SUPER_ADMIN",
    PLATFORM_MANAGER: "PLATFORM_MANAGER",
    ADMIN: "ADMIN",
    USER: "USER",
    CUSTOMER: "CUSTOMER",
} as const;
export type GlobalRole = (typeof GlobalRole)[keyof typeof GlobalRole];

export const TenantRole = {
    TENANT_ADMIN: "TENANT_ADMIN",
    REGIONAL_MANAGER: "REGIONAL_MANAGER",
    STAFF: "STAFF",
} as const;
export type TenantRole = (typeof TenantRole)[keyof typeof TenantRole];

// Whether the business itself may work; only ACTIVE ones can
export const TenantStatus = {
    ACTIVE: "ACTIVE",
    EXPIRED: "EXPIRED",
    REVOKED: "REVOKED",
    REUSED: "REUSED",
    SUSPENDED: "SUSPENDED",
} as const;
export type TenantStatus = (typeof TenantStatus)[keyof typeof TenantStatus];

export const StoreRole = {
    ADMIN: "ADMIN",
    MANAGER: "MANAGER",
    STORE_MANAGER: "STORE_MANAGER",
    SHIFT_SUPERVISOR: "SHIFT_SUPERVISOR",
    CASHIER: "CASHIER",
    BARISTA: "BARISTA",
    KITCHEN_STAFF: "KITCHEN_STAFF",
    STAFF: "STAFF",
} as const;
export type StoreRole = (typeof StoreRole)[keyof typeof StoreRole];
