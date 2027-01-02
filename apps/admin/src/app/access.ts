import type { schemas } from "@coffee-shop/api-client";

type Account = Pick<schemas.Me, "globalRole" | "memberships">;
type Membership = schemas.Membership;

// For what to show; the server decides what is allowed (docs/plan/RULES.md F10)

// Sees the business as a whole
export const isTenantWide = ({ isOwner, role }: Membership) => isOwner || role === "TENANT_ADMIN" || role === "REGIONAL_MANAGER";

// Runs all of it. Regional managers see the business, but have no say in who
// works there beyond the stores they are assigned to.
export const isBusinessAdmin = ({ isOwner, role }: Membership) => isOwner || role === "TENANT_ADMIN";

// Cashiers, baristas and kitchen staff work in the POS app
const OFFICE_ROLES = ["ADMIN", "MANAGER", "STORE_MANAGER", "SHIFT_SUPERVISOR"];
export const officeStores = ({ stores }: Membership) => stores.filter(({ role }) => OFFICE_ROLES.includes(role));

// Reading a store's details (GET /api/store/:storeUuid) needs more than a supervisor
export const canReadStore = (membership: Membership, storeUuid: string) =>
    isTenantWide(membership) || membership.stores.some(({ uuid, role }) => uuid === storeUuid && role !== "SHIFT_SUPERVISOR" && OFFICE_ROLES.includes(role));

// Refunds, the order list and the like: a manager at that very store. Owners
// and tenant admins are listed as ADMIN at each.
export const canManageStore = ({ stores }: Membership, storeUuid: string) =>
    stores.some(({ uuid, role }) => uuid === storeUuid && ["ADMIN", "MANAGER", "STORE_MANAGER"].includes(role));

export const findMembership = ({ memberships }: Pick<Account, "memberships">, tenantUuid: string | null) =>
    memberships.find(({ tenant }) => tenant.uuid === tenantUuid);

// The business to work in: the one selected, the last one used, or the only one
export function pickTenant(account: Account, selected: string | null, last: string | null): string | null {
    const only = account.memberships.length === 1 ? account.memberships[0] : undefined;
    return (findMembership(account, selected) ?? findMembership(account, last) ?? only)?.tenant.uuid ?? null;
}

// The first page after signing in or switching business
export function startPath(account: Account, tenantUuid: string | null, lastStore: string | null): string {
    if (account.globalRole === "SUPER_ADMIN") return "/platform";
    if (account.memberships.length === 0) return "/onboarding";
    const membership = findMembership(account, tenantUuid);
    if (!membership) return "/select-business";
    if (isTenantWide(membership)) return "/overview";
    const stores = officeStores(membership);
    const store = stores.find(({ uuid }) => uuid === lastStore) ?? stores[0];
    return store ? `/s/${store.uuid}` : "/use-pos";
}
