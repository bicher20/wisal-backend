import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { validate } from '../../shared/middlewares/validate.js';
import { audit } from '../audit/audit.service.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import { invalidateProviderState } from '../geo/geo.usage.js';
import { checkQuotaThresholds } from '../emails/emails.service.js';
import { assertRetentionReady, dryRunRetention } from '../privacy/retention.service.js';
import { CONTENT_SITE_TAG, refreshContentCache } from '../content/content.service.js';
import { getSetting, setSetting, SETTINGS, type SettingKey } from './settings.service.js';
import { requestSiteRevalidation } from '../../shared/revalidate.js';
import { PRICING_KEYS, PRICING_TAG, SITE_INFO_KEYS, SITE_INFO_TAGS } from '../site/site.service.js';

/** Réglages de la plateforme, modifiables par les super admins de l'équipe Wisal. */
export const adminSettingsRouter = Router();
adminSettingsRouter.use(requireAuth, requireRelation('can_manage_settings', () => PLATFORM));

const keyParams = z.object({ key: z.enum(Object.keys(SETTINGS) as [SettingKey, ...SettingKey[]]) });

adminSettingsRouter.get('/', async (_req, res) => {
  const entries = await Promise.all((Object.keys(SETTINGS) as SettingKey[]).map(async (k) => [k, await getSetting(db, k)] as const));
  res.json(Object.fromEntries(entries));
});

/**
 * Description des réglages (admin-09) : pour chaque clé, valeur par défaut et contraintes (JSON Schema : minimum,
 * maximum, champs…), pour que l'admin affiche des champs bornés sans dupliquer les règles de l'API.
 * Les 4 réglages signalés sans écran (career.applicationReminderDays, promotions.maxFeatured, payments.expiryMinutes,
 * geo.providers) sont lus par GET / et modifiés par PUT /:key comme les autres.
 */
const jsonSchema = (schema: z.ZodType): unknown => {
  try {
    return z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' });
  } catch {
    return null; // schéma non représentable : l'admin garde son formulaire dédié
  }
};
adminSettingsRouter.get('/schema', (_req, res) => {
  const items = (Object.keys(SETTINGS) as SettingKey[]).map((key) => {
    const def = SETTINGS[key];
    return { key, default: def.default, schema: jsonSchema(def.schema as z.ZodType) };
  });
  res.json({ items });
});

/** Conservation limitée : ce que la purge effacerait, sans rien effacer. Exigé avant de l'activer. */
adminSettingsRouter.post('/privacy.retention/dry-run', async (req, res) => {
  res.json(await dryRunRetention(db, req.auth!.userId, req.ip));
});

adminSettingsRouter.put('/:key', validate({ params: keyParams, body: z.strictObject({ value: z.unknown() }) }), async (req, res) => {
  const key = req.params.key as SettingKey;
  if (key === 'privacy.retention') await assertRetentionReady(db, SETTINGS[key].schema.parse(req.body.value));
  const value = await setSetting(db, key, req.body.value, req.auth!.userId);
  if (key === 'geo.providers') invalidateProviderState();
  if (key === 'emails.quota') await checkQuotaThresholds(db); // plafond abaissé sous la consommation (admin-18)
  // Identité, contact, WhatsApp, version des CGU : le site (pied de page, bouton, pages légales) se met à jour aussitôt
  if (SITE_INFO_KEYS.has(key)) await requestSiteRevalidation(SITE_INFO_TAGS);
  if (PRICING_KEYS.has(key)) await requestSiteRevalidation([PRICING_TAG]);
  // Délai de rappel : tous les textes qui le citent (dictionnaire et pages du CMS) changent aussitôt
  if (key === 'leads.responseHours') {
    await refreshContentCache(db, true);
    await requestSiteRevalidation([CONTENT_SITE_TAG, 'cms-page']);
  }
  await audit(db, { actorId: req.auth!.userId, action: 'settings.updated', targetType: 'setting', targetId: key, meta: { value }, ip: req.ip });
  res.json({ key, value });
});
