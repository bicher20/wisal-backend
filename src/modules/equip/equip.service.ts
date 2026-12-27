import { randomUUID } from 'node:crypto';
import { listLabels, textOf } from '../content/content.service.js';
import { and, asc, count, desc, eq, ilike, inArray, ne, or, sql, type SQL } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import { equipCategories, productPhotos, products, users, type Product } from '../../db/schema.js';
import { storage } from '../../shared/storage/storage.js';
import { AppError } from '../../shared/utils/AppError.js';
import { uniqueSlug } from '../../shared/utils/slug.js';
import { audit } from '../audit/audit.service.js';
import { enqueueTuples, userRef } from '../authz/authz.service.js';
import { productDeletability } from '../listings/listings.delete.js';
import { createLead, type GuestContact } from '../leads/leads.service.js';
import { CONDITIONS, PRICE_MODES } from './equip.schema.js';
import { notifText, notify } from '../notifications/notifications.service.js';
import { getSetting } from '../settings/settings.service.js';
import { EXEMPLE, preuve } from '../confiance/confiance.js';
import { estVraiePhoto, vraiesPhotos, type Origine } from '../uploads/origine.js';
import { imageOptions, processImage } from '../uploads/images.js';
import { fmt } from '../../shared/utils/message.js';
import { createCatalogCategory, resolveCatalogSlug, updateCatalogCategory } from '../taxonomy/catalog.js';
import { containsText, likeEscape } from '../search/search.sql.js';

export const MAX_PRODUCT_PHOTOS = 12;

// ------------------------------------------------------------------ Prix

type PricingCtx = { globalCoefficient: number; roundTo: number; categoryCoefficients: Map<string, number | null> };

async function pricingCtx(db: DbOrTx): Promise<PricingCtx> {
  const p = await getSetting(db, 'equip.pricing');
  const cats = await db.select({ id: equipCategories.id, parentId: equipCategories.parentId, c: equipCategories.coefficient }).from(equipCategories);
  const byId = new Map(cats.map((c) => [c.id, c]));
  // Une sous-catégorie sans coefficient hérite de celui de sa catégorie parente
  const map = new Map<string, number | null>();
  for (const c of cats) map.set(c.id, c.c ?? (c.parentId ? (byId.get(c.parentId)?.c ?? null) : null));
  return { globalCoefficient: p.globalCoefficient, roundTo: p.roundTo, categoryCoefficients: map };
}

/** Prix affiché = prix de base × coefficient (produit, sinon catégorie, sinon global), arrondi. Revente praticien : prix du vendeur. */
export function displayPrice(p: Pick<Product, 'basePrice' | 'coefficient' | 'categoryId' | 'priceMode' | 'sellerType'>, ctx: PricingCtx): number | null {
  if (p.priceMode === 'quote' || p.basePrice === null) return null;
  if (p.sellerType === 'practitioner') return p.basePrice;
  const coef = p.coefficient ?? ctx.categoryCoefficients.get(p.categoryId) ?? ctx.globalCoefficient;
  return Math.round((p.basePrice * coef) / ctx.roundTo) * ctx.roundTo;
}

/** `displayPrice` en SQL (mêmes règles, même arrondi), pour filtrer, trier et compter en base sur tout le catalogue. */
function displayPriceSql(ctx: PricingCtx): SQL<number | null> {
  const coef = sql`coalesce(${products.coefficient}, (select coalesce(c.coefficient, parent.coefficient) from equip_categories c left join equip_categories parent on parent.id = c.parent_id where c.id = ${products.categoryId}), ${ctx.globalCoefficient}::float8)`;
  // floor(x + 0,5) : arrondi de Math.round, y compris sur les demis
  return sql<number | null>`case
    when ${products.priceMode} = 'quote' then null
    when ${products.sellerType} = 'practitioner' then ${products.basePrice}::float8
    else floor(${products.basePrice}::float8 * ${coef} / ${ctx.roundTo}::float8 + 0.5) * ${ctx.roundTo}::float8 end`;
}

// ------------------------------------------------------------------ Catégories

