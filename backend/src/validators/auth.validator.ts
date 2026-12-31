import { z } from "zod";

// Every field is a plain string, so a Prisma operator object such as
// { "contains": "" } never reaches a query
const phoneNumber = z.string().regex(/^\+?[1-9]\d{1,14}$/, "Invalid phone number format");
const otpCode = z.string().length(6, "OTP must be 6 digits");

export const requestSignupOtpSchema = z.object({
    phoneNumber,
    method: z.enum(["SMS", "EMAIL"]).optional(),
    email: z.string().email().optional(),
});

export const verifySignupSchema = z.object({
    phoneNumber,
    code: otpCode,
    name: z.string().min(2).max(100).optional(),
    firstName: z.string().max(100).optional(),
    lastName: z.string().max(100).optional(),
    email: z.string().email().optional(),
});

export const requestLoginOtpSchema = z.object({ phoneNumber });

// Both optional here: AuthService answers ATTEMPT_AND_CODE_REQUIRED when one
// is missing
export const verifyLoginOtpSchema = z.object({
    attemptUuid: z.string().uuid().optional(),
    code: otpCode.optional(),
});

export const loginWithPasswordSchema = z
    .object({
        email: z.string().email().optional(),
        phoneNumber: phoneNumber.optional(),
        password: z.string().min(1).max(1000),
    })
    .refine((data) => data.email || data.phoneNumber, { message: "email or phoneNumber is required" });

export const verify2FASchema = z.object({
    tempToken: z.string().min(1).max(200),
    code: z.string().min(1).max(20), // TOTP or backup code
    isBackupCode: z.boolean().optional(),
});

const newPassword = z.string().min(8, "Password must be at least 8 characters").max(1000);

export const setPasswordSchema = z.object({ newPassword });

export const changePasswordSchema = z.object({
    currentPassword: z.string().min(1).max(1000),
    newPassword,
});

export const forgotPasswordSchema = z.object({
    email: z.string().email().max(254),
});

// Password length is checked by PasswordResetService (PASSWORD_TOO_WEAK)
export const resetPasswordSchema = z.object({
    token: z.string().min(1).max(200),
    newPassword: z.string().min(1).max(1000),
});

export const refreshTokenSchema = z.object({
    refreshToken: z.string().min(1).max(4096).optional(), // Optional because it can come from cookie
});
