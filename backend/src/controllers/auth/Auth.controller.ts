import type { Request, Response } from "express";
import type { ZodError } from "zod";
import prisma from "../../config/prisma.ts"
import { logWithContext } from "../../infrastructure/observability/Logger.ts";
import { AuthService } from "../../services/auth/Auth.service.ts";
import { SessionService } from "../../services/auth/Session.service.ts";
import { TokenService, clientTypeOf } from "../../services/auth/Token.service.ts";
import { BiometricAuthService } from "../../services/auth/BiometricAuth.service.ts";
import { SocialAuthService } from "../../services/auth/SocialAuth.service.ts";
import { TwoFactorService } from "../../services/auth/TwoFactor.service.ts";
import { PasswordResetService } from "../../services/auth/PasswordReset.service.ts";
import { EmailVerificationService } from "../../services/auth/EmailVerification.service.ts";
import { verifyPassword } from "../../services/auth/passwordHash.ts";
import { forgotPasswordSchema, resetPasswordSchema } from "../../validators/auth.validator.ts";
import { REFRESH_TTL_SECONDS } from "../../utils/jwt.ts";
import type { ClientType } from "../../types/auth.types.ts";

 
// ── Error handler ────────────────────────────────────────────────────────────
 
const AUTH_ERRORS: Record<string, { status: number }> = {
    // Auth
    PHONE_ALREADY_REGISTERED: { status: 409 },
    EMAIL_ALREADY_IN_USE:     { status: 409 },
    USER_NOT_FOUND:           { status: 404 },
    USER_OR_EMAIL_NOT_FOUND:  { status: 404 },
    ACCOUNT_BANNED:           { status: 403 },
    ACCOUNT_LOCKED:           { status: 403 },
    RATE_LIMIT_EXCEEDED:      { status: 429 },
    TOO_MANY_ATTEMPTS:        { status: 429 },
    OTP_NOT_REQUESTED:        { status: 400 },
    OTP_EXPIRED:              { status: 400 },
    INVALID_OTP:              { status: 400 },
    INVALID_ATTEMPT:          { status: 400 },
    ATTEMPT_AND_CODE_REQUIRED: { status: 400 },
    INVALID_CREDENTIALS:      { status: 401 },
    INVALID_GOOGLE_TOKEN:     { status: 401 },
    INVALID_APPLE_TOKEN:      { status: 401 },
    INVALID_BIOMETRIC_TOKEN:  { status: 401 },
    INVALID_TEMP_TOKEN:       { status: 401 },
    INVALID_2FA_TOKEN:        { status: 401 },
    INVALID_2FA_CODE:         { status: 400 },
    TOKEN_REUSE_DETECTED:     { status: 401 },
    TOKEN_EXPIRED:            { status: 401 },
    TOKEN_NOT_FOUND:          { status: 401 },
    INVALID_REFRESH_TOKEN:    { status: 401 },
    TOKEN_VERSION_MISMATCH:   { status: 401 },
    NO_PASSWORD_SET:          { status: 400 },
    // Email verification
    EMAIL_ALREADY_VERIFIED:   { status: 400 },
    INVALID_OR_EXPIRED_TOKEN: { status: 400 },
    // Password reset
    RESET_TOKEN_EXPIRED:      { status: 400 },
    INVALID_RESET_TOKEN:      { status: 400 },
    PASSWORD_TOO_WEAK:        { status: 400 },
    // 2FA
    TWO_FA_ALREADY_ENABLED:   { status: 400 },
    TWO_FA_NOT_SETUP:         { status: 400 },
};
const authErrorStatus = (error: any) => AUTH_ERRORS[error.message]?.status ?? 500;

function handleAuthError(error: any, res: Response, context: string) {
    const status = authErrorStatus(error);
    if (status < 500) {
        return res.status(status).json({ success: false, error: error.message });
    }
    
    logWithContext("error", `[AuthCtrl] ${context}`, { error: error.message });
    return res.status(500).json({ success: false, error: "INTERNAL_ERROR" });
}
 
// Same shape as validateZod
function validationError(res: Response, error: ZodError) {
    return res.status(400).json({
        success: false,
        error: "VALIDATION_ERROR",
        message: "Invalid request data",
        details: error.issues.map((issue) => ({ field: issue.path.join("."), message: issue.message })),
    });
}

