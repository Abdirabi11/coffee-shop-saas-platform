import { z } from "zod";
import { defineEndpoint } from "../http/client.ts";
import * as s from "../schemas/auth.ts";
import { zDone } from "../schemas/common.ts";

// Those that answer with tokens are called through session.ts, which also
// keeps the tokens
export const auth = {
    requestSignupCode: defineEndpoint({ method: "POST", path: "/api/auth/signup/request-otp", scope: "public", body: s.signupCodeBody, response: zDone }),
    signUp: defineEndpoint({ method: "POST", path: "/api/auth/signup/verify", scope: "public", body: s.signupBody, response: s.signedIn }),

    requestLoginCode: defineEndpoint({ method: "POST", path: "/api/auth/login/request-otp", scope: "public", body: s.loginCodeBody, response: s.loginCodeSent }),
    loginWithCode: defineEndpoint({ method: "POST", path: "/api/auth/login/verify", scope: "public", body: s.loginWithCodeBody, response: s.loginResult }),
    loginWithPassword: defineEndpoint({ method: "POST", path: "/api/auth/login/password", scope: "public", body: s.loginWithPasswordBody, response: s.loginResult }),
    verifySecondFactor: defineEndpoint({ method: "POST", path: "/api/auth/login/2fa", scope: "public", body: s.secondFactorBody, response: s.signedIn }),
    loginWithGoogle: defineEndpoint({ method: "POST", path: "/api/auth/login/google", scope: "public", body: z.object({ idToken: z.string().min(1) }), response: s.socialSignedIn }),
    loginWithApple: defineEndpoint({
        method: "POST", path: "/api/auth/login/apple", scope: "public",
        body: z.object({ identityToken: z.string().min(1), authorizationCode: z.string().optional() }), response: s.socialSignedIn,
    }),
    loginWithBiometric: defineEndpoint({
        method: "POST", path: "/api/auth/login/biometric", scope: "public",
        body: z.object({ deviceId: z.string().min(1), biometricToken: z.string().min(1) }), response: s.signedIn,
    }),

    me: defineEndpoint({ method: "GET", path: "/api/auth/me", scope: "user", response: s.me }),
    signOutEverywhere: defineEndpoint({ method: "POST", path: "/api/auth/logout/all", scope: "user", response: zDone }),
    sessions: defineEndpoint({ method: "GET", path: "/api/auth/sessions", scope: "user", response: s.sessions }),
    revokeSession: defineEndpoint({ method: "POST", path: "/api/auth/sessions/:sessionUuid/revoke", scope: "user", response: zDone }),
    devices: defineEndpoint({ method: "GET", path: "/api/security/devices", scope: "user", response: s.devices }),
    revokeDevice: defineEndpoint({ method: "POST", path: "/api/security/devices/:deviceUuid/revoke", scope: "user", response: s.deviceRevoked }),

    verifyEmail: defineEndpoint({ method: "GET", path: "/api/auth/email/verify", scope: "public", query: z.object({ token: z.string().min(1) }), response: s.verifiedEmail }),
    sendVerificationEmail: defineEndpoint({ method: "POST", path: "/api/auth/email/resend", scope: "user", response: zDone }),

    // The first one, for an account without: else 409 PASSWORD_ALREADY_SET.
    // Every session goes on.
    setPassword: defineEndpoint({ method: "POST", path: "/api/auth/password/set", scope: "user", body: s.setPasswordBody, response: zDone }),
    changePassword: defineEndpoint({ method: "POST", path: "/api/auth/password/change", scope: "user", body: s.changePasswordBody, response: s.tokens }),
    forgotPassword: defineEndpoint({ method: "POST", path: "/api/auth/password/forgot", scope: "public", body: s.forgotPasswordBody, response: zDone }),
    resetPassword: defineEndpoint({ method: "POST", path: "/api/auth/password/reset", scope: "public", body: s.resetPasswordBody, response: zDone }),

    setUpTwoFactor: defineEndpoint({ method: "POST", path: "/api/auth/2fa/setup", scope: "user", response: s.twoFactorSetup }),
    enableTwoFactor: defineEndpoint({ method: "POST", path: "/api/auth/2fa/enable", scope: "user", body: z.object({ code: z.string().length(6) }), response: zDone }),
};
