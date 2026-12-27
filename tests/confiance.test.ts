import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db, pool } from '../src/db/client.js';
import {
  academyCourses, academySessions, auditLogs, campusEvents, cmsPages, favorites, inspirations, labProfilePhotos, labProfiles, listingPhotos, listingPromotions, organizations, productPhotos, products,
  promotionOrders, proPhotos, proProfiles, savedSearches, supplyProductImages, supplyProducts, supplyVariants, taxonomyTerms, users,
} from '../src/db/schema.js';
import { runAlerts } from '../src/modules/alerts/alerts.service.js';
import { miseEnAvantPublique, preuve } from '../src/modules/confiance/confiance.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { account, DAY, makeListing } from './annonces.helpers.js';
import { agent, resetDb, staffAgent } from './helpers.js';

/**
 * L'export de ses propres données (/api/account/export) rend les lignes telles qu'elles sont : ce n'est pas une page.
 *
 * Un exemple ne porte jamais de preuve de confiance ni de photo, et chaque compteur dit le nombre d'annonces visibles. Toutes les lectures
 * publiques du contrat d'API sont parcourues : une route ajoutée plus tard l'est donc aussi.
 */
const INTERNE = vi.hoisted(() => (process.env.API_INTERNAL_TOKEN = 'jeton-interne-de-test-0123456789-abcdef'));
beforeEach(resetDb);

const CONTRAT = JSON.parse(readFileSync(new URL('../api.contrat.json', import.meta.url), 'utf8')) as { paths: Record<string, Record<string, unknown>> };
const LECTURES = Object.keys(CONTRAT.paths).filter((p) => CONTRAT.paths[p]!.get && !p.startsWith('/api/admin') && p !== '/api/account/export');
const demain = () => new Date(Date.now() + DAY);
const DESSIN = 'dessin-interdit';
const photo = (cle: string) => ({ storageKey: cle, width: 900, height: 700 });

/** L'encart tire au sort trois mises en avant : plusieurs tirages les montrent toutes. */
const RECHERCHES = ['/api/immo/listings', '/api/transfer/listings', '/api/career/jobs'];