const REFRESH_COOKIE = "refreshToken";
// Only the auth routes ever need it
const refreshCookieOptions = {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/api/auth",
} as const;

// Browsers keep a cookie per path: until P1.2 it was set on "/"
const clearOldRefreshCookie = (res: Response) => res.clearCookie(REFRESH_COOKIE, { ...refreshCookieOptions, path: "/" });

function clearRefreshCookies(res: Response) {
    res.clearCookie(REFRESH_COOKIE, refreshCookieOptions);
    clearOldRefreshCookie(res);
}

// The only place a refresh token leaves the server: for web in the cookie and
// never in the body, where page scripts could read it; for native in the body
// and no cookie
function sendTokens(
    res: Response,
    tokens: { accessToken: string; refreshToken: string },
    clientType: ClientType,
    { status = 200, body = {} }: { status?: number; body?: Record<string, unknown> } = {}
) {
    const { accessToken, refreshToken } = tokens;
    if (clientType === "native") {
        return res.status(status).json({ success: true, ...body, accessToken, refreshToken });
    }
    res.cookie(REFRESH_COOKIE, refreshToken, { ...refreshCookieOptions, maxAge: REFRESH_TTL_SECONDS.web * 1000 });
    clearOldRefreshCookie(res);
    return res.status(status).json({ success: true, ...body, accessToken });
}

// The social and biometric services return the whole User row
const publicUser = (user: { uuid: string; phoneNumber: string | null; email: string | null; name: string | null; globalRole: string }) => ({
    uuid: user.uuid,
    phoneNumber: user.phoneNumber,
    email: user.email,
    name: user.name,
    role: user.globalRole,
});

export class AuthController {
    // ── AUTH FLOWS ──────────────────────────────────────────────────────────────
    
    // POST /auth/signup/request-otp
    static async requestSignupOtp(req: Request, res: Response) {
        try {
            const { phoneNumber, method, email } = req.body;
            await AuthService.requestSignupOtp({ phoneNumber, method, email });
            return res.status(200).json({ success: true, message: "OTP sent" });
        } catch (e: any) { return handleAuthError(e, res, "requestSignupOtp"); }
    }
    
    // POST /auth/signup/verify
    static async verifySignup(req: Request, res: Response) {
        try {
            const { phoneNumber, code, name, firstName, lastName, email } = req.body;
            const result = await AuthService.verifySignup({ phoneNumber, code, name, firstName, lastName, email, req });
            return sendTokens(res, result, clientTypeOf(req), { status: 201, body: { user: result.user } });
        } catch (e: any) { return handleAuthError(e, res, "verifySignup"); }
    }
    
    // POST /auth/login/request-otp
    static async requestLoginOtp(req: Request, res: Response) {
        try {
            const { phoneNumber } = req.body;
            const result = await AuthService.requestLoginOtp({
                phoneNumber,
                ipAddress: req.ip || "unknown",
                userAgent: req.headers["user-agent"],
                deviceFingerprint: (req.headers["x-fingerprint"] || req.headers["x-device-fingerprint"]) as string,
            });
        
            return res.status(200).json({
                success: true,
                attemptUuid: result.attemptUuid,
                message: result.message,
            });
        } catch (e: any) { return handleAuthError(e, res, "requestLoginOtp"); }
    }
    
    // POST /auth/login/verify
    static async verifyLoginOtp(req: Request, res: Response) {
        try {
            const { attemptUuid, code } = req.body;
            const result = await AuthService.verifyLoginOtp({ attemptUuid, code, req });
        
            if (result.requires2FA) {
                return res.status(200).json({ success: true, requires2FA: true, tempToken: result.tempToken, user: result.user });
            }
        
            return sendTokens(res, result, clientTypeOf(req), { body: { user: result.user } });
        } catch (e: any) { return handleAuthError(e, res, "verifyLoginOtp"); }
    }
    
    // POST /auth/login/password (Admin/SuperAdmin only)
    static async loginWithPassword(req: Request, res: Response) {
        try {
            const { email, phoneNumber, password } = req.body;
            const result = await AuthService.loginWithPassword({ email, phoneNumber, password, req });
        
            if (result.requires2FA) {
                return res.status(200).json({ success: true, requires2FA: true, tempToken: result.tempToken, user: result.user });
            }
        
            return sendTokens(res, result, clientTypeOf(req), { body: { user: result.user } });
        } catch (e: any) { return handleAuthError(e, res, "loginWithPassword"); }
    }
    
