import crypto from "node:crypto";
import bcrypt from "bcrypt";
import prisma from "../../config/prisma.ts"
import { logWithContext } from "../../infrastructure/observability/Logger.ts";
import { MetricsService } from "../../infrastructure/observability/MetricsService.ts";
import { generateOtp, hashOtp, otpExpiry, compareOtp } from "./otp.service.ts";
import { SMSService } from "../notification/Sms.service.ts";
import { EmailService } from "../notification/Email.service.ts";
import { FraudService } from "../security/Fraud.service.ts";
import { TokenService } from "./Token.service.ts";
import { verifyPassword } from "./passwordHash.ts";
import { DeviceTrustService } from "../security/DeviceTrust.service.ts";
import { TwoFactorService } from "./TwoFactor.service.ts";
import { redis } from "../../lib/redis.ts";
import { AppError } from "../../utils/AppError.ts";
import { hitRateLimitWindow } from "../../lib/rateLimitWindow.ts";
import { SessionRiskService } from "../security/SessionRisk.service.ts";

const TEMP_TOKEN_TTL_SECONDS = 300;
const MAX_2FA_ATTEMPTS = 5;

// As in AuthRateLimit.middleware.ts, whose counters are gone while Redis is
// down. Wide per address: a shop's staff share one.
const LOGIN_CODE_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_CODES_PER_PHONE = 5;
const MAX_LOGIN_CODES_PER_IP = 60;

const PASSWORD_COST = 12;
// Compared against when there is no password to check, so that the answer
// takes as long as a wrong password does
const NO_PASSWORD_HASH = bcrypt.hashSync(crypto.randomUUID(), PASSWORD_COST);

export class AuthService {
 
  static async requestSignupOtp(input: {
    phoneNumber: string;
    method?: "SMS" | "EMAIL";
    email?: string;
  }) {
    const existingUser = await prisma.user.findUnique({
      where: { phoneNumber: input.phoneNumber },
    });
 
    if (existingUser?.isVerified) {
      throw new Error("PHONE_ALREADY_REGISTERED");
    }
 
    const otp = generateOtp();
    const hashedOtp = await hashOtp(otp);
 
    if (existingUser) {
      await prisma.user.update({
        where: { phoneNumber: input.phoneNumber },
        data: {
          otpCode: hashedOtp,
          otpExpiresAt: otpExpiry(),
          otpAttempts: 0,
          otpMethod: input.method || "SMS",
        },
      });
    } else {
      await prisma.user.create({
        data: {
          phoneNumber: input.phoneNumber,
          email: input.email?.toLowerCase(),
          firstName: "",
          lastName: "",
          otpCode: hashedOtp,
          otpExpiresAt: otpExpiry(),
          otpMethod: input.method || "SMS",
          globalRole: "CUSTOMER",
          isVerified: false,
        },
      });
    }
 
    // Send OTP via chosen method
    if (input.method === "EMAIL" && input.email) {
      await EmailService.send({
        to: input.email,
        subject: "Your Verification Code",
        template: "otp-verification",
        data: { otp, expiresIn: "5 minutes" },
      });
    } else {
      await SMSService.send({
        to: input.phoneNumber,
        message: `Your verification code is: ${otp}. Valid for 5 minutes.`,
      });
    }
 
    logWithContext("info", "[Auth] Signup OTP sent", {
      phoneNumber: input.phoneNumber,
      method: input.method || "SMS",
    });
    MetricsService.increment("auth.signup_otp.sent", 1);
 
    return { success: true };
  }
 
