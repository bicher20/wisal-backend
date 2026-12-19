import { layout } from '../../shared/email/templates.js';
import { htmlToText } from '../../shared/email/design/text.js';
import { and, asc, desc, eq, lte, sql, type SQL } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import { cmsMenus, cmsPages, cmsPageVersions, contentEntryVersions, emailTemplates, listings, products } from '../../db/schema.js';
import { cmsTags, requestSiteRevalidation } from '../../shared/revalidate.js';
import { storage } from '../../shared/storage/storage.js';
import { AppError } from '../../shared/utils/AppError.js';
import { audit } from '../audit/audit.service.js';
import { mediaFor, uploadAsset } from '../mediatheque/mediatheque.service.js';
import { articlePath, listCategories as mediaCategories } from '../media/media.service.js';
import { cleanHtml, RUBRIC_PAGE_PREFIX, type Locale } from './cms.schema.js';

const MAX_VERSIONS = 30;
type Page = typeof cmsPages.$inferSelect;

function snapshot(p: Page) {
  return { title: p.title, slug: p.slug, excerpt: p.excerpt, coverKey: p.coverKey, rubric: p.rubric, city: p.city, blocks: p.blocks, seo: p.seo };
}

async function saveVersion(tx: DbOrTx, p: Page, actorId: string, kind: 'published' | 'draft' = 'published', snap: Record<string, unknown> = snapshot(p), version = p.version) {
  await tx.insert(cmsPageVersions).values({ pageId: p.id, version, snapshot: snap, kind, createdById: actorId });
  // On ne garde que les 30 dernières versions (brouillons compris)
  await tx.execute(sql`delete from cms_page_versions where page_id = ${p.id} and version <= ${version - MAX_VERSIONS}`);
}

/** Numéro de la prochaine version : brouillons et versions publiées partagent la même numérotation. */
async function nextVersion(tx: DbOrTx, p: Page): Promise<number> {
  const [r] = await tx.select({ v: sql<number>`coalesce(max(${cmsPageVersions.version}), 0)::int` }).from(cmsPageVersions).where(eq(cmsPageVersions.pageId, p.id));
  return Math.max(p.version, r?.v ?? 0) + 1;
}

/**
 * Page d'accueil de rubrique (« rubrique-finance »…) : exactement un bloc « Contenu de la rubrique » (simulateur, annuaire…),
 * que l'équipe place où elle veut parmi les blocs mais ne peut pas retirer.
 */
function checkRubricPage(type: string, slug: string | undefined, blocks: unknown) {
  if (type !== 'page' || !slug?.startsWith(RUBRIC_PAGE_PREFIX) || !Array.isArray(blocks)) return;
  const n = blocks.filter((b) => (b as { type?: string }).type === 'main').length;
  if (n !== 1) throw AppError.badRequest('VALIDATION_ERROR', 'Une page de rubrique contient exactement un bloc « Contenu de la rubrique ».');
}

export async function createPage(db: Db, data: Omit<typeof cmsPages.$inferInsert, 'id'>, actorId: string) {
  checkRubricPage(data.type, data.slug, data.blocks ?? []);
  const [exists] = await db.select({ id: cmsPages.id }).from(cmsPages).where(and(eq(cmsPages.type, data.type), eq(cmsPages.slug, data.slug), eq(cmsPages.locale, data.locale ?? 'fr')));
  if (exists) throw AppError.conflict('SLUG_TAKEN', 'Cette adresse est déjà utilisée dans cette langue.');
  return db.transaction(async (tx) => {
    const [p] = await tx.insert(cmsPages).values({ ...data, authorId: actorId, updatedById: actorId }).returning();
    await saveVersion(tx, p!, actorId);
    await audit(tx, { actorId, action: 'cms.page_created', targetType: 'cms_page', targetId: p!.id });
    return p!;
  });
}