export async function categoryTree(db: Db, includeInactive = false) {
  const rows = await db
    .select()
    .from(equipCategories)
    .where(includeInactive ? undefined : eq(equipCategories.active, true))
    .orderBy(asc(equipCategories.position), asc(equipCategories.name));
  const roots = rows.filter((r) => !r.parentId);
  return roots.map((r) => ({ ...r, children: rows.filter((c) => c.parentId === r.id) }));
}

/** Même arbre pour le public : sans le coefficient de prix, qui donnerait la marge de Wisal et le prix d'achat de chaque produit. */
export async function publicCategoryTree(db: Db) {
  const sansCoefficient = <T extends { coefficient: number | null }>({ coefficient: _c, ...c }: T) => c;
  return (await categoryTree(db)).map((r) => ({ ...sansCoefficient(r), children: r.children.map(sansCoefficient) }));
}

/** Catégories du catalogue : termes de la taxonomie (schéma `equip.category`, #50) ; même contrat qu'avant la fusion. */
export async function upsertCategory(db: Db, input: { parentId: string | null; slug: string; name: string; description?: string | undefined; position: number; coefficient: number | null; active: boolean }, actorId: string, id?: string) {
  if (input.parentId) {
    const [parent] = await db.select().from(equipCategories).where(eq(equipCategories.id, input.parentId));
    if (!parent) throw AppError.badRequest('UNKNOWN_PARENT', 'Catégorie parente introuvable.');
    if (parent.parentId) throw AppError.badRequest('TOO_DEEP', 'Deux niveaux maximum : catégorie et sous-catégorie.');
    if (id && input.parentId === id) throw AppError.badRequest('INVALID_PARENT', 'Une catégorie ne peut pas être sa propre parente.');
  }
  const values = { ...input, description: input.description ?? null };
  const t = id ? await updateCatalogCategory(db, 'equip.category', id, values, actorId) : await createCatalogCategory(db, 'equip.category', values, actorId);
  await audit(db, { actorId, action: id ? 'equip.category_updated' : 'equip.category_created', targetType: 'equip_category', targetId: t.id, meta: input });
  const [row] = await db.select().from(equipCategories).where(eq(equipCategories.id, t.id));
  return row!;
}

// ------------------------------------------------------------------ Produits

type Photo = { id: string; large: string; small: string; width: number; height: number };

/** Toutes les images de chaque produit, avec leur origine : pour le vendeur et l'équipe seulement. */
async function imagesFor(db: DbOrTx, ids: string[]) {
  const map = new Map<string, (Photo & { origine: Origine })[]>();
  if (ids.length === 0) return map;
  const rows = await db.select().from(productPhotos).where(inArray(productPhotos.productId, ids)).orderBy(asc(productPhotos.position));
  for (const r of rows) {
    const list = map.get(r.productId) ?? [];
    list.push({ id: r.id, large: storage.publicUrl(`${r.storageKey}-lg.webp`), small: storage.publicUrl(`${r.storageKey}-sm.webp`), width: r.width, height: r.height, origine: r.origine });
    map.set(r.productId, list);
  }
  return map;
}

const publiques = (images: (Photo & { origine: Origine })[] = []): Photo[] => images.filter((i) => estVraiePhoto(i.origine)).map(({ origine: _o, ...p }) => p);
/** Photos montrées sur le site : les vraies seulement (src/modules/uploads/origine.ts). */
const photosFor = async (db: DbOrTx, ids: string[]) => new Map([...(await imagesFor(db, ids))].map(([id, images]) => [id, publiques(images)]));

/** Produit et sa qualité d'exemple (le sien ou celle du compte vendeur). */
const ligne = { p: products, exemple: EXEMPLE.product() };
type Ligne = { p: Product; exemple: boolean };

type CategoryRef = { slug: string; name: string };

async function categoriesFor(db: DbOrTx, ids: string[]): Promise<Map<string, CategoryRef>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = await db.select({ id: equipCategories.id, slug: equipCategories.slug, name: equipCategories.name }).from(equipCategories).where(inArray(equipCategories.id, unique));
  return new Map(rows.map((r) => [r.id, { slug: r.slug, name: r.name }]));
}

