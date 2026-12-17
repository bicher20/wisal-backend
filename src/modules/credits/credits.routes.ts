import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { users } from '../../db/schema.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { validate } from '../../shared/middlewares/validate.js';
import { AppError } from '../../shared/utils/AppError.js';
import { audit } from '../audit/audit.service.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import { notify } from '../notifications/notifications.service.js';
import { getSetting } from '../settings/settings.service.js';
import { addCredits, getBalance, ledger } from './credits.service.js';

/** Côté utilisateur : solde, historique, packs disponibles et coûts. */
export const creditsRouter = Router();
creditsRouter.get('/', requireAuth, async (req, res) => {
  res.json({
    balance: await getBalance(db, req.auth!.userId),
    history: await ledger(db, req.auth!.userId),
    packs: await getSetting(db, 'credits.packs'),
    costs: await getSetting(db, 'credits.costs'),
  });
});

/** Équipe Wisal : attribution ou retrait de crédits sur demande (téléphone, email, chat, virement reçu, geste commercial). */
export const adminCreditsRouter = Router();
adminCreditsRouter.use(requireAuth, requireRelation('can_manage_leads', () => PLATFORM));
const idParams = z.object({ id: z.uuid() });

adminCreditsRouter.get('/:id', validate({ params: idParams }), async (req, res) => {
  const id = String(req.params.id);
  res.json({ balance: await getBalance(db, id), history: await ledger(db, id) });
});

adminCreditsRouter.post(
  '/:id',
  validate({
    params: idParams,
    body: z.strictObject({
      amount: z.number().int().min(-10_000).max(10_000).refine((v) => v !== 0, 'Montant non nul.'),
      channel: z.enum(['phone', 'email', 'chat', 'bank_transfer', 'commercial_gesture']),
      packKey: z.string().max(30).optional(),
      note: z.string().trim().min(3, 'Précisez la raison (référence du virement, échange…).').max(500),
    }),
  }),
  async (req, res) => {
    const userId = String(req.params.id);
    const [u] = await db.select({ id: users.id, status: users.status }).from(users).where(eq(users.id, userId));
    if (!u || u.status !== 'active') throw AppError.notFound('Compte introuvable ou inactif.');
    const { amount, channel, packKey, note } = req.body as { amount: number; channel: string; packKey?: string; note: string };
    if (packKey) {
      const pack = (await getSetting(db, 'credits.packs')).find((p) => p.key === packKey);
      if (!pack || pack.credits !== amount) throw AppError.badRequest('INVALID_PACK', 'Pack inconnu ou montant différent du pack.');
    }
    if (amount < 0 && (await getBalance(db, userId)) + amount < 0) throw AppError.badRequest('NEGATIVE_BALANCE', 'Le solde ne peut pas devenir négatif.');
    await addCredits(db, { userId, amount, reason: packKey ? 'purchase' : 'admin_adjustment', referenceId: `admin:${randomUUID()}`, note, channel, createdById: req.auth!.userId });
    await notify(db, { userId, type: 'credits.updated', title: amount > 0 ? `${amount} crédit${amount > 1 ? 's' : ''} ajouté${amount > 1 ? 's' : ''} à votre compte` : 'Votre solde de crédits a été ajusté', link: '/mon-espace/credits' });
    await audit(db, { actorId: req.auth!.userId, action: 'credits.adjusted', targetType: 'user', targetId: userId, meta: { amount, channel, packKey: packKey ?? null }, ip: req.ip });
    res.status(201).json({ balance: await getBalance(db, userId) });
  },
);
