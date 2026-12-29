import crypto from "node:crypto";
import type { Request } from "express";
import type { Prisma, StoreRole, GlobalRole, RevokeReason } from "@prisma/client";
import prisma from "../../config/prisma.ts"
import { logWithContext } from "../../infrastructure/observability/Logger.ts";
import { MetricsService } from "../../infrastructure/observability/MetricsService.ts";
import { hashRefreshToken, signAccessToken, signRefreshToken, verifyRefreshToken } from "../../utils/jwt.ts";
import { FraudService } from "../security/Fraud.service.ts";
import { SessionService } from "./Session.service.ts";
import type { ClientType } from "../../types/auth.types.ts";
import { clientIp } from "../../utils/clientIp.ts";

// How long after a rotation the old token may be presented again by a client
// that never got the answer
const LOST_RESPONSE_GRACE_MS = 60 * 1000;

const UNKNOWN_DEVICE = "unknown";
const header = (req: Request, name: string) => req.get(name) || undefined;

// Asked only at sign-in; from then on the type is read from the stored token.
// Anything but "native" is web, the stricter of the two.
export function clientTypeOf(req: Request): ClientType {
  return req.get("x-client-type")?.trim().toLowerCase() === "native" ? "native" : "web";
}
 
export class TokenService { 
  static async issueTokenPair(input: {
    userUuid: string;
    tenantUuid?: string;
    role: string;
    req: Request;
    storeUuid?: string;
    clientType?: ClientType; // default: what the request says
  }) {
    const { req } = input;
 
    // Get current tokenVersion for JWT payload
    const user = await prisma.user.findUnique({
      where: { uuid: input.userUuid },
      select: { tokenVersion: true },
    });
    const tokenVersion = user?.tokenVersion ?? 1;
    const tokenFamily = crypto.randomUUID();
 
    const refreshToken = await prisma.$transaction((tx) => this.storeRefreshToken(tx, {
      userUuid: input.userUuid,
      tenantUuid: input.tenantUuid,
      storeUuid: input.storeUuid,
      tokenVersion,
      clientType: input.clientType ?? clientTypeOf(req),
      tokenFamily,
      version: 1,
      deviceFingerprint: header(req, "x-fingerprint") ?? header(req, "x-device-fingerprint") ?? UNKNOWN_DEVICE,
      deviceId: header(req, "x-device-id") ?? UNKNOWN_DEVICE,
      userAgent: header(req, "user-agent") ?? "unknown",
      req,
    }));
 
    logWithContext("info", "[Token] Token pair issued", {
      userUuid: input.userUuid,
      tokenFamily,
      version: 1,
    });
 
    return {
      accessToken: signAccessToken({
        userUuid: input.userUuid,
        tenantUuid: input.tenantUuid,
        role: input.role as StoreRole | GlobalRole,
        tokenVersion,
      }),
      refreshToken,
    };
  }

  // Signs a refresh token and stores its hash and its session. Returns the
  // token, which exists nowhere else.
  private static async storeRefreshToken(tx: Prisma.TransactionClient, input: {
    userUuid: string;
    tenantUuid?: string | null;
    storeUuid?: string;
    tokenVersion: number;
    clientType: ClientType;
    tokenFamily: string;
    version: number;
    parentTokenUuid?: string;
    deviceFingerprint: string;
    deviceId: string;
    userAgent: string;
    req: Request;
  }): Promise<string> {
    const { token, tokenHash, expiresAt } = signRefreshToken(
      { userUuid: input.userUuid, tokenVersion: input.tokenVersion },
      input.clientType
    );
 
    const row = await tx.refreshToken.create({
      data: {
        token: tokenHash,
        userUuid: input.userUuid,
        tenantUuid: input.tenantUuid,
        clientType: input.clientType,
        tokenFamily: input.tokenFamily,
        version: input.version,
        parentTokenUuid: input.parentTokenUuid,
        expiresAt,
        issuedFrom: clientIp(input.req),
        deviceFingerprint: input.deviceFingerprint,
        deviceId: input.deviceId,
        userAgent: input.userAgent,
        status: "ACTIVE",
      },
      select: { uuid: true },
    });
 
    await SessionService.create({
      userUuid: input.userUuid,
      tenantUuid: input.tenantUuid ?? undefined,
      refreshTokenUuid: row.uuid,
      storeUuid: input.storeUuid,
      expiresAt,
      req: input.req,
    }, tx);
 
    return token;
  }
 