export async function updatePage(db: Db, id: string, data: Partial<typeof cmsPages.$inferInsert>, actorId: string) {
  const updated = await db.transaction(async (tx) => {
    const [current] = await tx.select().from(cmsPages).where(eq(cmsPages.id, id)).for('update');
    if (!current) throw AppError.notFound('Page introuvable.');
    checkRubricPage(current.type, data.slug ?? current.slug, data.blocks ?? current.blocks);
    if (data.slug && data.slug !== current.slug) {
      const [exists] = await tx.select({ id: cmsPages.id }).from(cmsPages).where(and(eq(cmsPages.type, current.type), eq(cmsPages.slug, data.slug), eq(cmsPages.locale, current.locale)));
      if (exists) throw AppError.conflict('SLUG_TAKEN', 'Cette adresse est déjà utilisée dans cette langue.');
    }
    const [p] = await tx.update(cmsPages).set({ ...data, version: await nextVersion(tx, current), updatedById: actorId }).where(eq(cmsPages.id, id)).returning();
    await saveVersion(tx, p!, actorId);
    await audit(tx, { actorId, action: 'cms.page_updated', targetType: 'cms_page', targetId: id, meta: { version: p!.version } });
    return { page: p!, previousSlug: current.slug, wasPublished: current.status === 'published' };
  });
  // Page déjà en ligne modifiée : le site doit servir la nouvelle version (et oublier l'ancienne adresse)
  if (updated.wasPublished) await requestSiteRevalidation([...cmsTags(updated.page), ...cmsTags({ type: updated.page.type, slug: updated.previousSlug })]);
  return updated.page;
}

export async function listVersions(db: Db, id: string) {
  return db
    .select({ version: cmsPageVersions.version, kind: cmsPageVersions.kind, createdById: cmsPageVersions.createdById, createdAt: cmsPageVersions.createdAt })
    .from(cmsPageVersions)
    .where(eq(cmsPageVersions.pageId, id))
    .orderBy(desc(cmsPageVersions.version));
}

/**
 * Retour arrière : la version choisie devient une nouvelle version (l'historique n'est jamais réécrit).
 * `toDraft` : elle est rechargée dans le brouillon (rien ne change sur le site avant « Publier », comme Storyblok).
 */
export async function restoreVersion(db: Db, id: string, version: number, actorId: string, toDraft = false) {
  const [v] = await db.select().from(cmsPageVersions).where(and(eq(cmsPageVersions.pageId, id), eq(cmsPageVersions.version, version)));
  if (!v) throw AppError.notFound('Version introuvable.');
  if (toDraft) return saveDraft(db, id, v.snapshot as Partial<Page>, actorId);
  return updatePage(db, id, v.snapshot as Partial<Page>, actorId);
}

// ------------------------------------------------------------------ Brouillons (benchmark Storyblok / Webflow)

/** Champs modifiables d'une page portés par un brouillon. */
type Draft = ReturnType<typeof snapshot>;

/**
 * « Enregistrer le brouillon » : les modifications sont gardées (et versionnées) sans toucher au site.
 * Le brouillon part de la version en ligne (ou du brouillon précédent) et reçoit les champs envoyés.
 */
export async function saveDraft(db: Db, id: string, data: Partial<typeof cmsPages.$inferInsert>, actorId: string) {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(cmsPages).where(eq(cmsPages.id, id)).for('update');
    if (!current) throw AppError.notFound('Page introuvable.');
    const base: Draft = { ...snapshot(current), ...((current.draft as Partial<Draft> | null) ?? {}) };
    const draft: Draft = { ...base, ...Object.fromEntries(Object.entries(data).filter(([k]) => k in base)) } as Draft;
    checkRubricPage(current.type, draft.slug, draft.blocks);
    if (draft.slug !== current.slug) {
      const [exists] = await tx.select({ id: cmsPages.id }).from(cmsPages).where(and(eq(cmsPages.type, current.type), eq(cmsPages.slug, draft.slug), eq(cmsPages.locale, current.locale)));
      if (exists) throw AppError.conflict('SLUG_TAKEN', 'Cette adresse est déjà utilisée dans cette langue.');
    }
    const version = await nextVersion(tx, current);
    const [p] = await tx.update(cmsPages).set({ draft, draftUpdatedAt: new Date(), draftUpdatedById: actorId }).where(eq(cmsPages.id, id)).returning();
    await saveVersion(tx, p!, actorId, 'draft', draft, version);
    await audit(tx, { actorId, action: 'cms.draft_saved', targetType: 'cms_page', targetId: id, meta: { version } });
    return p!;
  });
}