    // POST /auth/login/biometric
    static async loginWithBiometric(req: Request, res: Response) {
        try {
            const { deviceId, biometricToken } = req.body;
            if (!deviceId || !biometricToken) return res.status(400).json({ success: false, error: "DEVICE_AND_TOKEN_REQUIRED" });
            const result = await BiometricAuthService.authenticate({ deviceId, biometricToken, req });
            return sendTokens(res, result, clientTypeOf(req), { body: { user: publicUser(result.user) } });
        } catch (e: any) { return handleAuthError(e, res, "biometric login"); }
    }
    
    // POST /auth/login/google
    static async loginWithGoogle(req: Request, res: Response) {
        try {
            const { idToken } = req.body;
            if (!idToken) return res.status(400).json({ success: false, error: "ID_TOKEN_REQUIRED" });
            const result = await SocialAuthService.authenticateWithGoogle({ idToken, req });
            return sendTokens(res, result, clientTypeOf(req), {
                status: result.isNewUser ? 201 : 200,
                body: { user: publicUser(result.user), isNewUser: result.isNewUser },
            });
        } catch (e: any) { return handleAuthError(e, res, "Google login"); }
    }
    
    // POST /auth/login/apple
    static async loginWithApple(req: Request, res: Response) {
        try {
            const { identityToken, authorizationCode, user } = req.body;
            if (!identityToken) return res.status(400).json({ success: false, error: "TOKEN_REQUIRED" });
            const result = await SocialAuthService.authenticateWithApple({ identityToken, authorizationCode, user, req });
            return sendTokens(res, result, clientTypeOf(req), {
                status: result.isNewUser ? 201 : 200,
                body: { user: publicUser(result.user), isNewUser: result.isNewUser },
            });
        } catch (e: any) { return handleAuthError(e, res, "Apple login"); }
    }
    
    // ── TOKEN MANAGEMENT ───────────────────────────────────────────────────────
    
    // POST /auth/token/rotate
    // The new token goes back the way the old one came: body to body, cookie
    // to cookie, whatever x-client-type says
    static async rotateToken(req: Request, res: Response) {
        const bodyToken: string | undefined = req.body.refreshToken;
        const cookieToken: string | undefined = req.cookies?.[REFRESH_COOKIE];
        try {
            if (bodyToken) return sendTokens(res, await TokenService.rotate(bodyToken, req), "native");

            if (!cookieToken) return res.status(400).json({ success: false, error: "REFRESH_TOKEN_REQUIRED" });
            // A custom header forces a CORS preflight, so another site can't
            // send this with the user's cookie
            if (!req.get("x-client-type")) return res.status(400).json({ success: false, error: "CLIENT_TYPE_REQUIRED" });
            return sendTokens(res, await TokenService.rotate(cookieToken, req), "web");
        } catch (e: any) {
            // Only when the token is refused: after a server error it still works
            if (!bodyToken && authErrorStatus(e) < 500) clearRefreshCookies(res);
            return handleAuthError(e, res, "token rotation");
        }
    }
    
    // POST /auth/logout
    static async logout(req: Request, res: Response) {
        const bodyToken: string | undefined = req.body.refreshToken;
        const cookieToken: string | undefined = req.cookies?.[REFRESH_COOKIE];
        try {
            if (bodyToken) await SessionService.logoutByToken(bodyToken);
            if (cookieToken) await SessionService.logoutByToken(cookieToken);
        } catch (e: any) {
            // The client is signed out either way, but the token may still work
            logWithContext("error", "[AuthCtrl] logout", { error: e.message });
        }
        if (cookieToken || !bodyToken) clearRefreshCookies(res);
        return res.status(200).json({ success: true, message: "Logged out" });
    }
    
