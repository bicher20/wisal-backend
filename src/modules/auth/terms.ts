import { and, eq, inArray } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.js';
import { cmsPages } from '../../db/schema.js';

/** Textes acceptés en créant un compte (mention « En créant votre compte, vous acceptez… » sous le bouton). */
export const TERMS_SLUGS = ['conditions', 'confidentialite'] as const;

/**
 * Version en vigueur des CGU et de la politique de confidentialité (pages légales françaises du CMS),
 * enregistrée avec l'horodatage d'acceptation : « conditions:v3;confidentialite:v2 ».
 * Un texte non publié est noté « brouillon » (avant lancement), un texte absent « absent ».
 */
export async function currentTermsVersion(db: DbOrTx): Promise<string> {
  const rows = await db
    .select({ slug: cmsPages.slug, version: cmsPages.version, status: cmsPages.status })
    .from(cmsPages)
    .where(and(eq(cmsPages.type, 'legal'), eq(cmsPages.locale, 'fr'), inArray(cmsPages.slug, [...TERMS_SLUGS])));
  return TERMS_SLUGS.map((slug) => {
    const p = rows.find((r) => r.slug === slug);
    if (!p) return `${slug}:absent`;
    return p.status === 'published' ? `${slug}:v${p.version}` : `${slug}:brouillon-v${p.version}`;
  }).join(';');
}