/** « Publier » : le brouillon devient la version en ligne (nouvelle version publiée), puis le site est revalidé. */
export async function publishDraft(db: Db, id: string, actorId: string) {
  const [current] = await db.select().from(cmsPages).where(eq(cmsPages.id, id));
  if (!current) throw AppError.notFound('Page introuvable.');
  if (current.draft) {
    await updatePage(db, id, current.draft as Partial<Page>, actorId);
    await db.update(cmsPages).set({ draft: null, draftUpdatedAt: null, draftUpdatedById: null }).where(eq(cmsPages.id, id));
  }
  if (current.status !== 'published' || current.draft) return setPublication(db, id, 'publish', undefined, actorId);
  return getPageForAdmin(db, id);
}

/** « Abandonner le brouillon » : retour à la version en ligne (l'historique garde le brouillon). */
export async function discardDraft(db: Db, id: string, actorId: string) {
  const [p] = await db.update(cmsPages).set({ draft: null, draftUpdatedAt: null, draftUpdatedById: null }).where(eq(cmsPages.id, id)).returning();
  if (!p) throw AppError.notFound('Page introuvable.');
  await audit(db, { actorId, action: 'cms.draft_discarded', targetType: 'cms_page', targetId: id });
  return p;
}

/** Aperçu du brouillon enregistré (page /apercu du site, session du rédacteur) : brouillon, ou version en ligne s'il n'y en a pas. */
export async function draftPreview(db: Db, id: string) {
  const p = await getPageForAdmin(db, id);
  const d: Draft = { ...snapshot(p), ...((p.draft as Partial<Draft> | null) ?? {}) };
  return { slug: d.slug, type: p.type, title: d.title, blocks: d.blocks, isDraft: Boolean(p.draft), media: await mediaFor(db, d.blocks, d.coverKey, d.seo) };
}

export async function setPublication(db: Db, id: string, action: 'publish' | 'schedule' | 'unpublish' | 'archive', publishAt: Date | undefined, actorId: string) {
  const values =
    action === 'publish'
      ? { status: 'published' as const, publishedAt: new Date(), publishAt: null }
      : action === 'schedule'
        ? { status: 'scheduled' as const, publishAt: publishAt! }
        : action === 'unpublish'
          ? { status: 'draft' as const, publishAt: null }
          : { status: 'archived' as const, publishAt: null };
  const [p] = await db.update(cmsPages).set(values).where(eq(cmsPages.id, id)).returning();
  if (!p) throw AppError.notFound('Page introuvable.');
  await audit(db, { actorId, action: `cms.page_${action}`, targetType: 'cms_page', targetId: id, meta: publishAt ? { publishAt } : undefined });
  if (action !== 'schedule') await requestSiteRevalidation(cmsTags(p));
  return p;
}

/** Tâche planifiée : publie les pages programmées dont l'heure est venue. */
export async function publishScheduled(db: Db): Promise<number> {
  const rows = await db
    .update(cmsPages)
    .set({ status: 'published', publishedAt: sql`coalesce(${cmsPages.publishAt}, now())` })
    .where(and(eq(cmsPages.status, 'scheduled'), lte(cmsPages.publishAt, new Date())))
    .returning({ id: cmsPages.id, type: cmsPages.type, slug: cmsPages.slug });
  if (rows.length) await requestSiteRevalidation(rows.flatMap(cmsTags));
  return rows.length;
}

// ------------------------------------------------------------------ Lecture publique

const mediaUrl = (key: string | null | undefined) => (key ? { large: storage.publicUrl(`${key}-lg.webp`), small: storage.publicUrl(`${key}-sm.webp`) } : null);

function publicPage(p: Page) {
  return {
    isExample: p.isExample,
    type: p.type,
    slug: p.slug,
    locale: p.locale,
    title: p.title,
    excerpt: p.excerpt,
    cover: mediaUrl(p.coverKey),
    rubric: p.rubric,
    city: p.city,
    blocks: p.blocks,
    seo: p.seo,
    publishedAt: p.publishedAt,
    updatedAt: p.updatedAt,
    version: p.version,
  };
}

/**
 * Page publique dans une langue.
 * Règle de repli : si la langue demandée n'existe pas (ou n'est pas publiée) et que `fallback` est vrai, on renvoie la version
 * française avec `requestedLocale` ; sinon 404. Les pages légales n'utilisent pas le repli (texte juridique propre à chaque langue).
 * `availableLocales` liste les langues consultables pour le sélecteur de langue.
 */