  // Replaces a refresh token by the next one of its family. A token that was
  // already replaced is a replay and revokes the family, except when the
  // client evidently never got the answer (see lostResponse).
  static async rotate(token: string, req: Request) {
    try {
      verifyRefreshToken(token);
    } catch {
      throw new Error("INVALID_REFRESH_TOKEN");
    }
    const tokenHash = hashRefreshToken(token);
 
    const known = await prisma.refreshToken.findUnique({
      where: { token: tokenHash },
      select: { uuid: true, tokenFamily: true },
    });
    if (!known) throw new Error("TOKEN_NOT_FOUND");
 
    // A replay is returned, not thrown: throwing would undo the revocation
    const result = await prisma.$transaction(async (tx) => {
      // One rotation per family at a time. The row lock alone would let a
      // replay of an old token revoke the family just before a rotation of
      // the current one adds a token to it.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${known.tokenFamily}, 0))`;
      await tx.$queryRaw`SELECT 1 FROM "RefreshToken" WHERE "uuid" = ${known.uuid} FOR UPDATE`;
 
      const stored = await tx.refreshToken.findUnique({
        where: { uuid: known.uuid },
        include: { user: { select: { uuid: true, globalRole: true, tokenVersion: true, isBanned: true, isGloballyBanned: true } } },
      });
      if (!stored) throw new Error("TOKEN_NOT_FOUND");
      if (stored.expiresAt < new Date()) throw new Error("TOKEN_EXPIRED");
 
      const current = !stored.revoked && stored.status === "ACTIVE";
      const unseen = current ? null : await this.lostResponse(tx, stored, req);
      if (!current && !unseen) {
        await this.revokeFamily(tx, stored);
        return { replayed: stored };
      }
 
      if (stored.user.isBanned || stored.user.isGloballyBanned) throw new Error("ACCOUNT_BANNED");
      if (verifyRefreshToken(token).tokenVersion !== stored.user.tokenVersion) throw new Error("TOKEN_VERSION_MISMATCH");
 
      const now = new Date();
      const replaced = unseen ?? stored;
      const { count } = await tx.refreshToken.updateMany({
        where: { uuid: replaced.uuid, status: "ACTIVE" },
        data: {
          revoked: true,
          revokedAt: now,
          status: "REVOKED",
          revokedReason: "TOKEN_ROTATION",
          // An unseen token was never used
          ...(current && { usedCount: { increment: 1 }, lastUsedAt: now }),
        },
      });
      // Revoked by a logout or an admin in the meantime
      if (count === 0) throw new Error("TOKEN_NOT_FOUND");
      await tx.session.updateMany({
        where: { refreshTokenUuid: replaced.uuid, status: "ACTIVE" },
        data: { status: "REVOKED", revoked: true, revokedAt: now, revokedReason: "Token rotated" },
      });
 
      const refreshToken = await this.storeRefreshToken(tx, {
        userUuid: stored.userUuid,
        tenantUuid: stored.tenantUuid,
        tokenVersion: stored.user.tokenVersion,
        clientType: stored.clientType === "native" ? "native" : "web",
        tokenFamily: stored.tokenFamily,
        version: replaced.version + 1,
        parentTokenUuid: stored.uuid,
        deviceFingerprint: header(req, "x-fingerprint") ?? stored.deviceFingerprint,
        deviceId: header(req, "x-device-id") ?? stored.deviceId ?? UNKNOWN_DEVICE,
        userAgent: header(req, "user-agent") ?? stored.userAgent ?? "unknown",
        req,
      });
      return { stored, refreshToken };
    }, { maxWait: 5_000, timeout: 10_000 });
 
    if (result.replayed) {
      const { userUuid, tenantUuid, tokenFamily, version, revokedReason } = result.replayed;
      logWithContext("error", "[Token] REUSE DETECTED — family revoked", { userUuid, tokenFamily, version, revokedReason });
      MetricsService.increment("auth.token_reuse_detected", 1);
      // Only a replaced token points to a copy. One that was signed out or
      // revoked is usually a client that hasn't heard yet, and these events
      // count towards the automatic ban.
      if (revokedReason === "TOKEN_ROTATION") {
        await FraudService.recordTokenReuse({
          userUuid,
          tenantUuid,
          reason: `Refresh token reuse detected (family: ${tokenFamily}, version: ${version})`,
          ipAddress: clientIp(req),
          deviceFingerprint: header(req, "x-fingerprint"),
        });
      }
      throw new Error("TOKEN_REUSE_DETECTED");
    }
 
    const { stored, refreshToken } = result;
    logWithContext("info", "[Token] Token rotated", {
      userUuid: stored.userUuid,
      tokenFamily: stored.tokenFamily,
      oldVersion: stored.version,
    });
    MetricsService.increment("auth.token_rotated", 1);
 
    return {
      accessToken: signAccessToken({
        userUuid: stored.userUuid,
        tenantUuid: stored.tenantUuid ?? undefined,
        role: stored.user.globalRole,
        tokenVersion: stored.user.tokenVersion,
      }),
      refreshToken,
    };
  }