    // POST /auth/logout/all
    static async logoutAll(req: Request, res: Response) {
        try {
            const user = req.user;
            if (!user) return res.status(401).json({ success: false, error: "UNAUTHORIZED" });
            await TokenService.revokeAllForUser(user.userUuid, "USER_LOGOUT");
            clearRefreshCookies(res);
            return res.status(200).json({ success: true, message: "All sessions revoked" });
        } catch (e: any) { return res.status(500).json({ success: false, error: "LOGOUT_FAILED" }); }
    }
    
    // GET /auth/sessions
    static async listSessions(req: Request, res: Response) {
        try {
            const user = req.user;
            if (!user) return res.status(401).json({ success: false, error: "UNAUTHORIZED" });
            const sessions = await SessionService.listActive(user.userUuid);
            return res.status(200).json({ success: true, data: sessions });
        } catch { return res.status(500).json({ success: false, error: "FETCH_FAILED" }); }
    }
    
    // POST /auth/sessions/:uuid/revoke
    static async revokeSession(req: Request, res: Response) {
        try {
            const user = req.user;
            if (!user) return res.status(401).json({ success: false, error: "UNAUTHORIZED" });
            const session = await prisma.session.findFirst({ where: { uuid: req.params.uuid, userUuid: user.userUuid } });
            if (!session) return res.status(404).json({ success: false, error: "SESSION_NOT_FOUND" });
            await SessionService.revokeSession({ sessionUuid: session.uuid, revokedBy: user.userUuid, reason: "USER_REVOKE" });
            return res.status(200).json({ success: true, message: "Session revoked" });
        } catch { return res.status(500).json({ success: false, error: "REVOKE_FAILED" }); }
    }
    
    // ── EMAIL VERIFICATION (from EmailVerification.controller.ts) ──────────────

    // POST /auth/email/send-verification
    static async sendEmailVerification(req: Request, res: Response) {
        try {
            const user = req.user;
            if (!user) return res.status(401).json({ success: false, error: "UNAUTHORIZED" });
            await EmailVerificationService.sendVerificationEmail(user.userUuid);
            return res.status(200).json({ success: true, message: "Verification email sent" });
        } catch (e: any) { return handleAuthError(e, res, "sendEmailVerification"); }
    }
    
    // GET /auth/email/verify
    static async verifyEmail(req: Request, res: Response) {
        try {
            const { token } = req.query;
            if (!token) return res.status(400).json({ success: false, error: "TOKEN_REQUIRED" });
            const result = await EmailVerificationService.verifyEmail(token as string);
            return res.status(200).json({ success: true, message: "Email verified", user: result.user });
        } catch (e: any) { return handleAuthError(e, res, "verifyEmail"); }
    }
    
    // POST /auth/email/resend
    static async resendEmailVerification(req: Request, res: Response) {
        try {
            const user = req.user;
            if (!user) return res.status(401).json({ success: false, error: "UNAUTHORIZED" });
            await EmailVerificationService.resendVerificationEmail(user.userUuid);
            return res.status(200).json({ success: true, message: "Verification email resent" });
        } catch (e: any) { return handleAuthError(e, res, "resendEmailVerification"); }
    }
    
    // ── PASSWORD ───────────────────────────────────────────────────────────────
    // POST /auth/password/change
    static async changePassword(req: Request, res: Response) {
        try {
            const user = req.user;
            if (!user) return res.status(401).json({ success: false, error: "UNAUTHORIZED" });
            const { currentPassword, newPassword } = req.body;
        
            const dbUser = await prisma.user.findUnique({ where: { uuid: user.userUuid }, select: { passwordHash: true, password: true } });
            const passField = dbUser?.passwordHash || dbUser?.password;
            if (!passField) return res.status(400).json({ success: false, error: "NO_PASSWORD_SET" });
        
            const bcrypt = await import("bcryptjs");
            if (!(await verifyPassword(currentPassword, passField)).valid) return res.status(401).json({ success: false, error: "INVALID_CURRENT_PASSWORD" });
    
            await prisma.user.update({
                where: { uuid: user.userUuid },
                data: {
                    passwordHash: await bcrypt.hash(newPassword, 12),
                    failedLoginAttempts: 0,
                    lockedUntil: null,
                    passwordChangedAt: new Date(),
                    tokenVersion: { increment: 1 },
                },
            });
            await TokenService.revokeAllForUser(user.userUuid, "PASSWORD_CHANGED");
        
            // A browser session stays one, whatever x-client-type says
            const clientType = req.cookies?.[REFRESH_COOKIE] ? "web" : clientTypeOf(req);
            const tokens = await TokenService.issueTokenPair({ userUuid: user.userUuid, tenantUuid: user.tenantUuid, role: user.role, req, clientType });
            return sendTokens(res, tokens, clientType, { body: { message: "Password changed" } });
        } catch (e: any) { return handleAuthError(e, res, "changePassword"); }
    }
    