export async function getPublishedPage(db: Db, type: Page['type'], slug: string, preview = false, locale: Locale = 'fr', fallback = false) {
  const rows = await db.select().from(cmsPages).where(and(eq(cmsPages.type, type), eq(cmsPages.slug, slug)));
  const visible = rows.filter((r) => preview || r.status === 'published');
  const order: Locale[] = fallback && locale !== 'fr' ? [locale, 'fr'] : [locale];
  const p = order.map((l) => visible.find((r) => r.locale === l)).find(Boolean);
  if (!p) throw AppError.notFound('Page introuvable.');
  return {
    ...publicPage(p),
    // Texte alternatif, point focal, version et adresses des images et vidéos citées (médiathèque)
    media: await mediaFor(db, p.blocks, p.coverKey, p.seo),
    availableLocales: visible.map((r) => r.locale).sort(),
    ...(p.locale !== locale ? { requestedLocale: locale } : {}),
    ...(preview ? { status: p.status } : {}),
  };
}

export async function listPublished(db: Db, f: { type: Page['type']; locale?: Locale | undefined; rubric?: string | undefined; city?: string | undefined; page: number; perPage: number }) {
  const where: SQL[] = [eq(cmsPages.type, f.type), eq(cmsPages.status, 'published'), eq(cmsPages.locale, f.locale ?? 'fr')];
  if (f.rubric) where.push(eq(cmsPages.rubric, f.rubric as NonNullable<Page['rubric']>));
  if (f.city) where.push(sql`lower(${cmsPages.city}) = ${f.city.toLowerCase()}`);
  const rows = await db.select().from(cmsPages).where(and(...where)).orderBy(desc(cmsPages.publishedAt)).limit(f.perPage).offset((f.page - 1) * f.perPage);
  return rows.map((p) => ({ slug: p.slug, locale: p.locale, title: p.title, excerpt: p.excerpt, cover: mediaUrl(p.coverKey), rubric: p.rubric, city: p.city, publishedAt: p.publishedAt }));
}

export async function adminListPages(db: Db, type?: Page['type'], locale?: Locale) {
  const where: SQL[] = [];
  if (type) where.push(eq(cmsPages.type, type));
  if (locale) where.push(eq(cmsPages.locale, locale));
  return db.select({ id: cmsPages.id, type: cmsPages.type, slug: cmsPages.slug, locale: cmsPages.locale, title: cmsPages.title, status: cmsPages.status, publishAt: cmsPages.publishAt, version: cmsPages.version, updatedAt: cmsPages.updatedAt, isExample: cmsPages.isExample }).from(cmsPages).where(where.length ? and(...where) : undefined).orderBy(desc(cmsPages.updatedAt));
}

export async function getPageForAdmin(db: Db, id: string) {
  const [p] = await db.select().from(cmsPages).where(eq(cmsPages.id, id));
  if (!p) throw AppError.notFound('Page introuvable.');
  return p;
}

// ------------------------------------------------------------------ Menus, médias, emails

/** `exists` faux : menu jamais enregistré, le site affiche alors son menu par défaut. */
export async function getMenu(db: Db, key: string) {
  const [m] = await db.select().from(cmsMenus).where(eq(cmsMenus.key, key));
  const exists = Boolean(m?.isPublished);
  return { key, items: exists ? m!.items : [], exists, updatedAt: m?.updatedAt ?? null };
}

/** Menu pour l'admin : version en ligne + brouillon éventuel. */
export async function getMenuForAdmin(db: Db, key: string) {
  const [m] = await db.select().from(cmsMenus).where(eq(cmsMenus.key, key));
  return { key, items: m?.items ?? [], exists: Boolean(m?.isPublished), updatedAt: m?.updatedAt ?? null, draft: (m?.draft as unknown[] | null) ?? null, draftUpdatedAt: m?.draftUpdatedAt ?? null, draftUpdatedById: m?.draftUpdatedById ?? null };
}

/** Brouillon de menu : gardé sans toucher au site ; « Publier » l'applique (setMenu, historique et revalidation). */
export async function saveMenuDraft(db: Db, key: string, items: unknown[], actorId: string) {
  await db
    .insert(cmsMenus)
    .values({ key, items: [], isPublished: false, draft: items, draftUpdatedAt: new Date(), draftUpdatedById: actorId })
    .onConflictDoUpdate({ target: cmsMenus.key, set: { draft: items, draftUpdatedAt: new Date(), draftUpdatedById: actorId } });
  // Un menu jamais publié reste « non publié » (isPublished faux) : le site garde son menu par défaut
  await audit(db, { actorId, action: 'cms.menu_draft_saved', targetType: 'menu', targetId: key });
  return getMenuForAdmin(db, key);
}

