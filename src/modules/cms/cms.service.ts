import { and, asc, desc, eq, lte, sql, type SQL } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import { cmsMenus, cmsPages, cmsPageVersions, contentEntryVersions, listings, products } from '../../db/schema.js';
import { cmsTags, requestSiteRevalidation } from '../../shared/revalidate.js';
import { storage } from '../../shared/storage/storage.js';
import { AppError } from '../../shared/utils/AppError.js';
import { logger } from '../../shared/utils/logger.js';
import { audit } from '../audit/audit.service.js';
import { fillShared, refreshContentCache } from '../content/content.service.js';
import { mediaFor, retenirMedias, uploadAsset } from '../mediatheque/mediatheque.service.js';
import { articlePath, listCategories as mediaCategories } from '../media/media.service.js';
import { nouvelleAdresse, pageDeplacee } from './cms.adresses.js';
import { RUBRIC_PAGE_PREFIX, type BasePage, type Locale } from './cms.schema.js';
import { legalTokensFor, resolveLegalHtml } from '../site/site.service.js';

const MAX_VERSIONS = 30;
type Page = typeof cmsPages.$inferSelect;

function snapshot(p: Page) {
  return { title: p.title, slug: p.slug, excerpt: p.excerpt, coverKey: p.coverKey, rubric: p.rubric, city: p.city, blocks: p.blocks, seo: p.seo };
}

async function saveVersion(tx: DbOrTx, p: Page, actorId: string | null, kind: 'published' | 'draft' = 'published', snap: Record<string, unknown> = snapshot(p), version = p.version) {
  await tx.insert(cmsPageVersions).values({ pageId: p.id, version, snapshot: snap, kind, createdById: actorId });
  // On ne garde que les 30 dernières versions (brouillons compris), plus la dernière version publiée sous chaque ancienne
  // adresse : elle permet de rediriger les liens déjà partagés (cms.adresses.ts)
  await tx.execute(sql`
    delete from cms_page_versions v where v.page_id = ${p.id} and v.version <= ${version - MAX_VERSIONS}
      and not (v.kind = 'published' and v.snapshot->>'slug' <> ${p.slug}
        and v.version = (select max(w.version) from cms_page_versions w where w.page_id = v.page_id and w.kind = 'published' and w.snapshot->>'slug' = v.snapshot->>'slug'))`);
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
    await retenirMedias(tx, data);
    const [p] = await tx.insert(cmsPages).values({ ...data, authorId: actorId, updatedById: actorId }).returning();
    await saveVersion(tx, p!, actorId);
    await audit(tx, { actorId, action: 'cms.page_created', targetType: 'cms_page', targetId: p!.id });
    return p!;
  });
}

/**
 * Contrôle « deux rédacteurs sur la même page » (A10-7) : `base` est l'état lu à l'ouverture de l'éditeur. S'il a changé
 * (brouillon enregistré, page publiée), l'enregistrement est refusé au lieu d'effacer le travail de l'autre.
 * Absent (ancien écran d'admin) : aucun contrôle, comme avant.
 */
function verifierBase(current: Page, base: BasePage | undefined) {
  if (!base) return;
  if (base.version === current.version && (base.draftUpdatedAt?.getTime() ?? null) === (current.draftUpdatedAt?.getTime() ?? null)) return;
  throw new AppError(409, 'PAGE_CHANGED', 'Cette page a été modifiée depuis que vous l’avez ouverte. Rechargez-la avant d’enregistrer ; l’historique garde toutes les versions.', {
    version: current.version,
    draftUpdatedAt: current.draftUpdatedAt,
    draftUpdatedById: current.draftUpdatedById,
    updatedById: current.updatedById,
  });
}

async function verrouillerPage(tx: DbOrTx, id: string): Promise<Page> {
  const [current] = await tx.select().from(cmsPages).where(eq(cmsPages.id, id)).for('update');
  if (!current) throw AppError.notFound('Page introuvable.');
  return current;
}