    // POST /auth/password/forgot
    static async forgotPassword(req: Request, res: Response) {
        try {
            const parsed = forgotPasswordSchema.safeParse(req.body);
            if (!parsed.success) return validationError(res, parsed.error);
            await PasswordResetService.requestReset({ email: parsed.data.email, method: "EMAIL" });
            // Always return success to prevent email enumeration
            return res.status(200).json({ success: true, message: "If the email exists, a reset link has been sent" });
        } catch (e: any) { return handleAuthError(e, res, "forgotPassword"); }
    }
    
    // POST /auth/password/reset
    static async resetPassword(req: Request, res: Response) {
        try {
            const parsed = resetPasswordSchema.safeParse(req.body);
            if (!parsed.success) return validationError(res, parsed.error);
            await PasswordResetService.resetPassword(parsed.data);
            return res.status(200).json({ success: true, message: "Password reset. Please login." });
        } catch (e: any) { return handleAuthError(e, res, "resetPassword"); }
    }
    
    // ── 2FA SETUP ──────────────────────────────────────────────────────────────
    // POST /auth/2fa/setup
    static async setup2FA(req: Request, res: Response) {
        try {
            const user = req.user;
            if (!user) return res.status(401).json({ success: false, error: "UNAUTHORIZED" });
            const result = await TwoFactorService.setup(user.userUuid);
            return res.status(200).json({ success: true, data: result });
        } catch (e: any) { return handleAuthError(e, res, "setup2FA"); }
    }

      // POST /auth/2fa/enable
    static async enable2FA(req: Request, res: Response) {
        try {
            const user = req.user;
            if (!user) return res.status(401).json({ success: false, error: "UNAUTHORIZED" });
            const { code } = req.body;
            if (!code) return res.status(400).json({ success: false, error: "CODE_REQUIRED" });
            await TwoFactorService.verifySetup({ userUuid: user.userUuid, token: code });
            // Backup codes are only ever shown once, from /auth/2fa/setup — verifySetup
            // enables 2FA against the already-stored (hashed) codes and cannot re-supply them.
            return res.status(200).json({ success: true, message: "2FA enabled" });
        } catch (e: any) { return handleAuthError(e, res, "enable2FA"); }
    }

     // POST /auth/login/2fa
    static async verify2FA(req: Request, res: Response) {
        try {
            const { tempToken, code, isBackupCode } = req.body;
            const result = await AuthService.verify2FA({ tempToken, code, isBackupCode, req });
            return sendTokens(res, result, clientTypeOf(req), { body: { user: result.user } });
        } catch (e: any) { return handleAuthError(e, res, "verify2FA"); }
    }
    
    // ── PROFILE ────────────────────────────────────────────────────────────────
    // GET /auth/me
    static async me(req: Request, res: Response) {
        try {
            const user = req.user;
            if (!user) return res.status(401).json({ success: false, error: "UNAUTHORIZED" });
        
            const dbUser = await prisma.user.findUnique({
                where: { uuid: user.userUuid },
                select: {
                    uuid: true, phoneNumber: true, email: true, name: true, firstName: true, lastName: true,
                    globalRole: true, isVerified: true, emailVerified: true, createdAt: true,
                    admin2FA: { select: { enabled: true } },
                    tenantUsers: {
                        where: { isActive: true },
                        include: {
                            tenant: { select: { uuid: true, name: true, slug: true } },
                        },
                    },
                },
            });
    
            if (!dbUser) return res.status(404).json({ success: false, error: "USER_NOT_FOUND" });
        
            return res.status(200).json({
                success: true,
                data: {
                    ...dbUser,
                    has2FA: dbUser.admin2FA?.enabled ?? false,
                    admin2FA: undefined,
                },
            });
        } catch { return res.status(500).json({ success: false, error: "FETCH_FAILED" }); }
    }
}
 