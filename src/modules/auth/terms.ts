import { and, eq, inArray } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.js';
import { cmsPages, type User } from '../../db/schema.js';
import { getSetting } from '../settings/settings.service.js';

/** Textes acceptés en créant un compte (mention « En créant votre compte, vous acceptez… » sous le bouton). */
export const TERMS_SLUGS = ['conditions', 'confidentialite'] as const;

/**
 * Version en vigueur des CGU et de la politique de confidentialité (pages légales françaises du CMS),
 * enregistrée avec l'horodatage d'acceptation : « conditions:v3;confidentialite:v2 ».
 * Un texte non publié est noté « brouillon » (avant lancement), un texte absent « absent ».
 */
export async function currentTermsVersion(db: DbOrTx): Promise<string> {
  // Version « juridique » réglée par l'équipe (#59) en tête, puis la version exacte de chaque texte (preuve)
  const required = await getSetting(db, 'legal.termsVersion');
  const rows = await db
    .select({ slug: cmsPages.slug, version: cmsPages.version, status: cmsPages.status })
    .from(cmsPages)
    .where(and(eq(cmsPages.type, 'legal'), eq(cmsPages.locale, 'fr'), inArray(cmsPages.slug, [...TERMS_SLUGS])));
  const texts = TERMS_SLUGS.map((slug) => {
    const p = rows.find((r) => r.slug === slug);
    if (!p) return `${slug}:absent`;
    return p.status === 'published' ? `${slug}:v${p.version}` : `${slug}:brouillon-v${p.version}`;
  });
  return [`cgu:${required}`, ...texts].join(';');
}

/**
 * Version réglée acceptée par un compte : partie « cgu: » de la version enregistrée ; une acceptation antérieure à ce
 * réglage (sans « cgu: ») vaut version « 1 » (la version de départ) ; aucune acceptation → null.
 */
export function acceptedTermsVersion(u: Pick<User, 'termsAcceptedAt' | 'termsVersion'>): string | null {
  if (!u.termsAcceptedAt) return null;
  const part = (u.termsVersion ?? '').split(';').find((x) => x.startsWith('cgu:'));
  return part ? part.slice(4) : '1';
}

/**
 * Le client doit (ré)accepter les conditions avant d'utiliser son espace (#59) : compte créé par l'équipe (aucune
 * acceptation enregistrée, y compris s'il se connecte ensuite avec Google) ou version réglée changée depuis son
 * acceptation. L'équipe Wisal (comptes « staff ») n'est pas concernée.
 */
export function termsRequired(u: Pick<User, 'kind' | 'termsAcceptedAt' | 'termsVersion'>, required: string): boolean {
  if (u.kind !== 'customer') return false;
  return acceptedTermsVersion(u) !== required;
}