/** Applique des champs à la page (nouvelle version publiée), dans la transaction de l'appelant. */
async function appliquer(tx: DbOrTx, current: Page, data: Partial<typeof cmsPages.$inferInsert>, actorId: string | null): Promise<Page> {
  checkRubricPage(current.type, data.slug ?? current.slug, data.blocks ?? current.blocks);
  if (data.slug && data.slug !== current.slug) {
    const [exists] = await tx.select({ id: cmsPages.id }).from(cmsPages).where(and(eq(cmsPages.type, current.type), eq(cmsPages.slug, data.slug), eq(cmsPages.locale, current.locale)));
    if (exists) throw AppError.conflict('SLUG_TAKEN', 'Cette adresse est déjà utilisée dans cette langue.');
  }
  await retenirMedias(tx, data, current);
  const [p] = await tx.update(cmsPages).set({ ...data, version: await nextVersion(tx, current), updatedById: actorId }).where(eq(cmsPages.id, current.id)).returning();
  await saveVersion(tx, p!, actorId);
  await audit(tx, { actorId, action: 'cms.page_updated', targetType: 'cms_page', targetId: current.id, meta: { version: p!.version } });
  return p!;
}

/** Étiquettes à revalider quand une page en ligne change : la page, et son ancienne adresse. */
const tagsApres = (avant: Page, apres: Page) => [...cmsTags(apres), ...(avant.status === 'published' ? cmsTags({ type: apres.type, slug: avant.slug }) : [])];

