import { createHmac } from 'node:crypto';
import { Router } from 'express';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { db } from '../../db/client.js';
import { newsletterSubscribers } from '../../db/schema.js';
import { sendMail } from '../../shared/email/mailer.js';
import { layout } from '../../shared/email/templates.js';
import { authLimiter } from '../../shared/middlewares/rateLimit.js';
import { validate } from '../../shared/middlewares/validate.js';
import { AppError } from '../../shared/utils/AppError.js';
import { generateToken, hashToken, safeEqual } from '../../shared/utils/crypto.js';
import { email } from '../auth/auth.schema.js';

/** Newsletter en double opt-in : inscription → email de confirmation → abonné confirmé ; désinscription en un clic. */
export const newsletterRouter = Router();

/** Lien de désinscription stable, signé (pas besoin de compte). */
export const unsubscribeToken = (addr: string) => createHmac('sha256', env.TOKEN_PEPPER).update(`unsub:${addr.toLowerCase()}`).digest('base64url');
export const unsubscribeLink = (addr: string) => `${env.WEB_URL}/newsletter/desinscription?email=${encodeURIComponent(addr)}&t=${unsubscribeToken(addr)}`;

newsletterRouter.post('/subscribe', authLimiter, validate({ body: z.strictObject({ email, source: z.string().max(100).optional() }) }), async (req, res) => {
  const addr = req.body.email as string;
  const [existing] = await db.select().from(newsletterSubscribers).where(sql`lower(${newsletterSubscribers.email}) = ${addr}`);
  if (existing?.status !== 'confirmed') {
    const token = generateToken(24);
    if (existing) await db.update(newsletterSubscribers).set({ status: 'pending', confirmTokenHash: hashToken(`nl:${token}`) }).where(eq(newsletterSubscribers.id, existing.id));
    else await db.insert(newsletterSubscribers).values({ email: addr, confirmTokenHash: hashToken(`nl:${token}`), source: req.body.source ?? null });
    const link = `${env.WEB_URL}/newsletter/confirmation?t=${token}`;
    const subject = 'Confirmez votre inscription à la newsletter Wisal';
    await sendMail({
      to: addr,
      subject,
      html: layout(subject, `<p>Un clic pour recevoir chaque mois les nouvelles annonces, le baromètre des prix et nos guides :</p><p><a href="${link}" style="color:#1a1a1a">Je confirme mon inscription</a></p><p style="color:#666">Si vous n’avez rien demandé, ignorez cet email.</p>`),
      text: `${subject}\n${link}`,
      tag: 'newsletter_confirm',
    });
  }
  // Même réponse dans tous les cas (pas d'énumération des adresses)
  res.status(202).json({ message: 'Vérifiez votre boîte email pour confirmer votre inscription.' });
});

newsletterRouter.post('/confirm', validate({ body: z.strictObject({ token: z.string().min(10).max(100) }) }), async (req, res) => {
  const [s] = await db
    .update(newsletterSubscribers)
    .set({ status: 'confirmed', confirmedAt: new Date(), confirmTokenHash: null })
    .where(and(eq(newsletterSubscribers.confirmTokenHash, hashToken(`nl:${req.body.token}`)), eq(newsletterSubscribers.status, 'pending')))
    .returning({ id: newsletterSubscribers.id });
  if (!s) throw AppError.badRequest('INVALID_TOKEN', 'Lien de confirmation invalide ou déjà utilisé.');
  res.json({ message: 'Inscription confirmée. Merci !' });
});

newsletterRouter.post('/unsubscribe', validate({ body: z.strictObject({ email, token: z.string().min(10).max(100) }) }), async (req, res) => {
  if (!safeEqual(req.body.token, unsubscribeToken(req.body.email))) throw AppError.badRequest('INVALID_TOKEN', 'Lien de désinscription invalide.');
  await db.update(newsletterSubscribers).set({ status: 'unsubscribed', unsubscribedAt: new Date() }).where(sql`lower(${newsletterSubscribers.email}) = ${req.body.email}`);
  res.json({ message: 'Vous êtes désinscrit(e).' });
});