function card({ p, exemple }: Ligne, ctx: PricingCtx, photos: { small: string }[] = [], categories?: Map<string, CategoryRef>) {
  return {
    id: p.id,
    isExample: exemple,
    slug: p.slug,
    name: p.name,
    brand: p.brand,
    model: p.model,
    condition: p.condition,
    conditionLabel: CONDITIONS[p.condition as keyof typeof CONDITIONS] ?? p.condition,
    category: categories?.get(p.categoryId) ?? null,
    priceMode: p.priceMode,
    price: displayPrice(p, ctx),
    sellerType: p.sellerType,
    /** « Occasion contrôlée par Wisal » : jamais vrai pour un exemple. */
    verifiedByWisal: preuve(exemple, p.verifiedByWisal),
    featured: p.featured,
    photo: photos[0]?.small ?? null,
  };
}

/**
 * Produit visible au public : publié, et le catalogue All Medical Dental seulement si l'équipe Wisal l'a activé.
 * Condition unique de la liste, des similaires, du comparateur et du devis (la fiche applique la même règle).
 */
export async function publicProducts(db: DbOrTx): Promise<SQL> {
  const amd = await getSetting(db, 'equip.allMedicalDental');
  return and(eq(products.status, 'published'), amd.enabled ? undefined : ne(products.source, 'all_medical_dental'))!;
}

/** Cartes des produits encore visibles au public parmi `ids` (projet de cabinet) : un produit retiré n'est pas rendu. */
export async function productCards(db: DbOrTx, ids: string[]) {
  if (!ids.length) return [];
  const rows = await db.select(ligne).from(products).where(and(inArray(products.id, ids), await publicProducts(db)));
  if (!rows.length) return [];
  const ctx = await pricingCtx(db);
  const photos = await photosFor(db, rows.map((r) => r.p.id));
  return rows.map((r) => card(r, ctx, photos.get(r.p.id)));
}

export async function searchCatalog(
  db: Db,
  f: { category?: string | undefined; brand?: string | undefined; condition?: string | undefined; seller?: string | undefined; minPrice?: number | undefined; maxPrice?: number | undefined; q?: string | undefined; sort: string; page: number; perPage: number },
) {
  const where: (SQL | undefined)[] = [await publicProducts(db)];
  if (f.category) {
    // Une ancienne adresse de catégorie fusionnée mène à la catégorie de destination (#50)
    const term = await resolveCatalogSlug(db, 'equip.category', f.category);
    const [cat] = term ? await db.select().from(equipCategories).where(eq(equipCategories.id, term.id)) : [];
    if (!cat) return { items: [], total: 0, page: f.page, perPage: f.perPage, pages: 0, brands: [] };
    const children = await db.select({ id: equipCategories.id }).from(equipCategories).where(eq(equipCategories.parentId, cat.id));
    where.push(inArray(products.categoryId, [cat.id, ...children.map((c) => c.id)]));
  }
  if (f.brand) where.push(sql`lower(${products.brand}) = ${f.brand.toLowerCase()}`);
  if (f.condition) where.push(eq(products.condition, f.condition as Product['condition']));
  if (f.seller) where.push(eq(products.sellerType, f.seller as Product['sellerType']));
  // Recherche L8 : même périmètre qu'avant (nom, marque, modèle, description), sans accents, servie par l'index trigramme
  if (f.q) where.push(containsText(products.searchText, f.q));
  const ctx = await pricingCtx(db);
  // Marques du lot avant le filtre de prix (comme les autres filtres de la page)
  const brandRows = await db.selectDistinct({ brand: products.brand }).from(products).where(and(...where));
  const brands = brandRows.map((r) => r.brand).filter((b): b is string => Boolean(b)).sort();
  const price = displayPriceSql(ctx);
  if (f.minPrice !== undefined) where.push(sql`${price} >= ${f.minPrice}::float8`);
  if (f.maxPrice !== undefined) where.push(sql`${price} <= ${f.maxPrice}::float8`);
  const order: SQL[] =
    f.sort === 'price_asc' ? [sql`${price} asc nulls last`] : f.sort === 'price_desc' ? [sql`${price} desc nulls last`] : f.sort === 'recent' ? [desc(products.createdAt)] : [desc(products.featured), desc(products.createdAt)];
  const [{ total }] = (await db.select({ total: count() }).from(products).where(and(...where))) as [{ total: number }];
  // Identifiant en dernier critère : un produit n'apparaît jamais sur deux pages
  const rows = await db.select(ligne).from(products).where(and(...where)).orderBy(...order, asc(products.id)).limit(f.perPage).offset((f.page - 1) * f.perPage);
  const photos = await photosFor(db, rows.map((r) => r.p.id));
  const cats = await categoriesFor(db, rows.map((r) => r.p.categoryId));
  return { items: rows.map((r) => card(r, ctx, photos.get(r.p.id), cats)), total, page: f.page, perPage: f.perPage, pages: Math.ceil(total / f.perPage), brands };
}

