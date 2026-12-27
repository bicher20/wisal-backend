import { Router } from 'express';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { authLimiter, createAuthLimiter, emailIpLimiter, loginCodeRequestEmailLimiter, loginCodeRequestIpLimiter, loginCodeVerifyEmailLimiter, loginCodeVerifyIpLimiter, loginIpLimiter } from '../../shared/middlewares/rateLimit.js';
import { validate } from '../../shared/middlewares/validate.js';
import * as c from './auth.controller.js';
import { forgotSchema, googleCompleteSchema, loginCodeRequestSchema, loginCodeVerifySchema, googleSchema, loginSchema, refreshQuery, registerSchema, resendSchema, resetSchema, secondStepSchema, verifyEmailSchema } from './auth.schema.js';

export const authRouter = Router();
/** Seconde étape de connexion (code seul) : limite comptée par IP et par compte du défi signé. */
const challengeLimiter = createAuthLimiter(c.challengeUserId);

authRouter.get('/csrf', c.csrf);
authRouter.post('/register', emailIpLimiter, authLimiter, validate({ body: registerSchema }), c.register);
authRouter.post('/verify-email', authLimiter, validate({ body: verifyEmailSchema }), c.verifyEmail);
authRouter.post('/resend-verification', emailIpLimiter, authLimiter, validate({ body: resendSchema }), c.resendVerification);
authRouter.post('/login', loginIpLimiter, authLimiter, validate({ body: loginSchema }), c.login);
authRouter.post('/login/verify', challengeLimiter, validate({ body: secondStepSchema }), c.loginVerify);
authRouter.post('/login/resend', emailIpLimiter, challengeLimiter, c.loginResend);
// Connexion sans mot de passe : « Recevoir un code par e-mail » (limites par IP puis par email, après validation)
authRouter.post('/login/code', loginCodeRequestIpLimiter, authLimiter, validate({ body: loginCodeRequestSchema }), loginCodeRequestEmailLimiter, c.loginCodeRequest);
authRouter.post('/login/code/verify', loginCodeVerifyIpLimiter, authLimiter, validate({ body: loginCodeVerifySchema }), loginCodeVerifyEmailLimiter, c.loginCodeVerify);
authRouter.post('/mfa/setup', requireAuth, c.mfaSetup);
authRouter.post('/mfa/enable', requireAuth, authLimiter, validate({ body: secondStepSchema }), c.mfaEnable);
authRouter.post('/google', authLimiter, validate({ body: googleSchema }), c.google);
authRouter.post('/google/complete', authLimiter, validate({ body: googleCompleteSchema }), c.googleComplete);
authRouter.post('/refresh', validate({ query: refreshQuery }), c.refresh);
authRouter.post('/logout', c.logout);
authRouter.post('/logout-all', requireAuth, c.logoutAll);
authRouter.post('/forgot-password', emailIpLimiter, authLimiter, validate({ body: forgotSchema }), c.forgotPassword);
authRouter.post('/reset-password', authLimiter, validate({ body: resetSchema }), c.resetPassword);
authRouter.get('/me', requireAuth, c.me);
// #59 : acceptation des conditions (compte créé par l'équipe, ou nouvelle version réglée par l'équipe)
authRouter.post('/accept-terms', requireAuth, c.acceptTerms);
