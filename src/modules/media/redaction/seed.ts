import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Db } from '../../../db/client.js';
import { cmsPages, mediaCategories, users } from '../../../db/schema.js';
import { blockSchema, seoSchema } from '../../cms/cms.schema.js';
import { createPage, setPublication } from '../../cms/cms.service.js';
import { uploadAsset } from '../../mediatheque/mediatheque.service.js';
import { metaInput } from '../media.schema.js';
import { setMeta } from '../media.service.js';
import { ARTICLES_REDIGES, type ArticleRedige } from './articles.js';

const NOTE = 'Information générale, à jour à la date de publication. Elle ne remplace pas l’avis de l’Ordre, de l’administration ou d’un professionnel du droit ou du chiffre.';

/** Espace insécable avant « : ; ? ! » » et après « « » : la ponctuation ne passe jamais seule à la ligne. */
export const insecable = (t: string) => t.replace(/ (?=[:;?!»])/g, '\u00a0').replace(/« /g, '«\u00a0').replace(/(\d) (?=\d{3}|DH|%)/g, '$1\u00a0');

/** Blocs d'un article, passés par la même validation (nettoyage du texte) que ceux saisis dans l'admin. */
export const articleBlocks = (a: ArticleRedige) => [
  blockSchema.parse({ type: 'rich_text', html: insecable(a.corps) }),
  blockSchema.parse({ type: 'faq', title: 'Questions fréquentes', items: a.faq.map((f) => ({ question: insecable(f.question), answer: insecable(f.answer) })) }),
  blockSchema.parse({ type: 'notice', label: 'À savoir', text: NOTE }),
  blockSchema.parse({ type: 'cta', ...a.cta }),
];
/** Sources, puis crédit de la photo : auteur et licence sont exigés par les licences Creative Commons. */
export const articleSources = (a: ArticleRedige) => [...a.sources, { label: `Photo : ${a.photo.credit}, recadrée (Wikimedia Commons)`, url: a.photo.page }];

/**
 * Installe les articles rédigés. Relançable : un article déjà présent, même modifié ou dépublié par l'équipe, n'est jamais touché. Signés
 * « Rédaction Wisal » (aucun auteur nommé). `publish: false` : en brouillon, à relire dans l'admin.
 */
export async function seedArticles(db: Db, opts: { publish?: boolean; dossier?: string } = {}): Promise<{ created: string[]; skipped: string[] }> {
  const publish = opts.publish ?? true;
  const dossier = opts.dossier ?? path.resolve('assets/articles');
  // Acteur du journal : le plus ancien membre actif de l'équipe
  const [acteur] = await db.select({ id: users.id }).from(users).where(and(eq(users.kind, 'staff'), eq(users.status, 'active'))).orderBy(asc(users.createdAt)).limit(1);
  if (!acteur) throw new Error('Aucun membre de l’équipe : créez d’abord le compte super admin (create-super-admin.js).');
  const presents = new Set((await db.select({ slug: cmsPages.slug }).from(cmsPages).where(and(inArray(cmsPages.type, ['article', 'guide']), inArray(cmsPages.slug, ARTICLES_REDIGES.map((a) => a.slug))))).map((r) => r.slug));
  const rubriques = new Map((await db.select({ id: mediaCategories.id, slug: mediaCategories.slug }).from(mediaCategories)).map((c) => [c.slug, c.id]));
  const created: string[] = [];
  const skipped: string[] = [];
  for (const a of ARTICLES_REDIGES) {
    if (presents.has(a.slug)) {
      skipped.push(a.slug);
      continue;
    }
    const photo = await uploadAsset(db, await readFile(path.join(dossier, `${a.photo.fichier}.jpg`)), 'image', { title: a.photo.alt, alt: a.photo.alt }, acteur.id, { droits: `${a.photo.credit}, ${a.photo.page}` });
    const page = await createPage(db, { type: a.type, slug: a.slug, title: insecable(a.title), excerpt: insecable(a.excerpt), coverKey: photo.key, rubric: a.rubric, city: a.city, blocks: articleBlocks(a), seo: seoSchema.parse({ ...a.seo, noindex: false }) }, acteur.id);
    await setMeta(db, page.id, metaInput.parse({ categoryId: rubriques.get(a.category) ?? null, tags: a.tags, sources: articleSources(a), featured: a.featured ?? false }), acteur.id);
    // Sans auteur : le site affiche « Rédaction Wisal » au lieu du nom d'une personne qui n'a pas écrit l'article
    await db.update(cmsPages).set({ authorId: null }).where(eq(cmsPages.id, page.id));
    if (publish) await setPublication(db, page.id, 'publish', undefined, acteur.id);
    created.push(a.slug);
  }
  return { created, skipped };
}