export async function getProduct(db: Db, slug: string, viewer?: { id: string; canManage: boolean; canReview?: boolean }) {
  const [row] = await db.select(ligne).from(products).where(eq(products.slug, slug));
  const p = row?.p;
  // Modération : la revente d'un praticien qui lui a été soumise ; ni brouillon, ni revente retirée, ni produit Wisal
  const review = p?.sellerType === 'practitioner' && viewer?.canReview === true && (p.status === 'pending_review' || p.status === 'rejected');
  const visible = p && (p.status === 'published' || viewer?.canManage || review || (viewer && p.sellerId === viewer.id));
  if (!row || !p || !visible) throw AppError.notFound('Produit introuvable.');
  if (p.status === 'published' && p.source === 'all_medical_dental' && !(await getSetting(db, 'equip.allMedicalDental')).enabled) throw AppError.notFound('Produit introuvable.');
  const ctx = await pricingCtx(db);
  const [cat] = await db.select().from(equipCategories).where(eq(equipCategories.id, p.categoryId));
  const parent = cat?.parentId ? (await db.select().from(equipCategories).where(eq(equipCategories.id, cat.parentId)))[0] : undefined;
  const images = (await imagesFor(db, [p.id])).get(p.id) ?? [];
  const photos = publiques(images);
  const related = await db
    .select(ligne)
    .from(products)
    .where(and(eq(products.categoryId, p.categoryId), await publicProducts(db), ne(products.id, p.id)))
    .limit(4);
  const relPhotos = await photosFor(db, related.map((r) => r.p.id));
  const cats = new Map<string, CategoryRef>(cat ? [[cat.id, { slug: cat.slug, name: cat.name }]] : []);
  return {
    ...card(row, ctx, photos, cats),
    description: p.description,
    specs: p.specs,
    warrantyMonths: p.warrantyMonths,
    services: p.services,
    photos,
    breadcrumb: [parent, cat].filter(Boolean).map((c) => ({ slug: c!.slug, name: c!.name })),
    related: related.map((r) => card(r, ctx, relPhotos.get(r.p.id), cats)),
    ...(viewer?.canManage || review ? { photoItems: images, status: p.status, updatedAt: p.updatedAt } : {}),
    ...(viewer?.canManage ? { basePrice: p.basePrice, coefficient: p.coefficient, sku: p.sku, source: p.source } : {}),
  };
}