  // On a bad network the server can rotate and the client never hear back; it
  // then presents the old token again. That is accepted shortly after the
  // rotation, from the same device, while the replacement is still unused.
  // Returns that replacement.
  private static async lostResponse(
    tx: Prisma.TransactionClient,
    stored: { uuid: string; revokedReason: RevokeReason | null; revokedAt: Date | null; deviceId: string | null },
    req: Request
  ) {
    const deviceId = header(req, "x-device-id");
    if (
      stored.revokedReason !== "TOKEN_ROTATION" ||
      !stored.revokedAt || Date.now() - stored.revokedAt.getTime() > LOST_RESPONSE_GRACE_MS ||
      !deviceId || deviceId === UNKNOWN_DEVICE || deviceId !== stored.deviceId
    ) return null;
 
    return tx.refreshToken.findFirst({
      where: { parentTokenUuid: stored.uuid, status: "ACTIVE", usedCount: 0 },
      select: { uuid: true, version: true },
    });
  }

  private static async revokeFamily(tx: Prisma.TransactionClient, stored: { uuid: string; tokenFamily: string }) {
    const now = new Date();
    await tx.refreshToken.update({
      where: { uuid: stored.uuid },
      data: { reused: true, reusedAt: now },
    });
    // The rest of the family keeps the reason and time it was revoked with
    await tx.refreshToken.updateMany({
      where: { tokenFamily: stored.tokenFamily, status: "ACTIVE" },
      data: { revoked: true, revokedAt: now, status: "REVOKED", revokedBy: "SYSTEM", revokedReason: "TOKEN_REUSE_DETECTED" },
    });
    await tx.session.updateMany({
      where: { refreshToken: { tokenFamily: stored.tokenFamily }, status: "ACTIVE" },
      data: { status: "REVOKED", revoked: true, revokedAt: now, revokedReason: "Token reuse detected — possible theft" },
    });
  }
 
  // REVOKE TOKEN (logout)
  static async revoke(token: string, reason: RevokeReason = "USER_LOGOUT") {
    const storedToken = await prisma.refreshToken.findUnique({
      where: { token: hashRefreshToken(token) },
    });
 
    if (!storedToken) return;
 
    await prisma.refreshToken.update({
      where: { uuid: storedToken.uuid },
      data: {
        revoked: true,
        revokedAt: new Date(),
        status: "REVOKED",
        revokedReason: reason,
      },
    });
 
    // Revoke associated session
    await prisma.session.updateMany({
      where: {
        refreshTokenUuid: storedToken.uuid,
        status: "ACTIVE",
      },
      data: {
        status: "REVOKED",
        revoked: true,
        revokedAt: new Date(),
        revokedReason: reason,
      },
    });
  }
 
  // REVOKE ALL USER TOKENS (password change, account compromise)
  static async revokeAllForUser(userUuid: string, reason: RevokeReason = "ADMIN_REVOKE") {
    await prisma.refreshToken.updateMany({
      where: { userUuid, status: "ACTIVE" },
      data: {
        revoked: true,
        revokedAt: new Date(),
        status: "REVOKED",
        revokedReason: reason,
      },
    });
 
    await prisma.session.updateMany({
      where: { userUuid, status: "ACTIVE" },
      data: {
        status: "REVOKED",
        revoked: true,
        revokedAt: new Date(),
        revokedReason: reason,
      },
    });
 
    logWithContext("info", "[Token] All tokens revoked for user", {
      userUuid,
      reason,
    });
  }
 
  static async invalidateAllTokens(userUuid: string) {
    // Increment tokenVersion — invalidates all JWTs containing old version
    await prisma.user.update({
      where: { uuid: userUuid },
      data: { tokenVersion: { increment: 1 } },
    });
 
    // Also explicitly revoke all tokens and sessions
    await this.revokeAllForUser(userUuid, "ADMIN_REVOKE");
 
    logWithContext("info", "[Token] All tokens invalidated via version bump", {
      userUuid,
    });
 
    MetricsService.increment("auth.tokens_invalidated_all", 1);
  }

  static async revokeTokenFamily(tokenFamily: string, reason: RevokeReason) {
    await prisma.refreshToken.updateMany({
      where: { tokenFamily, status: "ACTIVE" },
      data: {
        status: "REVOKED",
        revoked: true,
        revokedAt: new Date(),
        revokedBy: "SYSTEM",
        revokedReason: reason,
      },
    });
 
    const tokens = await prisma.refreshToken.findMany({
      where: { tokenFamily },
      select: { uuid: true },
    });
 
    await prisma.session.updateMany({
      where: {
        refreshTokenUuid: { in: tokens.map((t) => t.uuid) },
        status: "ACTIVE",
      },
      data: {
        status: "REVOKED",
        revoked: true,
        revokedAt: new Date(),
        revokedBy: "SYSTEM",
        revokedReason: reason,
      },
    });
 
    logWithContext("warn", "[Token] Token family revoked", { tokenFamily, reason });
  }
}
