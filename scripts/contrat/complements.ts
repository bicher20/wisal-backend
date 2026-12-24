/**
 * Ce que le générateur du contrat ne peut pas lire dans un `validate({ … })` : schéma choisi selon la connexion, ou entrée
 * lue à la main par la route. Le générateur s'arrête si une route lit `req.body` ou `req.query` sans schéma et sans entrée ici,
 * si une entrée ne sert plus, ou si le code de la route ne cite plus le schéma déclaré.
 */
import { z } from 'zod';

import { LOCALES } from '../../src/modules/cms/cms.schema.js';
import { createProjectSchema, guestCreateProjectSchema, quoteSchema as projectQuoteSchema } from '../../src/modules/designbuild/designbuild.schema.js';
import { guestQuoteSchema, quoteSchema } from '../../src/modules/equip/equip.schema.js';
import { contactListingSchema, guestContactListingSchema } from '../../src/modules/immo/immo.schema.js';
import { applySchema } from '../../src/modules/career/career.schema.js';
import { accountLeadSchema, guestLeadSchema } from '../../src/modules/leads/leads.schema.js';

export type Complement = {
  /** Corps selon la connexion. */
  compte?: z.ZodType;
  visiteur?: z.ZodType;
  /** Corps lu à la main. */
  corps?: z.ZodType;
  requete?: z.ZodType;
  /** En-têtes propres à la route. */
  entetes?: z.ZodType;
  /** Noms qui doivent se trouver dans le code de la route. */
  cite?: string[];
  /** Entrée volontairement non décrite, et pourquoi. */
  note?: string;
};

const legendes = z.object({ captions: z.union([z.string(), z.array(z.string())]).optional() });

/** Panier d'un visiteur : jeton rendu par l'API à la première écriture. Inutile pour un compte connecté. */
const panier: Complement = { entetes: z.object({ 'X-Cart-Token': z.string().regex(/^[A-Za-z0-9_-]{32,64}$/).optional() }), cite: ['cartOwner'] };

export const COMPLEMENTS: Record<string, Complement> = {
  'POST /api/leads': { compte: accountLeadSchema, visiteur: guestLeadSchema, cite: ['accountLeadSchema', 'guestLeadSchema'] },
  'POST /api/immo/listings/{id}/contact': { compte: contactListingSchema, visiteur: guestContactListingSchema, cite: ['contactListingSchema', 'guestContactListingSchema'] },
  'POST /api/projects': { compte: createProjectSchema, visiteur: guestCreateProjectSchema, cite: ['createProjectSchema', 'guestCreateProjectSchema'] },
  'POST /api/equip/requests': { compte: quoteSchema, visiteur: guestQuoteSchema, cite: ['quoteSchema', 'guestQuoteSchema'] },
  'POST /api/pros/me/requests/{id}/quote': { corps: projectQuoteSchema, cite: ['quoteSchema'] },
  'POST /api/career/jobs/{id}/apply': { corps: applySchema, cite: ['applySchema'] },
  'POST /api/pros/me/profiles/{id}/photos': { corps: legendes, cite: ['captions'] },
  'POST /api/admin/content/pros/{id}/photos': { corps: legendes, cite: ['captions'] },
  'POST /api/admin/mediatheque': { corps: z.object({ title: z.string().max(120).optional(), alt: z.string().max(200).optional() }), cite: ['title', 'alt'] },
  'GET /api/cms/pages/{type}/{slug}': { requete: z.object({ locale: z.enum(LOCALES).optional(), fallback: z.enum(['0', '1']).optional(), preview: z.literal('1').optional() }), cite: ['locale', 'fallback', 'preview'], note: 'slug : un ou plusieurs segments' },
  'POST /api/admin/equip/import': { requete: z.object({ dryRun: z.enum(['true', 'false']).optional() }), cite: ['dryRun'] },
  'GET /api/admin/stockage/usage': { requete: z.object({ refresh: z.literal('1').optional() }), cite: ['refresh'] },
  'GET /api/emails/unsubscribe': { requete: z.object({ t: z.string() }), note: 'Page HTML ouverte depuis un e-mail' },
  'GET /api/supply/cart': panier,
  'POST /api/supply/cart/items': panier,
  'POST /api/supply/checkout': panier,
  'POST /api/supply/checkout/totals': panier,
  'POST /api/emails/unsubscribe': { requete: z.object({ t: z.string().optional() }), note: 'Formulaire ou clic du client de messagerie (RFC 8058)' },
  'POST /api/webhooks/resend': { note: 'Corps signé, défini par Resend' },
  'POST /api/payments/cmi/callback': { note: 'Formulaire signé, défini par la banque (CMI)' },
  'POST /api/payments/cmi/ok': { note: 'Formulaire signé, défini par la banque (CMI)' },
  'POST /api/payments/cmi/fail': { note: 'Formulaire signé, défini par la banque (CMI)' },
  'POST /api/promotions/events': { note: 'Corps texte (sendBeacon), vérifié par la route' },
  'POST /api/stats/collect': { note: 'Corps texte (sendBeacon), vérifié par la route' },
};