  static async verifySignup(input: {
    phoneNumber: string;
    code: string;
    name?: string;
    email?: string;
    firstName?: string;
    lastName?: string;
    req: any;
  }) {
    const user = await prisma.user.findUnique({
      where: { phoneNumber: input.phoneNumber },
    });
 
    if (!user) throw new Error("OTP_NOT_REQUESTED");
    if (user.isVerified) throw new Error("PHONE_ALREADY_REGISTERED");
 
    if (user.otpAttempts >= 5) {
      await FraudService.recordLoginBruteForce({
        userUuid: user.uuid,
        tenantUuid: null,
        ipAddress: input.req.ip || "unknown",
        attemptUuid: "signup",
      });
      throw new Error("TOO_MANY_ATTEMPTS");
    }
 
    if (!user.otpExpiresAt || user.otpExpiresAt < new Date()) {
      throw new Error("OTP_EXPIRED");
    }
 
    const valid = await compareOtp(input.code, user.otpCode!);
    if (!valid) {
      await prisma.user.update({
        where: { phoneNumber: input.phoneNumber },
        data: { otpAttempts: { increment: 1 } },
      });
      throw new Error("INVALID_OTP");
    }
 
    // Mark user as verified
    const verifiedUser = await prisma.user.update({
      where: { phoneNumber: input.phoneNumber },
      data: {
        name: input.name
          || `${input.firstName ?? ""} ${input.lastName ?? ""}`.trim()
          || undefined,
        firstName: input.firstName ?? "",
        lastName: input.lastName ?? "",
        email: input.email?.toLowerCase(),
        isVerified: true,
        phoneVerified: true,
        otpCode: null,
        otpExpiresAt: null,
        otpAttempts: 0,
        lastLoginAt: new Date(),
        lastLoginIp: input.req.ip,
      },
      select: { uuid: true, phoneNumber: true, email: true, name: true, globalRole: true },
    });
 
    // Issue tokens
    const tokens = await TokenService.issueTokenPair({
      userUuid: verifiedUser.uuid,
      role: verifiedUser.globalRole,
      req: input.req,
    });
 
    // Trust this device (first device after signup)
    await DeviceTrustService.trustDevice({
      userUuid: verifiedUser.uuid,
      deviceFingerprint:
        (input.req.headers["x-fingerprint"] as string) ||
        (input.req.headers["x-device-fingerprint"] as string),
      deviceId: (input.req.headers["x-device-id"] as string) || "unknown",
      ipAddress: input.req.ip || "unknown",
      req: input.req,
    });
 
    logWithContext("info", "[Auth] Signup verified", { userUuid: verifiedUser.uuid });
    MetricsService.increment("auth.signup.success", 1);
 
    return {
      user: {
        uuid: verifiedUser.uuid,
        phoneNumber: verifiedUser.phoneNumber,
        email: verifiedUser.email,
        name: verifiedUser.name,
        role: verifiedUser.globalRole,
      },
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
    };
  }
 
  static async requestLoginOtp(input: {
    phoneNumber: string;
    ipAddress: string;
    userAgent?: string;
    deviceFingerprint?: string;
  }) {
    const user = await prisma.user.findUnique({
      where: { phoneNumber: input.phoneNumber },
    });
 
    if (!user || !user.isVerified) throw new Error("USER_NOT_FOUND");
    if (user.isBanned || user.isGloballyBanned) throw new Error("ACCOUNT_BANNED");
    if (user.lockedUntil && user.lockedUntil > new Date()) throw new Error("ACCOUNT_LOCKED");
 
    const createdAt = { gte: new Date(Date.now() - LOGIN_CODE_WINDOW_MS) };
    const [forPhone, fromAddress] = await Promise.all([
      prisma.loginAttempt.count({ where: { phoneNumber: input.phoneNumber, createdAt } }),
      prisma.loginAttempt.count({ where: { ipAddress: input.ipAddress, createdAt } }),
    ]);
    if (forPhone >= MAX_LOGIN_CODES_PER_PHONE || fromAddress >= MAX_LOGIN_CODES_PER_IP) {
      throw new Error("RATE_LIMIT_EXCEEDED");
    }
 
    const otp = generateOtp();
    const hashedOtp = await hashOtp(otp);
 
    const attempt = await prisma.loginAttempt.create({
      data: {
        phoneNumber: input.phoneNumber,
        otpCode: hashedOtp,
        expiresAt: otpExpiry(),
        ipAddress: input.ipAddress,
        userAgent: input.userAgent,
        deviceFingerprint: input.deviceFingerprint,
      },
    });
 
    await SMSService.send({
      to: input.phoneNumber,
      message: `Your login code is: ${otp}. Valid for 5 minutes.`,
    });
 
    logWithContext("info", "[Auth] Login OTP sent", { attemptUuid: attempt.uuid });
    MetricsService.increment("auth.login_otp.sent", 1);
 
    return { attemptUuid: attempt.uuid, message: "OTP sent" };
  }
 
