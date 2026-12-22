import { and, eq } from 'drizzle-orm';
import type { Db } from '../../../db/client.js';
import { cmsPages, cmsPageVersions } from '../../../db/schema.js';
import { blockSchema, type Locale } from '../cms.schema.js';
import { LEGACY_DRAFT_BANNER_AR, LEGACY_PROVISIONAL_BANNER_AR, LEGAL_AR } from './ar.js';
import { LEGACY_DRAFT_BANNER_FR, LEGACY_PROVISIONAL_BANNER_FR, LEGAL_FR } from './fr.js';
import { cmsTags, requestSiteRevalidation } from '../../../shared/revalidate.js';
import type { LegalDraft } from './types.js';

/** Adresses des textes légaux, identiques en français et en arabe (le site sert l'arabe sous /ar/<adresse>). */
export const LEGAL_SLUGS = ['mentions-legales', 'confidentialite', 'conditions', 'cookies', 'cgv'] as const;

const SOURCES: { locale: Locale; legacyBanners: string[]; drafts: LegalDraft[] }[] = [
  { locale: 'fr', legacyBanners: [LEGACY_PROVISIONAL_BANNER_FR, LEGACY_DRAFT_BANNER_FR], drafts: LEGAL_FR },
  { locale: 'ar', legacyBanners: [LEGACY_PROVISIONAL_BANNER_AR, LEGACY_DRAFT_BANNER_AR], drafts: LEGAL_AR },
];

/** Blocs CMS d'un texte légal définitif : un seul bloc de texte, passé par la même validation (nettoyage) que l'admin. */
export function legalBlocks(html: string) {
  return [blockSchema.parse({ type: 'rich_text', html })];
}

/** Vrai si la page porte encore un ancien bandeau « projet préliminaire » ou « version provisoire » (texte jamais validé). */
function hasLegacyBanner(blocks: unknown, legacyBanners: string[]): boolean {
  const first = Array.isArray(blocks) ? (blocks[0] as { type?: string; html?: unknown } | undefined) : undefined;
  if (first?.type !== 'rich_text' || typeof first.html !== 'string') return false;
  const html = first.html;
  // Comparaison sur le texte nettoyé (le nettoyage peut avoir normalisé les guillemets ou espaces du bandeau)
  const norm = (s: string) => blockSchema.parse({ type: 'rich_text', html: s }) as { html: string };
  return legacyBanners.some((b) => norm(b).html === html || html === b);
}

/**
 * Amorce les textes légaux définitifs (v1 du 21/12/2026, FR + AR) dans le CMS, PUBLIÉS et sans bandeau.
 * - Page absente : créée et publiée.
 * - Page encore marquée d'un ancien bandeau (projet préliminaire du 17/12 ou version provisoire du 19/12) : remplacée par
 *   le texte définitif et publiée, en nouvelle version (l'ancienne reste restaurable dans l'historique de la page).
 * - Page sans ancien bandeau (déjà validée ou corrigée par l'équipe dans l'admin) : jamais modifiée.
 * Idempotent. `publish: false` (tests, environnement de recette) crée les pages absentes en brouillon.
 */
export async function seedLegalDrafts(db: Db, opts: { publish?: boolean } = {}): Promise<{ created: string[]; upgraded: string[]; skipped: string[] }> {
  const publish = opts.publish ?? true;
  const created: string[] = [];
  const upgraded: string[] = [];
  const skipped: string[] = [];
  for (const { locale, legacyBanners, drafts } of SOURCES) {
    for (const d of drafts) {
      const key = `${locale}/${d.slug}`;
      const blocks = legalBlocks(d.html);
      const seo = { title: d.title, description: d.excerpt, noindex: false };
      const [existing] = await db.select().from(cmsPages).where(and(eq(cmsPages.type, 'legal'), eq(cmsPages.slug, d.slug), eq(cmsPages.locale, locale)));
      if (existing && !hasLegacyBanner(existing.blocks, legacyBanners)) {
        skipped.push(key);
        continue;
      }
      await db.transaction(async (tx) => {
        const [p] = existing
          ? await tx
              .update(cmsPages)
              .set({ title: d.title, excerpt: d.excerpt, blocks, seo, status: 'published', publishedAt: new Date(), version: existing.version + 1, updatedAt: new Date() })
              .where(eq(cmsPages.id, existing.id))
              .returning()
          : await tx
              .insert(cmsPages)
              .values({ type: 'legal', slug: d.slug, locale, title: d.title, excerpt: d.excerpt, blocks, seo, ...(publish ? { status: 'published' as const, publishedAt: new Date() } : { status: 'draft' as const }) })
              .returning();
        await tx.insert(cmsPageVersions).values({
          pageId: p!.id,
          version: p!.version,
          snapshot: { title: p!.title, slug: p!.slug, excerpt: p!.excerpt, coverKey: p!.coverKey, rubric: p!.rubric, city: p!.city, blocks: p!.blocks, seo: p!.seo },
        });
      });
      (existing ? upgraded : created).push(key);
    }
  }
  const changed = [...created.filter(() => publish), ...upgraded];
  if (changed.length) {
    const slugs = [...new Set(changed.map((k) => k.split('/')[1]!))];
    await requestSiteRevalidation([...slugs.flatMap((slug) => cmsTags({ type: 'legal', slug })), 'sitemap']);
  }
  return { created, upgraded, skipped };
}