export async function publishMenuDraft(db: Db, key: string, actorId: string, parse: (v: unknown) => unknown[]) {
  const [m] = await db.select().from(cmsMenus).where(eq(cmsMenus.key, key));
  if (!m?.draft) throw AppError.conflict('NO_DRAFT', 'Aucun brouillon à publier.');
  await setMenu(db, key, parse({ items: m.draft }), actorId);
  await db.update(cmsMenus).set({ draft: null, draftUpdatedAt: null, draftUpdatedById: null }).where(eq(cmsMenus.key, key));
  return getMenuForAdmin(db, key);
}

export async function discardMenuDraft(db: Db, key: string, actorId: string) {
  await db.update(cmsMenus).set({ draft: null, draftUpdatedAt: null, draftUpdatedById: null }).where(eq(cmsMenus.key, key));
  await audit(db, { actorId, action: 'cms.menu_draft_discarded', targetType: 'menu', targetId: key });
  return getMenuForAdmin(db, key);
}

/** Historique des menus : même table que les libellés (clé « menu:<clé> »). */
const menuHistoryKey = (key: string) => `menu:${key}`;

export async function setMenu(db: Db, key: string, items: unknown[], actorId: string) {
  await db.transaction(async (tx) => {
    await tx.insert(cmsMenus).values({ key, items, updatedById: actorId }).onConflictDoUpdate({ target: cmsMenus.key, set: { items, isPublished: true, updatedById: actorId } });
    const hk = menuHistoryKey(key);
    const [last] = await tx.select({ v: sql<number>`coalesce(max(${contentEntryVersions.version}), 0)::int` }).from(contentEntryVersions).where(eq(contentEntryVersions.key, hk));
    const version = (last?.v ?? 0) + 1;
    await tx.insert(contentEntryVersions).values({ key: hk, version, value: { items }, createdById: actorId });
    await tx.execute(sql`delete from content_entry_versions where key = ${hk} and version <= ${version - MAX_VERSIONS}`);
    await audit(tx, { actorId, action: 'cms.menu_updated', targetType: 'menu', targetId: key, meta: { version } });
  });
  await requestSiteRevalidation(['cms-menus']);
  return getMenu(db, key);
}

export async function listMenuVersions(db: Db, key: string) {
  const rows = await db.select().from(contentEntryVersions).where(eq(contentEntryVersions.key, menuHistoryKey(key))).orderBy(desc(contentEntryVersions.version));
  return rows.map((r) => ({ version: r.version, items: (r.value as { items: unknown[] } | null)?.items ?? [], createdById: r.createdById, createdAt: r.createdAt }));
}

export async function restoreMenuVersion(db: Db, key: string, version: number, actorId: string, parse: (v: unknown) => unknown[]) {
  const [v] = await db.select().from(contentEntryVersions).where(and(eq(contentEntryVersions.key, menuHistoryKey(key)), eq(contentEntryVersions.version, version)));
  if (!v) throw AppError.notFound('Version introuvable.');
  return setMenu(db, key, parse(v.value), actorId);
}

/** Image envoyée depuis un champ du CMS : enregistrée dans la médiathèque (réutilisable, remplaçable partout). */
export async function uploadMedia(db: Db, buffer: Buffer, actorId: string) {
  const a = await uploadAsset(db, buffer, 'image', {}, actorId);
  return { key: a.key, large: a.large, small: a.small, width: a.width, height: a.height };
}

/** Modèle d'email modifié dans l'admin, avec variables {{prenom}} remplacées (valeurs échappées), dans l'enveloppe commune. Sinon null (texte par défaut). */
export async function renderEmailTemplate(db: DbOrTx, key: string, vars: Record<string, string>): Promise<{ subject: string; html: string; text: string } | null> {
  const [t] = await db.select().from(emailTemplates).where(eq(emailTemplates.key, key));
  if (!t) return null;
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
  const fill = (s: string, escape: boolean) => s.replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, k: string) => (k in vars ? (escape ? esc(vars[k]!) : vars[k]!) : ''));
  const body = cleanHtml(fill(t.body, true));
  const subject = fill(t.subject, false);
  // Même enveloppe que les e-mails par défaut (logo, mise en page, pied de page) ; version texte soignée
  return { subject, html: layout(subject, body), text: htmlToText(body) };
}