  // The OTP is the only way in: a device fingerprint is whatever the client
  // sends, so it never replaces the code
  static async verifyLoginOtp(input: {
    attemptUuid?: string;
    code?: string;
    req: any;
  }) {
    if (!input.attemptUuid || !input.code) throw new Error("ATTEMPT_AND_CODE_REQUIRED");
 
    const attempt = await prisma.loginAttempt.findUnique({
      where: { uuid: input.attemptUuid },
    });
 
    if (!attempt || attempt.used) throw new Error("INVALID_ATTEMPT");
    if (attempt.attempts >= 5) throw new Error("TOO_MANY_ATTEMPTS");
    if (attempt.expiresAt < new Date()) throw new Error("OTP_EXPIRED");
 
    const valid = await compareOtp(input.code, attempt.otpCode);
    if (!valid) {
      const updated = await prisma.loginAttempt.update({
        where: { uuid: attempt.uuid },
        data: { attempts: { increment: 1 } },
      });
 
      if (updated.attempts >= 5) {
        const targetUser = await prisma.user.findUnique({
          where: { phoneNumber: attempt.phoneNumber },
        });
        if (targetUser) {
          await FraudService.recordLoginBruteForce({
            userUuid: targetUser.uuid,
            tenantUuid: null,
            ipAddress: input.req.ip || "unknown",
            attemptUuid: attempt.uuid,
          });
        }
      }
      throw new Error("INVALID_OTP");
    }
 
    // Conditional update: of two requests with the same code, one claims it
    const claimed = await prisma.loginAttempt.updateMany({
      where: { uuid: attempt.uuid, used: false },
      data: { used: true, usedAt: new Date(), success: true },
    });
    if (claimed.count === 0) throw new Error("INVALID_ATTEMPT");
 
    const user = await prisma.user.findUnique({
      where: { phoneNumber: attempt.phoneNumber },
    });
 
    if (!user) throw new Error("USER_NOT_FOUND");
    if (user.isBanned || user.isGloballyBanned) throw new Error("ACCOUNT_BANNED");
    if (user.lockedUntil && user.lockedUntil > new Date()) throw new Error("ACCOUNT_LOCKED");
 
    const requires2FA = await TwoFactorService.isRequired(user.uuid);
    if (requires2FA) {
      return {
        requires2FA: true as const,
        tempToken: await this.createTempToken(user.uuid, "2FA_PENDING"),
        user: { uuid: user.uuid, name: user.name },
      };
    }
 
    return this.completeLogin(user, input.req);
  }
 
  // For anyone with a password: owners, staff and platform admins. Staff who
  // were added by a manager never verified their phone, so that isn't asked.
  static async loginWithPassword(input: {
    email?: string;
    phoneNumber?: string;
    password: string;
    req: any;
  }) {
    // One identifier, never built from a missing value: Prisma ignores
    // undefined filters. The rate limit counts by the same one.
    const where = input.email
      ? { email: input.email.toLowerCase() }
      : input.phoneNumber
        ? { phoneNumber: input.phoneNumber }
        : null;
    const user = where && await prisma.user.findUnique({ where });
    const passwordField = user?.passwordHash || user?.password;
 
    // Unknown account, or one without a password: the same answer, in the
    // same time, as a wrong password
    if (!user || !passwordField) {
      await verifyPassword(input.password, NO_PASSWORD_HASH);
      throw new Error("INVALID_CREDENTIALS");
    }
    if (user.isBanned || user.isGloballyBanned) throw new Error("ACCOUNT_BANNED");
    if (user.lockedUntil && user.lockedUntil > new Date()) throw new Error("ACCOUNT_LOCKED");
 
    const { valid, needsRehash } = await verifyPassword(input.password, passwordField);
    if (!valid) {
      const updated = await prisma.user.update({
        where: { uuid: user.uuid },
        data: { failedLoginAttempts: { increment: 1 } },
      });
 
      // Lock after 5 failed attempts (30 min)
      if (updated.failedLoginAttempts >= 5) {
        await prisma.user.update({
          where: { uuid: user.uuid },
          data: { lockedUntil: new Date(Date.now() + 30 * 60 * 1000) },
        });
      }
 
      throw new Error("INVALID_CREDENTIALS");
    }
 
    if (needsRehash) {
      // Only if the hash is still the one just checked: a password changed
      // meanwhile must win
      await prisma.user.updateMany({
        where: { uuid: user.uuid, passwordHash: user.passwordHash, password: user.password },
        data: { passwordHash: await bcrypt.hash(input.password, PASSWORD_COST), password: null },
      });
    }
 
    const requires2FA = await TwoFactorService.isRequired(user.uuid);
    if (requires2FA) {
      return {
        requires2FA: true as const,
        tempToken: await this.createTempToken(user.uuid, "2FA_PENDING"),
        user: { uuid: user.uuid, name: user.name },
      };
    }
 
    return this.completeLogin(user, input.req);
  }
 
