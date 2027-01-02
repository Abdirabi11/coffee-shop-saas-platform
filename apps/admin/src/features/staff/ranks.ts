import type { schemas } from "@coffee-shop/api-client";
import { StoreRole } from "@coffee-shop/shared-types";
import { isBusinessAdmin } from "@/app/access";

// Who may change whom, as in backend/src/domain/auth/roleHierarchy.ts. Only for
// what to offer; the server decides (docs/plan/RULES.md F10).

type Membership = schemas.Membership;

const STORE_RANK: Record<string, number> = { STAFF: 1, BARISTA: 1, KITCHEN_STAFF: 1, CASHIER: 1, SHIFT_SUPERVISOR: 2, MANAGER: 3, STORE_MANAGER: 3, ADMIN: 4 };
const TENANT_RANK: Record<string, number> = { STAFF: 0, REGIONAL_MANAGER: 1, TENANT_ADMIN: 2 };

const tenantRank = ({ isOwner, role }: Membership) => (isOwner ? 3 : TENANT_RANK[role] ?? 0);
const rankAt = (me: Membership, storeUuid: string) =>
    isBusinessAdmin(me) ? 5 : STORE_RANK[me.stores.find(({ uuid }) => uuid === storeUuid)?.role ?? ""] ?? 0;

// Below your own. Store manager is the same as manager by another name, so
// only whoever has it already sees it.
export const rolesToGive = (me: Membership, storeUuid: string, current?: string) =>
    Object.values(StoreRole).filter((role) => STORE_RANK[role]! < rankAt(me, storeUuid) && (role !== "STORE_MANAGER" || role === current));

export type Person = Pick<schemas.StaffProfile, "uuid" | "member" | "stores">;

// Their role and till access at one store
export function canChangeAt(me: Membership, myUuid: string, person: Person, storeUuid: string) {
    const theirs = person.stores.find(({ store }) => store.uuid === storeUuid);
    const overall = TENANT_RANK[person.member?.role ?? ""] ?? Infinity;
    return person.uuid !== myUuid && !!theirs
        && (overall < 2 || overall < tenantRank(me))
        && (STORE_RANK[theirs.role] ?? Infinity) < rankAt(me, storeUuid);
}

// What holds everywhere: their PIN, their pay, and ending their work
export function canChangeEverywhere(me: Membership, myUuid: string, person: Person) {
    if (person.uuid === myUuid || !person.member) return false;
    const overall = TENANT_RANK[person.member.role] ?? Infinity;
    if (overall > 0) return overall < tenantRank(me);
    if (person.stores.length === 0) return isBusinessAdmin(me);
    return person.stores.every(({ role, store }) => (STORE_RANK[role] ?? Infinity) < rankAt(me, store.uuid));
}
