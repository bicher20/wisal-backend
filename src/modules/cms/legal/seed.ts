import { and, eq } from 'drizzle-orm';
import type { Db } from '../../../db/client.js';
import { cmsPages, cmsPageVersions } from '../../../db/schema.js';
import { blockSchema, type Locale } from '../cms.schema.js';
import { BANNER_AR, LEGAL_AR } from './ar.js';
import { BANNER_FR, LEGAL_FR } from './fr.js';
import type { LegalDraft } from './types.js';

/** Adresses des textes légaux, identiques en français et en arabe (le site sert l'arabe sous /ar/<adresse>). */
export const LEGAL_SLUGS = ['mentions-legales', 'confidentialite', 'conditions', 'cookies', 'cgv'] as const;

const SOURCES: { locale: Locale; banner: string; drafts: LegalDraft[] }[] = [
  { locale: 'fr', banner: BANNER_FR, drafts: LEGAL_FR },
  { locale: 'ar', banner: BANNER_AR, drafts: LEGAL_AR },
];

/** Blocs CMS d'un projet : bandeau « projet préliminaire » puis le texte, passés par la même validation que l'admin. */
export function draftBlocks(banner: string, html: string) {
  return [blockSchema.parse({ type: 'rich_text', html: banner }), blockSchema.parse({ type: 'rich_text', html })];
}

/**
 * Amorce les projets de textes légaux dans le CMS, en BROUILLON uniquement.
 * Idempotent : une page déjà présente (même adresse et même langue) n'est jamais modifiée ni republiée,
 * pour ne pas écraser les corrections de l'équipe ou du conseil juridique.
 */
export async function seedLegalDrafts(db: Db): Promise<{ created: string[]; skipped: string[] }> {
  const created: string[] = [];
  const skipped: string[] = [];
  for (const { locale, banner, drafts } of SOURCES) {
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
          .values({ type: 'legal', slug: d.slug, locale, title: d.title, excerpt: d.excerpt, blocks: draftBlocks(banner, d.html), seo: { title: d.title, description: d.excerpt, noindex: false }, status: 'draft' })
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
  return { created, skipped };
}
