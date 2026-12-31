import express from "express"
import {
    externalLoginRateLimit,
    loginRateLimit,
    otpRateLimit,
    otpRequestRateLimit,
    passwordChangeRateLimit,
    passwordForgotRateLimit,
    passwordResetRateLimit,
    passwordSetRateLimit,
    tokenRotateRateLimit,
} from "../../middlewares/AuthRateLimit.middleware.ts";
import { AuthController } from "../../controllers/auth/Auth.controller.ts";
import { authenticate } from "../../middlewares/auth.middleware.ts";
import { validateZod } from "../../middlewares/validateZod.ts";
import {
    changePasswordSchema,
    loginWithPasswordSchema,
    refreshTokenSchema,
    requestLoginOtpSchema,
    requestSignupOtpSchema,
    setPasswordSchema,
    verify2FASchema,
    verifyLoginOtpSchema,
    verifySignupSchema,
} from "../../validators/auth.validator.ts";


const router = express.Router();
 
// ── Auth Flows (public) ──────────────────────────────────────────────────────
 
// Signup
router.post("/auth/signup/request-otp", otpRequestRateLimit, validateZod(requestSignupOtpSchema), AuthController.requestSignupOtp);
router.post("/auth/signup/verify", otpRateLimit, validateZod(verifySignupSchema), AuthController.verifySignup);
 
// Login (OTP)
router.post("/auth/login/request-otp", otpRequestRateLimit, validateZod(requestLoginOtpSchema), AuthController.requestLoginOtp);
router.post("/auth/login/verify", otpRateLimit, validateZod(verifyLoginOtpSchema), AuthController.verifyLoginOtp);
 
// Login (Password — anyone who has one)
router.post("/auth/login/password", loginRateLimit, validateZod(loginWithPasswordSchema), AuthController.loginWithPassword);

router.post("/auth/logout", validateZod(refreshTokenSchema), AuthController.logout);
router.post("/auth/logout/all", authenticate, AuthController.logoutAll);

router.get( "/auth/me", authenticate, AuthController.me);

router.get( "/auth/email/verify", AuthController.verifyEmail); 
router.post("/auth/email/send-verification", authenticate, AuthController.sendEmailVerification);
router.post("/auth/email/resend", authenticate, AuthController.resendEmailVerification); 

router.post("/auth/token/rotate", tokenRotateRateLimit, validateZod(refreshTokenSchema), AuthController.rotateToken);

router.get( "/auth/sessions", authenticate, AuthController.listSessions);
router.post("/auth/sessions/:uuid/revoke", authenticate, AuthController.revokeSession);

// Login (2FA — after primary auth returns tempToken)
router.post("/auth/2fa/setup", authenticate, AuthController.setup2FA);
router.post("/auth/login/2fa", otpRateLimit, validateZod(verify2FASchema), AuthController.verify2FA);
router.post("/auth/2fa/enable", authenticate, AuthController.enable2FA);
 
// Login (Biometric — mobile)
router.post("/auth/login/biometric", externalLoginRateLimit, AuthController.loginWithBiometric);
 
//Login (Social)
router.post("/auth/login/google", externalLoginRateLimit, AuthController.loginWithGoogle);
router.post("/auth/login/apple", externalLoginRateLimit, AuthController.loginWithApple);

// Public — token in query

// First password, for an account that signs in by code, Google or Apple
router.post("/auth/password/set", authenticate, passwordSetRateLimit, validateZod(setPasswordSchema), AuthController.setPassword);
router.post("/auth/password/change", authenticate, passwordChangeRateLimit, validateZod(changePasswordSchema), AuthController.changePassword);
router.post("/auth/password/forgot", passwordForgotRateLimit, AuthController.forgotPassword);
router.post("/auth/password/reset", passwordResetRateLimit, AuthController.resetPassword);


export default router;