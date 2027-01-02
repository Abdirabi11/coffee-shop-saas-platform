const ROLES: Record<string, string> = {
    ADMIN: "Store admin", MANAGER: "Manager", STORE_MANAGER: "Store manager", SHIFT_SUPERVISOR: "Shift supervisor",
    CASHIER: "Cashier", BARISTA: "Barista", KITCHEN_STAFF: "Kitchen staff", STAFF: "Staff",
    TENANT_ADMIN: "Business admin", REGIONAL_MANAGER: "Regional manager",
};
export const roleLabel = (role: string) => ROLES[role] ?? role;
export const roleOptions = (roles: string[]) => roles.map((role) => [role, roleLabel(role)] as const);

const STATUSES: Record<string, string> = { ACTIVE: "Active", ON_LEAVE: "On leave", SUSPENDED: "Suspended", TERMINATED: "Left" };
export const statusLabel = (status: string | null) => STATUSES[status ?? "ACTIVE"] ?? status ?? "";

// Here the phone number or email is someone else's, not the reader's
export const ABOUT_THEM = {
    PHONE_ALREADY_REGISTERED: "There's already an account with this phone number. Whoever it belongs to can join by email invitation instead.",
    USER_ALREADY_MEMBER: "Someone with this email already belongs to this business.",
};
