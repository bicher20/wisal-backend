import { and, eq } from 'drizzle-orm';
import type { Db } from '../../../db/client.js';
import { cmsPages, cmsPageVersions } from '../../../db/schema.js';
import { blockSchema, type Locale } from '../cms.schema.js';
import { BANNER_AR, LEGAL_AR, PROVISIONAL_BANNER_AR } from './ar.js';
import { BANNER_FR, LEGAL_FR, PROVISIONAL_BANNER_FR } from './fr.js';
import { cmsTags, requestSiteRevalidation } from '../../../shared/revalidate.js';
import type { LegalDraft } from './types.js';

/** Adresses des textes légaux, identiques en français et en arabe (le site sert l'arabe sous /ar/<adresse>). */
export const LEGAL_SLUGS = ['mentions-legales', 'confidentialite', 'conditions', 'cookies', 'cgv'] as const;

const SOURCES: { locale: Locale; banner: string; provisional: string; drafts: LegalDraft[] }[] = [
  { locale: 'fr', banner: BANNER_FR, provisional: PROVISIONAL_BANNER_FR, drafts: LEGAL_FR },
  { locale: 'ar', banner: BANNER_AR, provisional: PROVISIONAL_BANNER_AR, drafts: LEGAL_AR },
];

/** Blocs CMS d'un projet : bandeau « projet préliminaire » puis le texte, passés par la même validation que l'admin. */
export function draftBlocks(banner: string, html: string) {
  return [blockSchema.parse({ type: 'rich_text', html: banner }), blockSchema.parse({ type: 'rich_text', html })];
}

/**
 * Amorce les textes légaux dans le CMS.
 * - `publish: false` (défaut de la fonction) : BROUILLONS avec le bandeau « projet préliminaire » ;
 * - `publish: true` (défaut de `npm run seed:legal`, J0) : pages PUBLIÉES avec le bandeau « version provisoire — en cours
 *   de validation juridique » (décision du 19/12 : l'inscription, les CGU à la première connexion et le paiement renvoient
 *   vers ces pages, qui ne peuvent pas rester vides).
 * Idempotent : une page déjà présente (même adresse et même langue) n'est jamais modifiée ni republiée,
 * pour ne pas écraser les corrections de l'équipe ou du conseil juridique.
 */
export async function seedLegalDrafts(db: Db, opts: { publish?: boolean } = {}): Promise<{ created: string[]; skipped: string[] }> {
  const created: string[] = [];
  const skipped: string[] = [];
  for (const { locale, banner: draftBanner, provisional, drafts } of SOURCES) {
    const banner = opts.publish ? provisional : draftBanner;
    for (const d of drafts) {
      const key = `${locale}/${d.slug}`;
      const [exists] = await db.select({ id: cmsPages.id }).from(cmsPages).where(and(eq(cmsPages.type, 'legal'), eq(cmsPages.slug, d.slug), eq(cmsPages.locale, locale)));
      if (exists) {
        skipped.push(key);
        continue;
      }
      await db.transaction(async (tx) => {
        const [p] = await tx
          .insert(cmsPages)
          .values({ type: 'legal', slug: d.slug, locale, title: d.title, excerpt: d.excerpt, blocks: draftBlocks(banner, d.html), seo: { title: d.title, description: d.excerpt, noindex: false }, ...(opts.publish ? { status: 'published' as const, publishedAt: new Date() } : { status: 'draft' as const }) })
          .returning();
        await tx.insert(cmsPageVersions).values({
          pageId: p!.id,
          version: p!.version,
          snapshot: { title: p!.title, slug: p!.slug, excerpt: p!.excerpt, coverKey: null, rubric: null, city: null, blocks: p!.blocks, seo: p!.seo },
        });
      });
      created.push(key);
    }
  }
  if (opts.publish && created.length) {
    const slugs = [...new Set(created.map((k) => k.split('/')[1]!))];
    await requestSiteRevalidation([...slugs.flatMap((slug) => cmsTags({ type: 'legal', slug })), 'sitemap']);
  }
  return { created, skipped };
}
