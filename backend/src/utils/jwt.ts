import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import { env } from "../config/env.ts";
import type { AccessTokenPayload, ClientType, PosTokenPayload, RefreshTokenPayload } from "../types/auth.types.ts";


const { ACCESS_TOKEN_SECRET, REFRESH_TOKEN_SECRET } = env;

const DAY_SECONDS = 24 * 60 * 60;

// The one refresh token lifetime: JWT exp, RefreshToken and Session expiresAt
// and the cookie's maxAge all come from here
export const REFRESH_TTL_SECONDS: Record<ClientType, number> = {
    web: 7 * DAY_SECONDS,
    native: 30 * DAY_SECONDS,
};
  
export const signAccessToken = (payload: AccessTokenPayload) => {
    return jwt.sign(payload, ACCESS_TOKEN_SECRET, {
        expiresIn: "15m",
    });
};

// Expires with its PosSession
export const signPosToken = (payload: PosTokenPayload, expiresAt: Date) => {
    return jwt.sign({ ...payload, exp: Math.floor(expiresAt.getTime() / 1000) }, ACCESS_TOKEN_SECRET);
};

// What the database stores instead of the token
export const hashRefreshToken = (token: string) => crypto.createHash("sha256").update(token).digest("hex");

export const signRefreshToken = (payload: Pick<RefreshTokenPayload, "userUuid" | "tokenVersion">, clientType: ClientType) => {
    // Whole seconds, as in the JWT, so expiresAt equals exp exactly
    const exp = Math.floor(Date.now() / 1000) + REFRESH_TTL_SECONDS[clientType];
    // jti: without it, two tokens signed in the same second are identical
    const token = jwt.sign({ ...payload, jti: crypto.randomUUID(), exp }, REFRESH_TOKEN_SECRET);
    return { token, tokenHash: hashRefreshToken(token), expiresAt: new Date(exp * 1000) };
};
  
// Signature and expiry only. To let someone in, use verifyAccess
// (auth.middleware.ts), which also checks the account and the POS session.
export const verifyAccessToken = (token: string): AccessTokenPayload | PosTokenPayload => {
    return jwt.verify(token, ACCESS_TOKEN_SECRET) as AccessTokenPayload | PosTokenPayload;
};

export const verifyRefreshToken = (token: string): RefreshTokenPayload => {
    return jwt.verify(token, REFRESH_TOKEN_SECRET) as RefreshTokenPayload;
};
