import type { StoreRole } from "@prisma/client";

// Store roles that run a cash drawer. A Record, so a new StoreRole has to be
// classified here before the code compiles.
const RUNS_DRAWER: Record<StoreRole, boolean> = {
    ADMIN: true,
    MANAGER: true,
    STORE_MANAGER: true,
    SHIFT_SUPERVISOR: true,
    CASHIER: true,
    BARISTA: false,
    KITCHEN_STAFF: false,
    STAFF: false,
};

// The drawer flags a UserStore starts with for a role. Set them wherever an
// assignment is created or its role changes: the columns default to false,
// and CashDrawerService refuses to open a drawer without canOpenDrawer.
export function posFlagsForRole(role: StoreRole) {
    const runsDrawer = RUNS_DRAWER[role];
    return { canOpenDrawer: runsDrawer, canCloseDrawer: runsDrawer };
}