  // A first password. Changing one goes through /auth/password/change, which
  // asks for the current one. Other sessions go on: no credential was replaced.
  static async setPassword(userUuid: string, newPassword: string) {
    const passwordHash = await bcrypt.hash(newPassword, PASSWORD_COST);
    // Conditional, so of two requests at once only one sets it
    const { count } = await prisma.user.updateMany({
      where: { uuid: userUuid, passwordHash: null, password: null },
      data: { passwordHash, passwordChangedAt: new Date() },
    });
    if (count === 0) throw new AppError(409, "PASSWORD_ALREADY_SET", "This account already has a password");
    logWithContext("info", "[Auth] First password set", { userUuid });
  }

  // The account, its active memberships and the stores it can open in each.
  // Clients choose their first screen from this.
  static async getAccount(userUuid: string) {
    const account = await prisma.user.findUnique({
      where: { uuid: userUuid },
      select: {
        uuid: true, phoneNumber: true, email: true, name: true, firstName: true, lastName: true,
        globalRole: true, isVerified: true, emailVerified: true, createdAt: true,
        admin2FA: { select: { enabled: true } },
        tenantUsers: {
          where: { isActive: true },
          orderBy: { createdAt: "asc" },
          select: {
            uuid: true, role: true,
            tenant: { select: { uuid: true, name: true, slug: true, status: true, ownerUuid: true } },
          },
        },
      },
    });
    if (!account) return null;
 
    // As resolveRoles has it: owners and tenant admins are ADMIN at every
    // store, everyone else has the role they were given at theirs
    const { admin2FA, tenantUsers, ...user } = account;
    const memberships = tenantUsers.map(({ tenant: { ownerUuid, ...tenant }, ...membership }) => {
      const isOwner = ownerUuid === user.uuid;
      return { ...membership, isOwner, tenant, allStores: isOwner || membership.role === "TENANT_ADMIN" };
    });
    const tenantUuids = (allStores: boolean) => memberships.filter((m) => m.allStores === allStores).map((m) => m.tenant.uuid);
    const store = { uuid: true, name: true, timezone: true, tenantUuid: true };
    const [everyStore, assigned] = await Promise.all([
      prisma.store.findMany({
        where: { tenantUuid: { in: tenantUuids(true) }, deletedAt: null },
        select: store,
        orderBy: { name: "asc" },
      }),
      prisma.userStore.findMany({
        where: { userUuid: user.uuid, isActive: true, tenantUuid: { in: tenantUuids(false) }, store: { deletedAt: null } },
        select: { role: true, store: { select: store } },
        orderBy: [{ isPrimary: "desc" }, { store: { name: "asc" } }],
      }),
    ]);
    const stores = [
      ...everyStore.map((s) => ({ ...s, role: "ADMIN" as const })),
      ...assigned.map((a) => ({ ...a.store, role: a.role })),
    ];
 
    return {
      ...user,
      has2FA: admin2FA?.enabled ?? false,
      tenantUsers: memberships.map(({ allStores: _, ...membership }) => ({
        ...membership,
        stores: stores
          .filter((s) => s.tenantUuid === membership.tenant.uuid)
          .map(({ uuid, name, role, timezone }) => ({ uuid, name, role, timezone })),
      })),
    };
  }
 