let k = 0;
/** Compte, structure approuvée et un contenu en ligne par rubrique. `marque` : où se lit l'exemple (nulle part : du vrai). */
async function monde(nom: string, marque: 'contenu' | 'compte' | 'structure' | null, origine: 'illustration' | 'photo') {
  const image = { ...photo(origine === 'illustration' ? `${DESSIN}/${nom}` : `vraie/${nom}`), origine };
  const drapeau = { isExample: marque === 'contenu' };
  const compte = await account(`${nom}@example.ma`, { organizationName: `Structure ${nom}` });
  await db.update(users).set({ isExample: marque === 'compte' }).where(eq(users.id, compte.id));
  const structure = async (type: 'agency' | 'lab' | 'training_org' | 'design_firm') =>
    (await db.insert(organizations).values({ type, name: `${type} ${nom}`, city: 'Rabat', verificationStatus: 'approved', verifiedAt: new Date(), isExample: marque === 'structure' }).returning())[0]!;
  const [agence, labo, organisme, bureau] = [await structure('agency'), await structure('lab'), await structure('training_org'), await structure('design_firm')];
  const ids = new Set<string>();
  const slugs = {} as Record<'immo' | 'transfer' | 'career', string>;
  const annonces: string[] = [];
  for (const rubric of ['immo', 'transfer', 'career'] as const) {
    const l = await makeListing(compte.id, { rubric, title: `Annonce ${nom} ${rubric}`, city: 'Rabat', organizationId: agence.id, ...drapeau });
    await db.insert(listingPhotos).values({ listingId: l.id, ...image });
    await db.insert(listingPromotions).values({ listingId: l.id, kind: 'sponsored', endsAt: demain() });
    ids.add(l.id);
    slugs[rubric] = l.slug;
    annonces.push(l.id);
  }
  const [cat] = await db.select().from(taxonomyTerms).where(eq(taxonomyTerms.scheme, 'equip.category')).limit(1);
  const n = (k += 1);
  const [p] = await db.insert(products).values({ categoryId: cat!.id, slug: `revente-${n}`, name: `Revente ${nom}`, condition: 'used', status: 'published', sellerType: 'practitioner', sellerId: compte.id, verifiedByWisal: true, ...(marque === 'contenu' ? drapeau : {}) }).returning();
  await db.insert(productPhotos).values({ productId: p!.id, ...image });
  const [s] = await db.insert(supplyProducts).values({ slug: `fourniture-${n}`, name: `Gants ${nom}`, status: 'active', isExample: marque !== null }).returning();
  await db.insert(supplyVariants).values({ productId: s!.id, sku: `S-${n}`, label: 'Unité', priceCents: 1000, stock: 5 });
  await db.insert(supplyProductImages).values({ productId: s!.id, ...image });
  await db.insert(labProfiles).values({ organizationId: labo.id, slug: `labo-${n}`, description: 'Laboratoire de test.', workTypes: ['couronne'], published: true, phone: '+212522000000', ...(marque === 'compte' ? { isExample: true } : drapeau) });
  await db.insert(labProfilePhotos).values({ organizationId: labo.id, ...image });
  const [pro] = await db.insert(proProfiles).values({ organizationId: bureau.id, slug: `pro-${n}`, rubrics: ['design', 'build'], headline: 'Cabinets dentaires', status: 'published', publishedAt: new Date(), ...(marque === 'compte' ? { isExample: true } : drapeau) }).returning();
  await db.insert(proPhotos).values({ profileId: pro!.id, ...image });
  const [ins] = await db.insert(inspirations).values({ slug: `inspiration-${n}`, rubric: 'design', title: `Accueil ${nom}`, status: 'published', publishedAt: new Date(), ...image, isExample: marque !== null }).returning();
  const [c] = await db.insert(academyCourses).values({ organizationId: organisme.id, createdById: compte.id, slug: `formation-${n}`, title: `Formation ${nom}`, summary: 'Résumé', description: 'Description', theme: 'implantology', format: 'in_person', audiences: ['dentist'], durationHours: 7, status: 'published', publishedAt: new Date(), ...drapeau } as never).returning();
  await db.insert(academySessions).values({ courseId: c!.id, startsAt: demain(), endsAt: new Date(Date.now() + 2 * DAY), city: 'Rabat', price: 0, status: 'scheduled' } as never);
  for (const x of [p!.id, s!.id, labo.id, pro!.id, ins!.id, c!.id]) ids.add(x);
  return { compte, ids, annonces, slugs: { ...slugs, equip: p!.slug, supply: s!.slug, lab: `labo-${n}`, design: `pro-${n}`, academy: c!.slug, inspiration: ins!.slug }, produit: p!, agence };
}
type Monde = Awaited<ReturnType<typeof monde>>;

const PREUVE = /^(verified|verifiedByWisal|organizationVerified|labVerified|sponsored)$/;
/** Objets d'un exemple (reconnus à leur identifiant) qui portent une preuve de confiance ou une photo. */
function fautes(v: unknown, exemples: Set<string>, dansExemple = false, ou = ''): string[] {
  if (Array.isArray(v)) return v.flatMap((x) => fautes(x, exemples, dansExemple, `${ou}[]`));
  if (v === null || typeof v !== 'object') return [];
  const o = v as Record<string, unknown>;
  // `related` : autres contenus, jugés sur leur propre identifiant
  const exemple = typeof o.id === 'string' ? exemples.has(o.id) : dansExemple;
  return [
    ...(exemple && typeof o.id === 'string' && 'isExample' in o && o.isExample !== true ? [`${ou}.isExample`] : []),
    ...Object.entries(o).flatMap(([cle, x]) => [
      ...(exemple && ((PREUVE.test(cle) && x === true) || (cle === 'featuredKind' && x === 'sponsored') || (cle === 'photosCount' && x !== 0) || (['photo', 'cover', 'image', 'imageUrl'].includes(cle) && x)) ? [`${ou}.${cle}`] : []),
      ...fautes(x, exemples, exemple, `${ou}.${cle}`),
    ]),
  ];
}