/** Comparateur : 2 à 4 produits d'une même catégorie, caractéristiques alignées, différences signalées. */
export async function compare(db: Db, ids: string[]) {
  const rows = await db.select().from(products).where(and(inArray(products.id, ids), await publicProducts(db)));
  if (rows.length !== new Set(ids).size) throw AppError.badRequest('UNKNOWN_PRODUCT', 'Produit introuvable dans la sélection.');
  if (new Set(rows.map((r) => r.categoryId)).size > 1) throw AppError.badRequest('MIXED_CATEGORIES', 'Comparez des produits d’une même catégorie.');
  const ctx = await pricingCtx(db);
  const ordered = ids.map((id) => rows.find((r) => r.id === id)!);
  const keys = [...new Set(ordered.flatMap((p) => Object.keys(p.specs as Record<string, string>)))];
  // rien-en-dur: « key » = identifiant technique de la ligne (le site s'en sert pour traduire l'état) ; « label » = texte affiché (dictionnaire)
  const base = [
    { key: 'Marque', label: textOf('api.comparateur.marque'), values: ordered.map((p) => p.brand ?? '—') },
    { key: 'État', label: textOf('api.comparateur.etat'), values: ordered.map((p) => p.condition) },
    { key: 'Garantie', label: textOf('api.comparateur.garantie'), values: ordered.map((p) => (p.warrantyMonths ? textOf('api.comparateur.garantie_mois', { mois: p.warrantyMonths }) : '—')) },
    { key: 'Prix', label: textOf('api.comparateur.prix'), values: ordered.map((p) => { const v = displayPrice(p, ctx); const modes = listLabels('option.mode_prix_equipement', PRICE_MODES); return v === null ? modes.quote : `${p.priceMode === 'from' ? `${modes.from} ` : ''}${v} MAD`; }) },
  ];
  const specRows = keys.map((k) => ({ key: k, values: ordered.map((p) => (p.specs as Record<string, string>)[k] ?? '—') }));
  return {
    products: ordered.map((p) => ({ id: p.id, slug: p.slug, name: p.name })),
    rows: [...base, ...specRows].map((r) => ({ ...r, differs: new Set(r.values).size > 1 })),
  };
}

/** Demande de devis, de démonstration ou de rappel : lead Equip traité par l'équipe Wisal (fournisseurs jamais nommés). */
export async function requestQuote(
  db: Db,
  who: string | GuestContact,
  input: { productIds: string[]; action: 'quote' | 'demo' | 'callback'; message?: string | undefined; city?: string | undefined; preferredSlots: string[]; wantsFinancing: boolean; partnerConsent: boolean; partnerConsents?: { partnerId: string; consentVersion: string }[] | undefined; cabinetProjectId?: string | undefined; source: Record<string, string> },
) {
  const rows = await db.select().from(products).where(and(inArray(products.id, input.productIds), await publicProducts(db)));
  if (rows.length !== new Set(input.productIds).size) throw AppError.badRequest('UNKNOWN_PRODUCT', 'Produit introuvable dans la sélection.');
  const type = { quote: 'demande_devis', demo: 'demande_demo', callback: 'demande_rappel' }[input.action];
  return createLead(db, who, {
    rubric: 'equip',
    type,
    subjectType: 'product',
    subjectId: rows.length === 1 ? rows[0]!.id : undefined,
    city: input.city,
    message: input.message,
    data: {
      products: rows.map((r) => ({ id: r.id, name: r.name, brand: r.brand, sellerType: r.sellerType, sellerId: r.sellerId })),
      preferredSlots: input.preferredSlots,
      wantsFinancing: input.wantsFinancing,
    },
    source: input.source,
    partnerConsent: input.partnerConsent,
    partnerConsents: input.partnerConsents,
    cabinetProjectId: input.cabinetProjectId,
  });
}

// ------------------------------------------------------------------ Gestion (équipe Wisal) et revente praticien

type ProductData = Partial<Omit<typeof products.$inferInsert, 'id' | 'slug' | 'createdAt' | 'updatedAt'>>;

export async function createProduct(db: Db, data: ProductData & { name: string; categoryId: string }, actorId: string) {
  await assertCategory(db, data.categoryId);
  const p = await db.transaction(async (tx) => {
    const [row] = await tx.insert(products).values({ ...data, slug: uniqueSlug(`${data.brand ?? ''} ${data.name}`) }).returning();
    // Revente d'un praticien : droit de suppression définitive du vendeur (OpenFGA)
    if (row!.sellerType === 'practitioner' && row!.sellerId) await enqueueTuples(tx, { writes: [{ user: userRef(row!.sellerId), relation: 'owner', object: `product:${row!.id}` }] });
    return row;
  });
  await audit(db, { actorId, action: 'equip.product_created', targetType: 'product', targetId: p!.id });
  return p!;
}