  static async verify2FA(input: {
    tempToken: string;
    code: string;
    isBackupCode?: boolean;
    req: any;
  }) {
    const pending = await this.validateTempToken(input.tempToken, "2FA_PENDING");
    if (!pending) throw new Error("INVALID_TEMP_TOKEN");
 
    // Counted before the check, so parallel guesses can't get past the limit.
    // Per temp token, not per IP: an attacker can change address.
    const tempTokenKey = `auth:temp:${input.tempToken}`;
    const { count: attempt } = await hitRateLimitWindow(
      `auth:temp:attempts:${input.tempToken}`,
      TEMP_TOKEN_TTL_SECONDS * 1000
    );
    if (attempt > MAX_2FA_ATTEMPTS) {
      await redis.del(tempTokenKey);
      throw new Error("INVALID_TEMP_TOKEN");
    }
 
    try {
      await TwoFactorService.verifyToken({
        userUuid: pending.userUuid,
        token: input.code,
        isBackupCode: input.isBackupCode,
      });
    } catch (error) {
      if (attempt >= MAX_2FA_ATTEMPTS) await redis.del(tempTokenKey);
      throw error;
    }
 
    const user = await prisma.user.findUnique({
      where: { uuid: pending.userUuid },
    });
    if (!user) throw new Error("USER_NOT_FOUND");
 
    // DEL reports how many keys it removed: of two requests with the right
    // code, only one gets to complete the login
    if ((await redis.del(tempTokenKey)) !== 1) throw new Error("INVALID_TEMP_TOKEN");
 
    return this.completeLogin(user, input.req);
  }
 
  private static async completeLogin(user: any, req: any) {
    await prisma.user.update({
      where: { uuid: user.uuid },
      data: {
        lastLoginAt: new Date(),
        lastLoginIp: req.ip,
        failedLoginAttempts: 0,
        lockedUntil: null,
      },
    });
 
    // Get tenant context
    const tenantUser = await prisma.tenantUser.findFirst({
      where: { userUuid: user.uuid, isActive: true },
      select: { tenantUuid: true },
    });
 
    const tokens = await TokenService.issueTokenPair({
      userUuid: user.uuid,
      tenantUuid: tenantUser?.tenantUuid,
      role: user.globalRole,
      req,
    });
 
    // Trust device
    const fingerprint =
      (req.headers["x-fingerprint"] as string) ||
      (req.headers["x-device-fingerprint"] as string);
 
    if (fingerprint) {
      await DeviceTrustService.trustDevice({
        userUuid: user.uuid,
        deviceFingerprint: fingerprint,
        deviceId: (req.headers["x-device-id"] as string) || "unknown",
        ipAddress: req.ip || "unknown",
        req,
      });
    }
 
    // Session risk analysis (async — don't block login)
    SessionRiskService.analyze({
      userUuid: user.uuid,
      tenantUuid: tenantUser?.tenantUuid || "SYSTEM",
      req,
    }).catch((err: any) => {
      logWithContext("error", "[Auth] Risk analysis failed", { error: err.message });
    });
 
    MetricsService.increment("auth.login.success", 1, { role: user.globalRole });
 
    return {
      user: {
        uuid: user.uuid,
        phoneNumber: user.phoneNumber,
        email: user.email,
        name: user.name,
        role: user.globalRole,
      },
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      requires2FA: false as const,
    };
  }
 
  private static async createTempToken(userUuid: string, purpose: string): Promise<string> {
    const token = crypto.randomBytes(32).toString("hex");
    // Upstash: redis.set with { ex: seconds }
    await redis.set(`auth:temp:${token}`, JSON.stringify({ userUuid, purpose }), { ex: TEMP_TOKEN_TTL_SECONDS });
    return token;
  }
 
  private static async validateTempToken(
    token: string,
    expectedPurpose: string
  ): Promise<{ userUuid: string } | null> {
    const data = await redis.get(`auth:temp:${token}`);
    if (!data) return null;
    // Upstash returns parsed JSON for objects, raw string for strings
    const parsed = typeof data === "string" ? JSON.parse(data) : data;
    if (parsed.purpose !== expectedPurpose) return null;
    return parsed;
  }
}