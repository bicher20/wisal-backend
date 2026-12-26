import { Router } from 'express';
import { and, asc, desc, eq, gte, lte, or, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { adCampaigns } from '../../db/schema.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { cleEnvoi, envoiUnique } from '../../shared/envoi-unique.js';
import { validate } from '../../shared/middlewares/validate.js';
import { auMoinsUnChamp } from '../../shared/validation/au-moins-un-champ.js';
import { storage } from '../../shared/storage/storage.js';
import { AppError } from '../../shared/utils/AppError.js';
import { audit } from '../audit/audit.service.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import { RUBRICS } from '../leads/leads.schema.js';
import { mediaFor, retenirMedias } from '../mediatheque/mediatheque.service.js';

/** Emplacements publicitaires du site (gérés uniquement par l'équipe Wisal). */
export const AD_PLACEMENTS = {
  home_banner: 'Accueil — bandeau',
  search_inline: 'Résultats de recherche — entre les annonces',
  listing_sidebar: 'Fiche annonce — colonne',
  guide_inline: 'Guides et blog — dans l’article',
  equip_banner: 'Equip — bandeau catalogue',
  newsletter: 'Newsletter — encart',
} as const;
const placement = z.enum(Object.keys(AD_PLACEMENTS) as [keyof typeof AD_PLACEMENTS]);

// ------------------------------------------------------------ Diffusion publique
export const adsRouter = Router();

/** Campagne active pour un emplacement (priorité, puis rotation aléatoire) ; l'affichage est compté. */
adsRouter.get('/', validate({ query: z.object({ placement, rubric: z.enum(RUBRICS).optional() }) }), async (req, res) => {
  const q = req.validatedQuery as { placement: string; rubric?: (typeof RUBRICS)[number] };
  const now = new Date();
  const [ad] = await db
    .select()
    .from(adCampaigns)
    .where(and(eq(adCampaigns.placement, q.placement), eq(adCampaigns.active, true), lte(adCampaigns.startsAt, now), gte(adCampaigns.endsAt, now), q.rubric ? or(isNull(adCampaigns.rubric), eq(adCampaigns.rubric, q.rubric)) : undefined))
    .orderBy(desc(adCampaigns.priority), sql`random()`)
    .limit(1);
  res.set('Cache-Control', 'no-store');
  if (!ad) {
    res.json({ ad: null });
    return;
  }
  await db.update(adCampaigns).set({ impressions: sql`${adCampaigns.impressions} + 1`, updatedAt: sql`${adCampaigns.updatedAt}` }).where(eq(adCampaigns.id, ad.id));
  // Adresses avec la version du média : une image remplacée dans la médiathèque change aussitôt (cache d'un an)
  const media = ad.imageKey ? (await mediaFor(db, ad.imageKey))[ad.imageKey] : undefined;
  res.json({
    ad: {
      id: ad.id,
      advertiser: ad.advertiserName,
      title: ad.title,
      text: ad.text,
      image: media && 'large' in media ? { large: media.large, small: media.small } : ad.imageKey ? { large: storage.publicUrl(`${ad.imageKey}-lg.webp`), small: storage.publicUrl(`${ad.imageKey}-sm.webp`) } : null,
      clickUrl: `/api/ads/${ad.id}/click`,
      label: 'Publicité',
    },
  });
});

/** Clic compté puis redirection vers l'annonceur (lien enregistré par l'équipe, jamais fourni par la requête). */
adsRouter.get('/:id/click', validate({ params: z.object({ id: z.uuid() }) }), async (req, res) => {
  const [ad] = await db.update(adCampaigns).set({ clicks: sql`${adCampaigns.clicks} + 1`, updatedAt: sql`${adCampaigns.updatedAt}` }).where(eq(adCampaigns.id, String(req.params.id))).returning({ href: adCampaigns.href });
  if (!ad) throw AppError.notFound();
  res.redirect(302, ad.href);
});

// ------------------------------------------------------------ Gestion (équipe Wisal)
export const adminAdsRouter = Router();
adminAdsRouter.use(requireAuth, requireRelation('can_edit_content', () => PLATFORM));

const campaignFields = {
  advertiserName: z.string().trim().min(2).max(120),
  organizationId: z.uuid().nullable(),
  placement,
  title: z.string().trim().min(2).max(120),
  text: z.string().trim().max(300).nullable(),
  imageKey: z.string().regex(/^cms\/[a-z0-9-]+$/).nullable(),
  href: z.string().trim().max(500).regex(/^https:\/\//, 'Lien https:// obligatoire.'),
  rubric: z.enum(RUBRICS).nullable(),
  startsAt: z.coerce.date(),
  endsAt: z.coerce.date(),
  priority: z.number().int().min(0).max(100),
  active: z.boolean(),
};
const createCampaign = z
  .strictObject({ ...campaignFields, organizationId: campaignFields.organizationId.default(null), text: campaignFields.text.default(null), imageKey: campaignFields.imageKey.default(null), rubric: campaignFields.rubric.default(null), priority: campaignFields.priority.default(0), active: campaignFields.active.default(true) })
  .refine((v) => v.endsAt > v.startsAt, { path: ['endsAt'], message: 'La fin doit être après le début.' });

adminAdsRouter.get('/', async (_req, res) => {
  res.json({ placements: AD_PLACEMENTS, items: await db.select().from(adCampaigns).orderBy(asc(adCampaigns.placement), desc(adCampaigns.startsAt)) });
});
adminAdsRouter.post('/', validate({ body: createCampaign }), cleEnvoi, (req, res) => envoiUnique(req, res, async (db) => {
  const [c] = await db.transaction(async (tx) => {
    await retenirMedias(tx, req.body);
    return tx.insert(adCampaigns).values({ ...req.body, createdById: req.auth!.userId }).returning();
  });
  await audit(db, { actorId: req.auth!.userId, action: 'ads.campaign_created', targetType: 'ad_campaign', targetId: c!.id });
  return { status: 201, body: c };
}));
/** `updatedAt` : version affichée ; publicité modifiée depuis : 409 CAMPAIGN_CHANGED (affichages et clics ne comptent pas). */
const updateCampaign = auMoinsUnChamp(z.strictObject({ ...campaignFields, updatedAt: z.coerce.date() }).partial());
adminAdsRouter.patch('/:id', validate({ params: z.object({ id: z.uuid() }), body: updateCampaign }), async (req, res) => {
  const { updatedAt, ...values } = req.body as z.infer<typeof updateCampaign>;
  const saved = await db.transaction(async (tx) => {
    const [now] = await tx.select().from(adCampaigns).where(eq(adCampaigns.id, String(req.params.id))).for('update');
    if (!now) throw AppError.notFound();
    if (updatedAt && updatedAt.getTime() !== now.updatedAt.getTime()) throw AppError.conflict('CAMPAIGN_CHANGED', 'Une autre personne a modifié cette publicité : relisez-la avant d’enregistrer.');
    await retenirMedias(tx, values, now);
    const [c] = await tx.update(adCampaigns).set(values as Partial<typeof adCampaigns.$inferInsert>).where(eq(adCampaigns.id, now.id)).returning();
    if (c!.endsAt <= c!.startsAt) throw AppError.badRequest('INVALID_DATES', 'La fin doit être après le début.');
    await audit(tx, { actorId: req.auth!.userId, action: 'ads.campaign_updated', targetType: 'ad_campaign', targetId: now.id });
    return c!;
  });
  res.json(saved);
});
