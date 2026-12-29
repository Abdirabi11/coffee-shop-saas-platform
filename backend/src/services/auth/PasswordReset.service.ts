import bcrypt from "bcrypt";
import crypto from "crypto";
import prisma from "../../config/prisma.ts"
import { logWithContext } from "../../infrastructure/observability/Logger.ts";
import { SMSService } from "../notification/Sms.service.ts";
import { EmailService } from "../notification/Email.service.ts";

export class PasswordResetService{
    static async requestReset(input: {
        phoneNumber?: string;
        email?: string;
        method: "EMAIL" | "SMS";
    }) {
        try {
            // Exactly the identifier given. Prisma ignores undefined filters,
            // so one must never be built from a missing value.
            const where = input.email
                ? { email: input.email.toLowerCase() }
                : input.phoneNumber
                    ? { phoneNumber: input.phoneNumber }
                    : null;
            if (!where) throw new Error("IDENTIFIER_REQUIRED");

            const user = await prisma.user.findUnique({ where });

            // Same answer for an unknown and a banned account
            if (!user || user.isBanned || user.isGloballyBanned) {
                return { success: true };
            };

            // Generate reset token
            const resetToken = crypto.randomBytes(32).toString("hex");
            const hashedToken = crypto
                .createHash("sha256")
                .update(resetToken)
                .digest("hex");

            // Store token
            await prisma.user.update({
                where: { uuid: user.uuid },
                data: {
                    resetToken: hashedToken,
                    resetTokenExpiry: new Date(Date.now() + 60 * 60 * 1000), // 1 hour
                },
            });

            // Send reset link/code
            if (input.method === "EMAIL" && user.email) {
                const resetLink = `${process.env.APP_URL}/reset-password?token=${resetToken}`;
                
                // Not awaited: waiting for SMTP would make the answer slower
                // for real accounts than unknown ones. send() never throws.
                void EmailService.send({
                    to: user.email,
                    subject: "Reset Your Password",
                    template: "password-reset",
                    data: {
                        resetLink,
                        expiresIn: "1 hour",
                    },
                });
            } else if (input.method === "SMS" && user.phoneNumber) {
                // Send 6-digit code via SMS
                const resetCode = Math.floor(100000 + Math.random() * 900000).toString();
                const hashedCode = await bcrypt.hash(resetCode, 10);

                await prisma.user.update({
                    where: { uuid: user.uuid },
                    data: {
                        resetToken: hashedCode,
                        resetTokenExpiry: new Date(Date.now() + 15 * 60 * 1000), // 15 minutes
                    },
                });

                await SMSService.send({
                    to: user.phoneNumber,
                    message: `Your password reset code is: ${resetCode}. Valid for 15 minutes.`,
                });
            };

            logWithContext("info", "[PasswordReset] Reset requested", {
                userUuid: user.uuid,
                method: input.method,
            });

            return { success: true };

        } catch (error: any) {
            logWithContext("error", "[PasswordReset] Request failed", {
                error: error.message,
            });
            throw error;
        }
    }

    //Reset password with token
    static async resetPassword(input: {
        token: string;
        newPassword: string;
    }) {
        try {
            const hashedToken = crypto
                .createHash("sha256")
                .update(input.token)
                .digest("hex");

            const user = await prisma.user.findFirst({
                where: {
                    resetToken: hashedToken,
                    resetTokenExpiry: { gt: new Date() },
                },
                select: { uuid: true, email: true },
            });

            if (!user) {
                throw new Error("INVALID_OR_EXPIRED_TOKEN");
            };

            // Checked before the token is used up, so it can be tried again
            if (input.newPassword.length < 8) {
                throw new Error("PASSWORD_TOO_WEAK");
            }

            await this.consumeAndSetPassword(user.uuid, hashedToken, input.newPassword, "INVALID_OR_EXPIRED_TOKEN");

            logWithContext("info", "[PasswordReset] Password reset successful", {
                userUuid: user.uuid,
            });

            // Send confirmation email/SMS
            if (user.email) {
                await EmailService.send({
                    to: user.email,
                    subject: "Password Changed",
                    template: "password-changed",
                    data: {
                        timestamp: new Date(),
                    },
                });
            };

            return { success: true };
        } catch (error: any) {
            logWithContext("error", "[PasswordReset] Reset failed", {
                error: error.message,
            });
            throw error;
        }
    }

    //Reset password with OTP code (for SMS method)
    static async resetPasswordWithCode(input: {
        phoneNumber: string;
        code: string;
        newPassword: string;
    }) {
        try {
            const user = await prisma.user.findFirst({
                where: {
                  phoneNumber: input.phoneNumber,
                  resetTokenExpiry: { gt: new Date() },
                },
            });
        
            if (!user) {
                throw new Error("INVALID_OR_EXPIRED_CODE");
            };
        
            // Verify code
            const valid = await bcrypt.compare(input.code, user.resetToken!);
        
            if (!valid) {
                throw new Error("INVALID_CODE");
            };

            await this.consumeAndSetPassword(user.uuid, user.resetToken!, input.newPassword, "INVALID_OR_EXPIRED_CODE");

            logWithContext("info", "[PasswordReset] Password reset with code", {
                userUuid: user.uuid,
            });

            return { success: true };
        } catch (error: any) {
            logWithContext("error", "[PasswordReset] Reset with code failed", {
                error: error.message,
            });
            throw error;
        }
    }

    // Uses up the stored token and sets the password in one conditional update,
    // so a token works once even when sent twice at the same time
    private static async consumeAndSetPassword(
        userUuid: string,
        storedToken: string,
        newPassword: string,
        errorIfUsed: string
    ) {
        const passwordHash = await bcrypt.hash(newPassword, 12);

        const consumed = await prisma.user.updateMany({
            where: { uuid: userUuid, resetToken: storedToken, resetTokenExpiry: { gt: new Date() } },
            data: {
                passwordHash,
                password: null, // legacy column; login prefers passwordHash
                resetToken: null,
                resetTokenExpiry: null,
                failedLoginAttempts: 0,
                lockedUntil: null,
                tokenVersion: { increment: 1 }, // Invalidate all tokens
                passwordChangedAt: new Date(),
            },
        });
        if (consumed.count === 0) throw new Error(errorIfUsed);

        await this.revokeAllSessions(userUuid);
    }

    private static async revokeAllSessions(userUuid: string) {
        await prisma.refreshToken.updateMany({
            where: { userUuid },
            data: {
                status: "REVOKED",
                revoked: true,
                revokedAt: new Date(),
                revokedBy: "SYSTEM",
                revokedReason: "PASSWORD_CHANGED",
            },
        });
    
        await prisma.session.updateMany({
            where: { userUuid },
            data: {
                status: "REVOKED",
                revoked: true,
                revokedAt: new Date(),
                revokedBy: "SYSTEM",
                revokedReason: "Password changed",
            },
        });
    }
}