export async function updateProduct(db: Db, id: string, data: ProductData, actorId: string, updatedAt?: Date) {
  if (data.categoryId) await assertCategory(db, data.categoryId);
  const p = await db.transaction(async (tx) => {
    const [now] = await tx.select({ updatedAt: products.updatedAt }).from(products).where(eq(products.id, id)).for('update');
    if (!now) throw AppError.notFound('Produit introuvable.');
    if (updatedAt && updatedAt.getTime() !== now.updatedAt.getTime()) throw AppError.conflict('PRODUCT_CHANGED', 'Une autre personne a modifié ce produit ou ses photos : relisez-le avant de décider.');
    return (await tx.update(products).set(data).where(eq(products.id, id)).returning())[0]!;
  });
  await audit(db, { actorId, action: 'equip.product_updated', targetType: 'product', targetId: id, meta: { fields: Object.keys(data) } });
  return p;
}

async function assertCategory(db: DbOrTx, id: string) {
  const [c] = await db.select({ id: equipCategories.id }).from(equipCategories).where(eq(equipCategories.id, id));
  if (!c) throw AppError.badRequest('UNKNOWN_CATEGORY', 'Catégorie introuvable.');
}

export async function getProductOr404(db: DbOrTx, id: string): Promise<Product> {
  const [p] = await db.select().from(products).where(eq(products.id, id));
  if (!p) throw AppError.notFound('Produit introuvable.');
  return p;
}

/**
 * Photos d'une revente changées par son vendeur (`sellerId`) : si elle est en ligne, elle repasse en vérification dans la même
 * transaction, donc aucune photo non vérifiée n'est visible, même un instant. Équipe Wisal (pas de `sellerId`) : le statut ne
 * change pas. Le produit est verrouillé avant ses photos, comme dans `verifyResale`.
 */
async function reviewResalePhotos(tx: DbOrTx, productId: string, sellerId: string | undefined) {
  const [p] = await tx.select().from(products).where(eq(products.id, productId)).for('update');
  if (sellerId && p?.status === 'published') await updateResale(tx, p, {}, sellerId);
  else await touchProduct(tx, productId);
}

/** Photos changées : nouvelle version du produit, pour qu'une vérification faite sur l'ancienne soit refusée (E17). */
async function touchProduct(tx: DbOrTx, productId: string) {
  await tx.update(products).set({ updatedAt: new Date() }).where(eq(products.id, productId));
}

export async function addProductPhotos(db: Db, product: Product, files: Buffer[], sellerId?: string) {
  const [{ n }] = (await db.select({ n: count() }).from(productPhotos).where(eq(productPhotos.productId, product.id))) as [{ n: number }];
  if (n + files.length > MAX_PRODUCT_PHOTOS) throw AppError.badRequest('TOO_MANY_PHOTOS', fmt('{max} photos maximum par produit.', { max: MAX_PRODUCT_PHOTOS }));
  const imgOpts = await imageOptions();
  const processed = await Promise.all(files.map((f) => processImage(f, imgOpts)));
  const rows: (typeof productPhotos.$inferInsert)[] = [];
  for (const [i, img] of processed.entries()) {
    const key = `products/${product.id}/${randomUUID()}`;
    await storage.put('public', `${key}-lg.webp`, img.large, 'image/webp');
    await storage.put('public', `${key}-sm.webp`, img.small, 'image/webp');
    rows.push({ productId: product.id, storageKey: key, width: img.width, height: img.height, position: n + i, origine: product.source === 'all_medical_dental' ? 'partenaire' : 'photo' });
  }
  return db.transaction(async (tx) => {
    await reviewResalePhotos(tx, product.id, sellerId);
    return tx.insert(productPhotos).values(rows).returning();
  });
}

export async function myResales(db: Db, sellerId: string) {
  const rows = await db.select(ligne).from(products).where(eq(products.sellerId, sellerId)).orderBy(desc(products.updatedAt));
  const ctx = await pricingCtx(db);
  const photos = await photosFor(db, rows.map((r) => r.p.id));
  const cats = await categoriesFor(db, rows.map((r) => r.p.categoryId));
  return rows.map(({ p, exemple }) => ({
    ...card({ p, exemple }, ctx, photos.get(p.id), cats),
    status: p.status,
    rejectionReason: p.rejectionReason,
    photosCount: photos.get(p.id)?.length ?? 0,
    updatedAt: p.updatedAt,
    // Une revente n'a ni commande ni paiement sur Wisal (contact par devis) : suppression définitive toujours possible
    ...productDeletability(),
  }));
}

