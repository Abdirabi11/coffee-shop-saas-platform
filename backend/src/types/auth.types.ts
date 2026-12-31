import type { StoreRole, GlobalRole } from "@prisma/client";

export type Role = "CUSTOMER" | "STAFF" | "ADMIN";

export interface JwtPayload {
  userUuid: string;
  role: Role;
};

export interface AccessTokenPayload {
  userUuid: string;
  // StoreRole for store-scoped staff, GlobalRole (includes "SUPER_ADMIN") for platform-level users
  role: StoreRole | GlobalRole;
  tenantUuid?: string;
  storeUuid?: string;
  tokenVersion: number; 
};

// A cashier unlocked on a terminal by PIN. No refresh token: it lives as long
// as its PosSession. Only the store role at storeUuid applies.
export interface PosTokenPayload {
  userUuid: string;
  tenantUuid: string;
  storeUuid: string;
  terminalUuid: string;
  posSessionUuid: string;
  scope: "pos";
  tokenVersion: number;
};

export interface RefreshTokenPayload {
  userUuid: string;
  tokenVersion: number;
  jti: string;
};

// How a client holds its refresh token: "web" in an HttpOnly cookie, "native"
// in the app's own secure storage
export type ClientType = "web" | "native";

export interface AuthRequest extends Request {
  user?: {
    userUuid: string;
    role: string;
    tenantUuid?: string;
    storeUuid?: string;
    tokenVersion: number;
  };
}