describe('un exemple ne porte aucune preuve de confiance', () => {
  it('règle unique', () => {
    expect([preuve(false, true), preuve(true, true), preuve(false, false), preuve(false, null)]).toEqual([true, false, false, false]);
    expect(miseEnAvantPublique(false, 'sponsored', false)).toBe('sponsored');
    expect(miseEnAvantPublique(true, 'sponsored', false)).toBe('editorial');
    expect(miseEnAvantPublique(false, 'sponsored', true)).toBe('editorial');
    expect(miseEnAvantPublique(false, 'editorial', false)).toBe('editorial');
  });

  it('toutes les lectures publiques : ni badge, ni « sponsorisé », ni photo, que l’exemple soit marqué sur le contenu, le compte ou la structure', { timeout: 300_000 }, async () => {
    await setSetting(db, 'promotions.maxFeatured', 3, randomUUID());
    const mondes = { contenu: await monde('contenu', 'contenu', 'illustration'), compte: await monde('compte', 'compte', 'illustration'), structure: await monde('structure', 'structure', 'illustration') };
    const vrai = await monde('vrai', null, 'photo');
    // Fournitures et revente n'ont pas de structure : la marque « structure » n'y mène à rien
    mondes.structure.ids.delete(mondes.structure.produit.id);
    await db.update(productPhotos).set({ storageKey: 'vraie/x', origine: 'photo' }).where(eq(productPhotos.productId, mondes.structure.produit.id));
    const exemples = new Set(Object.values(mondes).flatMap((m) => [...m.ids]));
    const lecteur = vrai.compte;
    for (const m of [...Object.values(mondes), vrai]) for (const id of m.annonces) await db.insert(favorites).values({ userId: lecteur.id, listingId: id });
    const visiteur = await agent();

    const trouvees: string[] = [];
    const vus = new Set<string>();
    const badges: string[] = [];
    for (const [qui, p] of [['visiteur', visiteur], ['connecté', lecteur], ['exemple', mondes.compte.compte]] as const) {
      for (const route of LECTURES) {
        const param = /\{(\w+)\}/.exec(route)?.[1];
        const m = [...Object.values(mondes), vrai] as Monde[];
        const urls = !param
          ? RECHERCHES.includes(route)
            ? Array.from({ length: 8 }, (_, i) => `${route}?seed=essai${i}`)
            : [route + (route === '/api/equip/compare' ? `?ids=${m.map((x) => x.produit.id).join(',')}` : route === '/api/search/suggest' ? '?q=annonce' : '')]
          : [...new Set(m.flatMap((x) => (param === 'slug' ? Object.values(x.slugs) : /id$/i.test(param) ? [...x.ids] : ['immo', 'equip', 'design'])))].map((v) => route.replace(/\{\w+\}/, v));
        for (const url of urls.filter((u) => !u.includes('{'))) {
          const r = await p.get(url).set('x-wisal-internal', INTERNE);
          expect(r.status, url).not.toBe(429);
          expect(r.status, url).not.toBe(500);
          if (r.status !== 200 || !/json/.test(r.headers['content-type'] ?? '')) continue;
          vus.add(route);
          const texte = JSON.stringify(r.body);
          // Le titulaire voit ses propres images, avec leur origine, pour les corriger
          const mien = qui === 'exemple' && /"(photoItems|origine)"/.test(texte);
          if (texte.includes(DESSIN) && !mien) trouvees.push(`${qui} ${url} : dessin servi`);
          for (const f of fautes(mien ? JSON.parse(texte, (cle, x: unknown) => (cle === 'photoItems' ? undefined : x)) : r.body, exemples)) trouvees.push(`${qui} ${url} : ${f}`);
          if (/"(verified|verifiedByWisal|organizationVerified)":true/.test(texte)) badges.push(route);
          if (texte.includes('"sponsored"')) badges.push(`${route} sponsored`);
        }
      }
    }
    expect([...new Set(trouvees)]).toEqual([]);
    // L'essai a bien lu les pages qui comptent, et le vrai contenu garde ses preuves
    for (const r of ['/api/immo/listings', '/api/transfer/listings', '/api/career/jobs', '/api/equip/products', '/api/academy/courses', '/api/favorites', '/api/pros', '/api/immo/listings/{slug}']) expect([...vus], r).toContain(r);
    for (const r of ['/api/immo/listings', '/api/immo/listings/{slug}', '/api/equip/products', '/api/academy/courses', '/api/favorites', '/api/pros', '/api/immo/listings sponsored']) expect(badges, r).toContain(r);
  });

  it('filtre « vérifiés seulement » : un exemple n’en fait pas partie, et les annuaires classent d’abord les vrais vérifiés', async () => {
    const ex = await monde('exemple', 'structure', 'illustration');
    const vrai = await monde('vrai', null, 'photo');
    const v = await agent();
    const labos = async (q = '') => ((await v.get(`/api/lab/labs${q}`).expect(200)).body.items as { slug: string; phone?: string }[]).map((x) => x.slug);
    const pros = async (q = '') => ((await v.get(`/api/pros${q}`).expect(200)).body.items as { slug: string }[]).map((x) => x.slug);
    expect(await labos('?verified=true')).toEqual([vrai.slugs.lab]);
    expect(await labos()).toEqual([vrai.slugs.lab, ex.slugs.lab]);
    expect(await pros('?verified=true')).toEqual([vrai.slugs.design]);
    expect((await pros())[0]).toBe(vrai.slugs.design);
  });

  it('vraie annonce : badge seulement si la structure est approuvée ; « sponsorisé » seulement si la commande est payée', async () => {
    const m = await monde('vrai', null, 'photo');
    const id = m.annonces[0]!;
    const v = await agent();
    const lire = async () => (await v.get('/api/immo/listings').expect(200)).body.featured[0] as { verified: boolean; featuredKind: string; photosCount: number };
    expect(await lire()).toMatchObject({ verified: true, featuredKind: 'sponsored', photosCount: 1 });
    for (const s of ['pending', 'rejected'] as const) {
      await db.update(organizations).set({ verificationStatus: s }).where(eq(organizations.id, m.agence.id));
      expect((await lire()).verified, s).toBe(false);
    }
    const [promo] = await db.select().from(listingPromotions).where(eq(listingPromotions.listingId, id));
    const [o] = await db.insert(promotionOrders).values({ listingId: id, userId: m.compte.id, offerKey: 'x', label: 'x', days: 7, priority: 5, priceCents: 100, status: 'pending', promotionId: promo!.id }).returning();
    expect((await lire()).featuredKind).toBe('editorial');
    await db.update(promotionOrders).set({ status: 'paid' }).where(eq(promotionOrders.id, o!.id));
    expect((await lire()).featuredKind).toBe('sponsored');
  });

  it('e-mail d’alerte : l’annonce d’exemple y est dite « Exemple »', async () => {
    const m = await monde('exemple', 'compte', 'illustration');
    const lecteur = await account('lecteur@example.ma');
    await lecteur.post('/api/alerts', { rubric: 'immo', name: 'Rabat', filters: { city: 'Rabat' }, frequency: 'daily' }).expect(201);
    await db.update(savedSearches).set({ lastNotifiedAt: new Date(Date.now() - 8 * DAY) });
    devOutbox.length = 0;
    expect(await runAlerts(db)).toBe(1);
    expect(devOutbox.at(-1)!.html).toMatch(new RegExp(`${m.slugs.immo}[^<]*">[^<]*</a>[^<]*— Exemple`));
  });
});

