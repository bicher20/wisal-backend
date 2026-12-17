import { Router } from 'express';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { authLimiter } from '../../shared/middlewares/rateLimit.js';
import { validate } from '../../shared/middlewares/validate.js';
import * as c from './auth.controller.js';
import { forgotSchema, googleCompleteSchema, googleSchema, loginSchema, registerSchema, resendSchema, resetSchema, secondStepSchema, verifyEmailSchema } from './auth.schema.js';

export const authRouter = Router();

authRouter.get('/csrf', c.csrf);
authRouter.post('/register', authLimiter, validate({ body: registerSchema }), c.register);
authRouter.post('/verify-email', authLimiter, validate({ body: verifyEmailSchema }), c.verifyEmail);
authRouter.post('/resend-verification', authLimiter, validate({ body: resendSchema }), c.resendVerification);
authRouter.post('/login', authLimiter, validate({ body: loginSchema }), c.login);
authRouter.post('/login/verify', authLimiter, validate({ body: secondStepSchema }), c.loginVerify);
authRouter.post('/login/resend', authLimiter, c.loginResend);
authRouter.post('/mfa/setup', requireAuth, c.mfaSetup);
authRouter.post('/mfa/enable', requireAuth, authLimiter, validate({ body: secondStepSchema }), c.mfaEnable);
authRouter.post('/google', authLimiter, validate({ body: googleSchema }), c.google);
authRouter.post('/google/complete', authLimiter, validate({ body: googleCompleteSchema }), c.googleComplete);
authRouter.post('/refresh', c.refresh);
authRouter.post('/logout', c.logout);
authRouter.post('/logout-all', requireAuth, c.logoutAll);
authRouter.post('/forgot-password', authLimiter, validate({ body: forgotSchema }), c.forgotPassword);
authRouter.post('/reset-password', authLimiter, validate({ body: resetSchema }), c.resetPassword);
authRouter.get('/me', requireAuth, c.me);