export async function updatePage(db: Db, id: string, data: Partial<typeof cmsPages.$inferInsert>, actorId: string, base?: BasePage) {
  const { avant, page } = await db.transaction(async (tx) => {
    const avant = await verrouillerPage(tx, id);
    verifierBase(avant, base);
    return { avant, page: await appliquer(tx, avant, data, actorId) };
  });
  // Page déjà en ligne modifiée : le site doit servir la nouvelle version (et oublier l'ancienne adresse)
  if (avant.status === 'published') await requestSiteRevalidation(tagsApres(avant, page));
  return page;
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
export async function restoreVersion(db: Db, id: string, version: number, actorId: string, toDraft = false, base?: BasePage) {
  const [v] = await db.select().from(cmsPageVersions).where(and(eq(cmsPageVersions.pageId, id), eq(cmsPageVersions.version, version)));
  if (!v) throw AppError.notFound('Version introuvable.');
  if (toDraft) return saveDraft(db, id, v.snapshot as Partial<Page>, actorId, base);
  return updatePage(db, id, v.snapshot as Partial<Page>, actorId, base);
}

// ------------------------------------------------------------------ Brouillons (benchmark Storyblok / Webflow)

/** Champs modifiables d'une page portés par un brouillon. */
type Draft = ReturnType<typeof snapshot>;

/**
 * « Enregistrer le brouillon » : les modifications sont gardées (et versionnées) sans toucher au site.
 * Le brouillon part de la version en ligne (ou du brouillon précédent) et reçoit les champs envoyés.
 */
export async function saveDraft(db: Db, id: string, data: Partial<typeof cmsPages.$inferInsert>, actorId: string, etat?: BasePage) {
  return db.transaction(async (tx) => {
    const current = await verrouillerPage(tx, id);
    verifierBase(current, etat);
    const base: Draft = { ...snapshot(current), ...((current.draft as Partial<Draft> | null) ?? {}) };
    const draft: Draft = { ...base, ...Object.fromEntries(Object.entries(data).filter(([k]) => k in base)) } as Draft;
    checkRubricPage(current.type, draft.slug, draft.blocks);
    if (draft.slug !== current.slug) {
      const [exists] = await tx.select({ id: cmsPages.id }).from(cmsPages).where(and(eq(cmsPages.type, current.type), eq(cmsPages.slug, draft.slug), eq(cmsPages.locale, current.locale)));
      if (exists) throw AppError.conflict('SLUG_TAKEN', 'Cette adresse est déjà utilisée dans cette langue.');
    }
    await retenirMedias(tx, draft, current);
    const version = await nextVersion(tx, current);
    const [p] = await tx.update(cmsPages).set({ draft, draftUpdatedAt: new Date(), draftUpdatedById: actorId }).where(eq(cmsPages.id, id)).returning();
    await saveVersion(tx, p!, actorId, 'draft', draft, version);
    await audit(tx, { actorId, action: 'cms.draft_saved', targetType: 'cms_page', targetId: id, meta: { version } });
    return p!;
  });
}

const SANS_BROUILLON = { draft: null, draftUpdatedAt: null, draftUpdatedById: null };
/** Date de première mise en ligne : jamais remplacée par une republication (A04-8) ; `updatedAt` suit les modifications. */
const premierePublication = (defaut: SQL) => sql`coalesce(${cmsPages.publishedAt}, ${defaut})`;

/**
 * « Publier » : le brouillon devient la version en ligne (nouvelle version publiée), puis le site est revalidé. Tout se fait
 * dans une transaction : un brouillon enregistré au même moment n'est ni perdu ni publié à moitié.
 */
export async function publishDraft(db: Db, id: string, actorId: string, base?: BasePage) {
  const r = await db.transaction(async (tx) => {
    const avant = await verrouillerPage(tx, id);
    verifierBase(avant, base);
    if (avant.status === 'published' && !avant.draft) return { page: avant, tags: [] };
    if (avant.draft) await appliquer(tx, avant, avant.draft as Partial<Page>, actorId);
    const [page] = await tx.update(cmsPages).set({ ...SANS_BROUILLON, status: 'published', publishedAt: premierePublication(sql`now()`), publishAt: null }).where(eq(cmsPages.id, id)).returning();
    await audit(tx, { actorId, action: 'cms.page_publish', targetType: 'cms_page', targetId: id });
    return { page: page!, tags: tagsApres(avant, page!) };
  });
  if (r.tags.length) await requestSiteRevalidation(r.tags);
  return r.page;
}

/** « Abandonner le brouillon » : retour à la version en ligne (l'historique garde le brouillon). */
export async function discardDraft(db: Db, id: string, actorId: string, base?: BasePage) {
  return db.transaction(async (tx) => {
    verifierBase(await verrouillerPage(tx, id), base);
    const [p] = await tx.update(cmsPages).set(SANS_BROUILLON).where(eq(cmsPages.id, id)).returning();
    await audit(tx, { actorId, action: 'cms.draft_discarded', targetType: 'cms_page', targetId: id });
    return p!;
  });
}

/** Aperçu du brouillon enregistré (page /apercu du site, session du rédacteur) : brouillon, ou version en ligne s'il n'y en a pas. */
export async function draftPreview(db: Db, id: string) {
  const p = await getPageForAdmin(db, id);
  await refreshContentCache(db);
  const d: Draft = { ...snapshot(p), ...((p.draft as Partial<Draft> | null) ?? {}) };
  return { slug: d.slug, type: p.type, title: d.title, blocks: withPromise(d.blocks), isDraft: Boolean(p.draft), media: await mediaFor(db, d.blocks, d.coverKey, d.seo) };
}

export async function setPublication(db: Db, id: string, action: 'publish' | 'schedule' | 'unpublish' | 'archive', publishAt: Date | undefined, actorId: string) {
  const values =
    action === 'publish'
      ? { status: 'published' as const, publishedAt: premierePublication(sql`now()`), publishAt: null }
      : action === 'schedule'
        ? { status: 'scheduled' as const, publishAt: publishAt! }
        : action === 'unpublish'
          ? { status: 'draft' as const, publishAt: null }
          : { status: 'archived' as const, publishAt: null };
  const p = await db.transaction(async (tx) => {
    const current = await verrouillerPage(tx, id);
    // Programmer une page en ligne la retirait du site jusqu'à la date (A04-1)
    if (action === 'schedule' && current.status === 'published') throw AppError.conflict('ALREADY_PUBLISHED', 'Cette page est déjà en ligne : la programmer la retirerait du site. Publiez la modification maintenant, ou dépubliez d’abord la page.');
    const [u] = await tx.update(cmsPages).set(values).where(eq(cmsPages.id, id)).returning();
    await audit(tx, { actorId, action: `cms.page_${action}`, targetType: 'cms_page', targetId: id, meta: publishAt ? { publishAt } : undefined });
    return u!;
  });
  if (action !== 'schedule') await requestSiteRevalidation(cmsTags(p));
  return p;
}

/**
 * Tâche planifiée : publie les pages programmées dont l'heure est venue, avec leur dernier brouillon enregistré (A04-1) :
 * il a pu être écrit avant ou après la programmation. Une page en erreur (adresse prise entre-temps…) reste programmée,
 * est journalisée et n'empêche pas les autres de sortir.
 */
export async function publishScheduled(db: Db): Promise<number> {
  const dues = await db.select({ id: cmsPages.id }).from(cmsPages).where(and(eq(cmsPages.status, 'scheduled'), lte(cmsPages.publishAt, new Date())));
  const tags: string[] = [];
  let n = 0;
  for (const { id } of dues) {
    try {
      const page = await db.transaction(async (tx) => {
        const avant = await verrouillerPage(tx, id);
        // Reprogrammée, dépubliée ou publiée à la main depuis la lecture de la liste
        if (avant.status !== 'scheduled' || !avant.publishAt || avant.publishAt > new Date()) return null;
        if (avant.draft) await appliquer(tx, avant, avant.draft as Partial<Page>, avant.draftUpdatedById);
        const [p] = await tx.update(cmsPages).set({ ...SANS_BROUILLON, status: 'published', publishedAt: premierePublication(sql`${cmsPages.publishAt}`) }).where(eq(cmsPages.id, id)).returning();
        await audit(tx, { actorId: null, action: 'cms.page_publish', targetType: 'cms_page', targetId: id, meta: { scheduledFor: avant.publishAt } });
        return p!;
      });
      if (!page) continue;
      n++;
      tags.push(...cmsTags(page));
    } catch (err) {
      logger.error({ err, pageId: id }, 'Publication programmée impossible : nouvel essai au prochain passage');
    }
  }
  if (tags.length) await requestSiteRevalidation(tags);
  return n;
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

/** Délai de rappel cité dans un bloc (`{rappel}`) : le réglage, jamais une durée recopiée. */
const withPromise = (v: unknown): unknown =>
  typeof v === 'string' ? fillShared(v) : Array.isArray(v) ? v.map(withPromise) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withPromise(x)])) : v;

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
  if (!p) {
    const vers = await nouvelleAdresse(db, type, slug, locale);
    throw vers ? pageDeplacee(vers) : AppError.notFound('Page introuvable.');
  }
  // Textes légaux : jetons {{societe.*}} / {{contact.*}} remplacés par les réglages (ICE, IF vides = ligne retirée)
  await refreshContentCache(db);
  const legal = p.type === 'legal' ? await legalTokensFor(db, p.locale === 'ar' ? 'ar' : 'fr') : null;
  const blocks = legal ? (p.blocks as { type: string; html?: unknown }[]).map((b) => (b.type === 'rich_text' && typeof b.html === 'string' ? { ...b, html: resolveLegalHtml(b.html, legal) } : b)) : withPromise(p.blocks);
  return {
    ...publicPage(p),
    blocks,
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

/** Retour au menu par défaut du site (admin-10) : versions conservées, brouillon effacé. */
export async function resetMenu(db: Db, key: string, actorId: string) {
  await db
    .insert(cmsMenus)
    .values({ key, items: [], isPublished: false, updatedById: actorId })
    .onConflictDoUpdate({ target: cmsMenus.key, set: { items: [], isPublished: false, draft: null, draftUpdatedAt: null, draftUpdatedById: null, updatedById: actorId } });
  await audit(db, { actorId, action: 'cms.menu_reset', targetType: 'menu', targetId: key });
  await requestSiteRevalidation(['cms-menus']);
  return getMenuForAdmin(db, key);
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
  const pages = await db.select({ type: cmsPages.type, slug: cmsPages.slug, locale: cmsPages.locale, updatedAt: cmsPages.updatedAt, seo: cmsPages.seo }).from(cmsPages).where(eq(cmsPages.status, 'published')).orderBy(cmsPages.type, cmsPages.slug, cmsPages.locale);
  // Pages légales à la racine (/mentions-legales, /confidentialite…) ; autres langues que le français préfixées (/ar/…)
  // Articles et guides : adresses de Wisal Media (/media/…, /media/guides/…)
  const prefix: Record<string, string> = { page: '', faq: '/faq/', city: '/villes/', legal: '/' };
  const lang = (l: string) => (l === 'fr' ? '' : `/${l}`);
  const pagePath = (type: string, slug: string) => (type === 'article' || type === 'guide' ? articlePath(type, slug) : `${prefix[type]}${slug}`);
  // Ordre fixe : sans lui, une annonce modifiée changeait de place, et le plan du site trahissait un changement invisible au public
  const live = await db.select({ rubric: listings.rubric, slug: listings.slug, updatedAt: listings.updatedAt }).from(listings).where(and(eq(listings.status, 'published'), sql`${listings.expiresAt} > now()`)).orderBy(listings.rubric, listings.slug);
  const prods = await db.select({ slug: products.slug, updatedAt: products.updatedAt }).from(products).where(eq(products.status, 'published')).orderBy(products.slug);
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