describe('origine des images', () => {
  it('seules les vraies photos sont servies et comptées ; l’annonceur voit tout, avec l’origine', async () => {
    const m = await monde('vrai', null, 'photo');
    const id = m.annonces[0]!;
    await db.insert(listingPhotos).values((['partenaire', 'capture', 'document', 'illustration'] as const).map((origine, i) => ({ listingId: id, ...photo(`vraie/${origine}`), origine, position: i + 1 })));
    const fiche = (await (await agent()).get(`/api/immo/listings/${m.slugs.immo}`).expect(200)).body;
    expect(fiche.photosCount).toBe(2);
    expect(fiche.photos).toHaveLength(2);
    expect(JSON.stringify(fiche)).not.toMatch(/vraie\/(capture|document|illustration)|photoItems|origine/);
    const mienne = (await m.compte.get(`/api/immo/listings/${m.slugs.immo}`).expect(200)).body;
    expect(mienne.photosCount).toBe(2);
    expect((mienne.photoItems as { origine: string }[]).map((x) => x.origine)).toEqual(['photo', 'partenaire', 'capture', 'document', 'illustration']);
  });

  it('publier demande une vraie photo : un dessin ne suffit pas', async () => {
    const dr = await account('dr@example.ma');
    const l = await makeListing(dr.id, { status: 'draft', publishedAt: null });
    const [p] = await db.insert(listingPhotos).values({ listingId: l.id, ...photo('x'), origine: 'illustration' }).returning();
    const envoyer = () => dr.post(`/api/immo/my-listings/${l.id}/submit`);
    expect((await envoyer()).body.code).toBe('PHOTO_REQUIRED');
    await db.update(listingPhotos).set({ origine: 'photo' }).where(eq(listingPhotos.id, p!.id));
    expect((await envoyer()).status).toBe(200);
  });

  it('l’équipe corrige l’origine : effet immédiat sur le site, trace au journal, droits tenus', async () => {
    const m = await monde('vrai', null, 'photo');
    const mod = await staffAgent('mod@wisal.ma', 'moderator');
    const sales = await staffAgent('ventes@wisal.ma', 'sales');
    const poser = (p: { a: typeof mod.a; csrf: string }, type: string, id: string, origine: string) => p.a.patch(`/api/admin/images/${type}/${id}`).set('X-CSRF-Token', p.csrf).send({ origine });
    const [im] = await db.select().from(listingPhotos).where(eq(listingPhotos.listingId, m.annonces[0]!));
    const compteur = async () => (await (await agent()).get(`/api/immo/listings/${m.slugs.immo}`)).body.photosCount as number;
    expect((await poser(m.compte, 'listing', im!.id, 'illustration')).status).toBe(403);
    expect((await poser(sales, 'listing', im!.id, 'illustration')).status).toBe(403);
    expect((await poser(mod, 'listing', im!.id, 'dessin')).status).toBe(400);
    expect(await compteur()).toBe(1);
    expect((await poser(mod, 'listing', im!.id, 'illustration')).body).toEqual({ id: im!.id, origine: 'illustration' });
    expect(await compteur()).toBe(0);
    await poser(mod, 'listing', im!.id, 'illustration').expect(200);
    const traces = await db.select().from(auditLogs).where(eq(auditLogs.action, 'image.origin_changed'));
    expect(traces).toHaveLength(1);
    expect(traces[0]).toMatchObject({ targetType: 'listing', targetId: m.annonces[0], meta: { before: 'photo', after: 'illustration' } });
    expect((await mod.get(`/api/admin/content/listings/${m.annonces[0]}`)).body.photoItems[0].origine).toBe('illustration');
    // Revente : la modération la vérifie, donc corrige ses images ; un produit de Wisal reste au catalogue
    const [pp] = await db.select().from(productPhotos).where(eq(productPhotos.productId, m.produit.id));
    expect((await poser(mod, 'product', pp!.id, 'document')).status).toBe(200);
    await db.update(products).set({ sellerType: 'wisal', sellerId: null });
    expect((await poser(mod, 'product', pp!.id, 'photo')).status).toBe(403);
    expect((await poser(sales, 'product', pp!.id, 'photo')).status).toBe(200);
    expect((await poser(mod, 'listing', m.annonces[0]!, 'photo')).status).toBe(404);
  });

  it('migration 0067 : les dessins des exemples deviennent des illustrations, le reste ne bouge pas ; le retour arrière et une nouvelle montée passent', async () => {
    const mondes = [await monde('contenu', 'contenu', 'photo'), await monde('compte', 'compte', 'photo'), await monde('structure', 'structure', 'photo'), await monde('vrai', null, 'photo')];
    const sqlDe = (f: string) => readFileSync(new URL(`../drizzle/${f}`, import.meta.url), 'utf8');
    const bas = sqlDe('rollback/0067_origine_images.down.sql');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(bas.slice(bas.indexOf('ALTER TABLE'), bas.indexOf('DELETE FROM drizzle')));
      for (const s of sqlDe('0067_origine_images.sql').split('--> statement-breakpoint')) await client.query(s);
      const lire = async (table: string, col: string, id: string) => (await client.query<{ origine: string }>(`select origine from ${table} where ${col} = $1`, [id])).rows.map((r) => r.origine);
      const annonces = await Promise.all(mondes.map((m) => lire('listing_photos', 'listing_id', m.annonces[0]!)));
      expect(annonces).toEqual([['illustration'], ['illustration'], ['illustration'], ['photo']]);
      const reventes = await Promise.all(mondes.map((m) => lire('product_photos', 'product_id', m.produit.id)));
      expect(reventes).toEqual([['illustration'], ['illustration'], ['photo'], ['photo']]);
      for (const t of ['supply_product_images', 'pro_photos', 'lab_profile_photos', 'inspirations'])
        expect((await client.query<{ origine: string; n: number }>(`select origine, count(*)::int as n from ${t} group by 1 order by 2`)).rows, t).toEqual([{ origine: 'photo', n: 1 }, { origine: 'illustration', n: 3 }]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});

describe('compteurs', () => {
  const compter = async () => (await (await agent()).get('/api/seo/counts').expect(200)).body.counts as Record<string, number>;

  it('annonces : total, accueil et annonces réellement visibles sont le même nombre, page par page, avec ou sans filtre', { timeout: 120_000 }, async () => {
    const dr = await account('dr@example.ma');
    for (const rubric of ['immo', 'transfer', 'career'] as const) {
      const visibles = new Set<string>();
      for (let i = 0; i < 11; i++) visibles.add((await makeListing(dr.id, { rubric, city: i % 2 ? 'Rabat' : 'Fès', price: 1000 * (i + 1), details: { priceVisible: true }, publishedAt: new Date(Date.now() - i * 1000), isExample: i < 3 })).id);
      // Invisibles : expirée, sans date de fin, retenue, archivée, refusée, brouillon, en vérification
      const passee = new Date(Date.now() - DAY);
      await makeListing(dr.id, { rubric, expiresAt: passee });
      await makeListing(dr.id, { rubric, expiresAt: null });
      for (const status of ['archived', 'rejected', 'draft', 'pending_review', 'expired'] as const) await makeListing(dr.id, { rubric, status });
      await makeListing(dr.id, { rubric, status: 'pending_review', heldAt: new Date() });
      // À la une : une vraie, une d'exemple, une terminée, une sur une annonce expirée
      const [a, b, c] = [...visibles].slice(2, 5);
      await db.insert(listingPromotions).values([{ listingId: a!, kind: 'editorial', endsAt: demain() }, { listingId: b!, kind: 'sponsored', endsAt: demain() }, { listingId: c!, kind: 'sponsored', startsAt: new Date(Date.now() - 3 * DAY), endsAt: passee }]);

      const v = await agent();
      const url = { immo: '/api/immo/listings', transfer: '/api/transfer/listings', career: '/api/career/jobs' }[rubric];
      const parcourir = async (q: string) => {
        const lus: string[] = [];
        let page = 1;
        let pages = 1;
        const totaux = new Set<number>();
        for (; page <= pages; page++) {
          const r = (await v.get(`${url}?perPage=3&page=${page}${q}`).expect(200)).body as { items: { id: string }[]; featured: { id: string }[]; featuredTotal: number; total: number; pages: number };
          pages = r.pages;
          totaux.add(r.total);
          expect(r.featured.length).toBe(page === 1 ? r.featuredTotal : 0);
          if (page < pages) expect(r.items).toHaveLength(3);
          else expect(r.items.length).toBeGreaterThan(0);
          lus.push(...r.featured.map((x) => x.id), ...r.items.map((x) => x.id));
        }
        // Au-delà de la dernière page : liste vide, même total
        const apres = (await v.get(`${url}?perPage=3&page=${pages + 1}${q}`).expect(200)).body;
        expect(apres.items).toEqual([]);
        totaux.add(apres.total);
        expect(new Set(lus).size, `${rubric}${q} : aucune répétition`).toBe(lus.length);
        expect([...totaux], `${rubric}${q}`).toEqual([lus.length]);
        return lus;
      };
      expect(new Set(await parcourir(''))).toEqual(visibles);
      expect((await compter())[rubric]).toBe(visibles.size);
      const rabat = await parcourir('&city=Rabat');
      const enBase = await db.execute<{ n: number }>(sql`select count(*)::int as n from listings where rubric = ${rubric} and city = 'Rabat' and status = 'published' and expires_at > now()`);
      expect(rabat).toHaveLength(enBase.rows[0]!.n);
      if (rubric !== 'career') expect(await parcourir('&maxPrice=5000')).toHaveLength(5);
      // Page sans encart (ville, métier, type) : rien n'est perdu, tout est dans la liste
      const sans = (await v.get(`${url}?featured=false&perPage=20`).expect(200)).body;
      expect([sans.featured, sans.total, new Set((sans.items as { id: string }[]).map((x) => x.id))]).toEqual([undefined, visibles.size, visibles]);
      const recherche = await v.get(`${url}?q=annonce&perPage=3`).expect(200);
      expect(recherche.body.total).toBe(visibles.size);
    }
  });

  it('autres rubriques : le nombre de l’accueil est le total de la liste publique', async () => {
    await monde('vrai', null, 'photo');
    await monde('exemple', 'contenu', 'illustration');
    const [cat] = await db.select().from(taxonomyTerms).where(eq(taxonomyTerms.scheme, 'equip.category')).limit(1);
    // Visibles nulle part : catalogue du partenaire éteint, formation sans session à venir, laboratoire refusé, événement passé
    await db.insert(products).values({ categoryId: cat!.id, slug: 'amd', name: 'Produit du partenaire', status: 'published', source: 'all_medical_dental' });
    const [u] = await db.select().from(users).limit(1);
    await setSetting(db, 'equip.allMedicalDental', { enabled: false }, u!.id);
    await db.insert(academyCourses).values({ createdById: u!.id, slug: 'sans-session', title: 'Sans session', summary: 'x', description: 'x', theme: 'implantology', format: 'in_person', audiences: ['dentist'], durationHours: 7, status: 'published' } as never);
    const [refuse] = await db.insert(organizations).values({ type: 'lab', name: 'Labo refusé', verificationStatus: 'rejected' }).returning();
    await db.insert(labProfiles).values({ organizationId: refuse!.id, slug: 'labo-refuse', published: true });
    const evenement = (slug: string, startsAt: Date, endsAt: Date | null) => ({ slug, title: slug, kind: 'fair' as never, description: 'x', city: 'Rabat', startsAt, endsAt, status: 'published' as never });
    await db.insert(campusEvents).values([evenement('en-cours', new Date(Date.now() - DAY), demain()), evenement('a-venir', demain(), null), evenement('passe', new Date(Date.now() - DAY), null)]);
    await db.insert(cmsPages).values({ type: 'article', slug: 'article', title: 'Article', status: 'published', publishedAt: new Date() });
    const v = await agent();
    const n = await compter();
    const total = async (url: string) => {
      const b = (await v.get(url).expect(200)).body as { total?: number; items: unknown[] };
      return b.total ?? b.items.length;
    };
    const listes = { equip: '/api/equip/products', academy: '/api/academy/courses', design: '/api/pros?rubric=design', build: '/api/pros?rubric=build', supply: '/api/supply/products', campus: '/api/campus/events', lab: '/api/lab/labs', media: '/api/media/articles' };
    for (const [r, url] of Object.entries(listes)) expect(n[r], r).toBe(await total(url));
    expect(n).toMatchObject({ equip: 2, academy: 2, design: 2, build: 2, supply: 2, campus: 2, lab: 2, media: 1 });
  });
});