export async function setEmailTemplate(db: Db, key: string, subject: string, body: string, actorId: string) {
  await db.insert(emailTemplates).values({ key, subject, body, updatedById: actorId }).onConflictDoUpdate({ target: emailTemplates.key, set: { subject, body, updatedById: actorId } });
  await audit(db, { actorId, action: 'cms.email_template_updated', targetType: 'email_template', targetId: key });
}

export async function resetEmailTemplate(db: Db, key: string, actorId: string) {
  await db.delete(emailTemplates).where(eq(emailTemplates.key, key));
  await audit(db, { actorId, action: 'cms.email_template_reset', targetType: 'email_template', targetId: key });
}

// ------------------------------------------------------------------ SEO : pages ville et plan du site

export const CITY_PAGE_MIN_LISTINGS = 5;

/** Combinaisons rubrique × ville : indexables seulement à partir de 5 annonces actives (sinon noindex). */
export async function cityPages(db: Db) {
  const rows = await db
    .select({ rubric: listings.rubric, city: listings.city, n: sql<number>`count(*)::int` })
    .from(listings)
    .where(and(eq(listings.status, 'published'), sql`${listings.expiresAt} > now()`))
    .groupBy(listings.rubric, listings.city)
    .orderBy(asc(listings.rubric), desc(sql`count(*)`));
  return rows.map((r) => ({ ...r, indexable: r.n >= CITY_PAGE_MIN_LISTINGS }));
}

/** Données du plan du site (le front génère sitemap.xml) : URL relatives et date de dernière modification. */
export async function sitemapEntries(db: Db) {
  const pages = await db.select({ type: cmsPages.type, slug: cmsPages.slug, locale: cmsPages.locale, updatedAt: cmsPages.updatedAt, seo: cmsPages.seo }).from(cmsPages).where(eq(cmsPages.status, 'published'));
  // Pages légales à la racine (/mentions-legales, /confidentialite…) ; autres langues que le français préfixées (/ar/…)
  // Articles et guides : adresses de Wisal Media (/media/…, /media/guides/…)
  const prefix: Record<string, string> = { page: '', faq: '/faq/', city: '/villes/', legal: '/' };
  const lang = (l: string) => (l === 'fr' ? '' : `/${l}`);
  const pagePath = (type: string, slug: string) => (type === 'article' || type === 'guide' ? articlePath(type, slug) : `${prefix[type]}${slug}`);
  const live = await db.select({ rubric: listings.rubric, slug: listings.slug, updatedAt: listings.updatedAt }).from(listings).where(and(eq(listings.status, 'published'), sql`${listings.expiresAt} > now()`));
  const prods = await db.select({ slug: products.slug, updatedAt: products.updatedAt }).from(products).where(eq(products.status, 'published'));
  const cities = (await cityPages(db)).filter((c) => c.indexable);
  const citySlug = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return [
    // Pages de rubrique (« rubrique-finance ») : sections de /finance…, déjà dans le plan du site
    ...pages.filter((p) => !(p.seo as { noindex?: boolean }).noindex && !(p.type === 'page' && p.slug.startsWith(RUBRIC_PAGE_PREFIX))).map((p) => ({ path: p.type === 'page' && p.slug === 'accueil' ? lang(p.locale) || '/' : `${lang(p.locale)}${pagePath(p.type, p.slug)}`, lastmod: p.updatedAt, locale: p.locale })),
    ...(await mediaCategories(db)).filter((c) => c.count > 0).map((c) => ({ path: `/media/categorie/${c.slug}`, lastmod: null })),
    ...live.map((l) => ({ path: `/${l.rubric}/annonce/${l.slug}`, lastmod: l.updatedAt })),
    ...prods.map((p) => ({ path: `/equip/produit/${p.slug}`, lastmod: p.updatedAt })),
    ...cities.map((c) => ({ path: `/${c.rubric}/${citySlug(c.city)}`, lastmod: null })),
  ];
}