/** Détail d'une revente pour son vendeur (formulaire de modification). */
export async function resaleDetail(db: Db, p: Product) {
  const photos = (await imagesFor(db, [p.id])).get(p.id) ?? [];
  const specs = (p.specs ?? {}) as Record<string, string>;
  // rien-en-dur: nom de la caractéristique enregistrée avec l'annonce (donnée affichée telle quelle)
  const year = Number(specs['Année d’achat']);
  return {
    id: p.id,
    slug: p.slug,
    status: p.status,
    rejectionReason: p.rejectionReason,
    categoryId: p.categoryId,
    name: p.name,
    brand: p.brand,
    model: p.model,
    description: p.description,
    condition: p.condition,
    basePrice: p.basePrice,
    yearOfPurchase: Number.isInteger(year) && year > 0 ? year : null,
    photos,
  };
}

/**
 * Modification d'une revente par son vendeur. Une revente en ligne ou en vérification modifiée repasse par la
 * vérification de l'équipe Wisal (comme une annonce Immo) : le badge « Vérifié par Wisal » ne couvre que ce qui a été vu.
 */
export async function updateResale(
  db: DbOrTx,
  p: Product,
  patch: Partial<{ categoryId: string; name: string; brand: string; model: string; description: string; condition: 'used' | 'refurbished'; basePrice: number; yearOfPurchase: number | null }>,
  actorId: string,
) {
  if (p.status === 'archived') throw AppError.conflict('ARCHIVED', 'Revente retirée : republiez-la avant de la modifier.');
  if (patch.categoryId) await assertCategory(db, patch.categoryId);
  const { yearOfPurchase, ...rest } = patch;
  const specs = { ...((p.specs ?? {}) as Record<string, string>) };
  // rien-en-dur: nom de la caractéristique enregistrée avec l'annonce (donnée affichée telle quelle)
  if (yearOfPurchase === null) delete specs['Année d’achat'];
  // rien-en-dur: même caractéristique
  else if (yearOfPurchase !== undefined) specs['Année d’achat'] = String(yearOfPurchase);
  const backToReview = p.status === 'published' || p.status === 'pending_review';
  const [u] = await db
    .update(products)
    .set({ ...rest, specs, ...(backToReview ? { status: 'pending_review' as const, verifiedByWisal: false } : {}) })
    .where(eq(products.id, p.id))
    .returning();
  await audit(db, { actorId, action: 'equip.resale_updated', targetType: 'product', targetId: p.id, meta: { fields: Object.keys(patch), backToReview } });
  return u!;
}

export async function deleteProductPhoto(db: Db, p: Product, photoId: string, sellerId?: string) {
  const x = await db.transaction(async (tx) => {
    await reviewResalePhotos(tx, p.id, sellerId);
    const [row] = await tx.delete(productPhotos).where(and(eq(productPhotos.id, photoId), eq(productPhotos.productId, p.id))).returning();
    if (!row) throw AppError.notFound('Photo introuvable.');
    return row;
  });
  await storage.delete('public', `${x.storageKey}-lg.webp`);
  await storage.delete('public', `${x.storageKey}-sm.webp`);
}

export async function reorderProductPhotos(db: Db, p: Product, ids: string[]) {
  await db.transaction(async (tx) => {
    await touchProduct(tx, p.id);
    for (const [i, id] of ids.entries()) await tx.update(productPhotos).set({ position: i }).where(and(eq(productPhotos.id, id), eq(productPhotos.productId, p.id)));
  });
}

export async function submitResale(db: Db, product: Product, actorId: string) {
  if (!['draft', 'rejected'].includes(product.status)) throw AppError.conflict('INVALID_STATUS', 'Ce produit ne peut pas être soumis.');
  const [{ n }] = (await db.select({ n: count() }).from(productPhotos).where(and(eq(productPhotos.productId, product.id), vraiesPhotos(productPhotos.origine)))) as [{ n: number }];
  if (n < 2) throw AppError.badRequest('PHOTO_REQUIRED', 'Ajoutez au moins 2 photos pour la vérification par l’équipe Wisal.');
  const [p] = await db.update(products).set({ status: 'pending_review' }).where(eq(products.id, product.id)).returning();
  await audit(db, { actorId, action: 'equip.resale_submitted', targetType: 'product', targetId: product.id });
  return p!;
}

/** Vérification de la qualité par l'équipe Wisal : publié avec le tag « Vérifié par Wisal », ou refusé avec motif. */
export async function verifyResale(db: Db, productId: string, decision: 'approve' | 'reject', reason: string | undefined, actorId: string, seen?: Date) {
  return db.transaction(async (tx) => {
    // Comparaison et décision sous le même verrou : un changement simultané attend, ou est déjà visible ici
    const [p] = await tx.select().from(products).where(eq(products.id, productId)).for('update');
    if (!p) throw AppError.notFound('Produit introuvable.');
    if (p.sellerType !== 'practitioner' || p.status !== 'pending_review') throw AppError.conflict('INVALID_STATUS', 'Ce produit n’est pas en attente de vérification.');
    if (decision === 'reject' && !reason) throw AppError.badRequest('REASON_REQUIRED', 'Indiquez la raison du refus.');
    if (seen && seen.getTime() !== p.updatedAt.getTime()) throw AppError.conflict('RESALE_CHANGED', 'Le vendeur a modifié cette revente depuis son ouverture : rechargez-la avant de décider.');
    const [u] = await tx
      .update(products)
      .set(decision === 'approve' ? { status: 'published', verifiedByWisal: true, rejectionReason: null } : { status: 'rejected', rejectionReason: reason })
      .where(eq(products.id, p.id))
      .returning();
    await notify(tx, {
      userId: p.sellerId!,
      type: decision === 'approve' ? 'equip.resale_published' : 'equip.resale_rejected',
      title: (await notifText(tx, decision === 'approve' ? 'revente_publiee' : 'revente_a_completer')).title,
      body: decision === 'approve' ? p.name : reason,
      link: `/espace/reventes?annonce=${p.id}`,
    });
    await audit(tx, { actorId, action: `equip.resale_${decision === 'approve' ? 'verified' : 'rejected'}`, targetType: 'product', targetId: p.id });
    return u!;
  });
}

/** `soumises` : vue de la modération, sans les brouillons ni les reventes retirées. */
export async function adminListProducts(db: Db, f: { soumises?: boolean; status?: string | undefined; seller?: string | undefined; q?: string | undefined; trash?: 'exclude' | 'only' | undefined; limit: number; offset: number }) {
  // Corbeille commune (ADMIN-CRUD-2) : les produits supprimés n'apparaissent que dans la vue « Corbeille »
  const inTrash = sql`exists (select 1 from content_trash t where t.target_type = 'product' and t.target_id = ${products.id})`;
  const where: (SQL | undefined)[] = [f.trash === 'only' ? inTrash : sql`not ${inTrash}`];
  if (f.soumises) where.push(eq(products.sellerType, 'practitioner'), inArray(products.status, ['pending_review', 'rejected', 'published']));
  if (f.status) where.push(eq(products.status, f.status as Product['status']));
  if (f.seller) where.push(eq(products.sellerType, f.seller as Product['sellerType']));
  if (f.q) where.push(or(ilike(products.name, `%${likeEscape(f.q)}%`), ilike(products.sku, `%${likeEscape(f.q)}%`)));
  const ctx = await pricingCtx(db);
  const rows = await db
    .select({ ...ligne, sellerName: sql<string | null>`${users.firstName} || ' ' || ${users.lastName}` })
    .from(products)
    .leftJoin(users, eq(users.id, products.sellerId))
    .where(and(...where))
    .orderBy(desc(products.updatedAt))
    .limit(f.limit)
    .offset(f.offset);
  const photos = await photosFor(db, rows.map((r) => r.p.id));
  return rows.map((r) => ({ ...card(r, ctx, photos.get(r.p.id)), sku: r.p.sku, status: r.p.status, basePrice: r.p.basePrice, coefficient: r.p.coefficient, source: r.p.source, sellerName: r.sellerName, sellerType: r.p.sellerType, sellerId: r.p.sellerId, /** Équipe : la décision enregistrée, même sur un exemple (`isExample` à côté). */ verifiedByWisal: r.p.verifiedByWisal }));
}

