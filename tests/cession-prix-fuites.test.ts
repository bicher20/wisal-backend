import { readFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/db/client.js';
import { accessRequests, documents, leads, listings, organizations } from '../src/db/schema.js';
import { runAlerts } from '../src/modules/alerts/alerts.service.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { account, DAY, makeListing } from './annonces.helpers.js';
import { agent, flushOutbox, joinOrg, resetDb, staffAgent } from './helpers.js';

/**
 * Prix de cession masqué : aucune lecture de l'API ne le donne, et rien ne permet de le déduire. Toutes les routes GET du
 * contrat d'API sont parcourues (une route ajoutée plus tard l'est donc aussi), pour chaque personne.
 */
// Des milliers de lectures depuis une seule adresse : exemptées de la limite globale, comme les pages rendues par le site
const INTERNE = vi.hoisted(() => (process.env.API_INTERNAL_TOKEN = 'jeton-interne-de-test-0123456789-abcdef'));
beforeEach(resetDb);

const SECRET = 8_765_493;
/** Le montant, avec ou sans séparateur de milliers (espace, espace insécable, point, virgule). */
const MONTANT = /8[^0-9a-z]{0,8}765[^0-9a-z]{0,8}493/i;
const CONTRAT = JSON.parse(readFileSync(new URL('../api.contrat.json', import.meta.url), 'utf8')) as { paths: Record<string, Record<string, unknown>> };
const LECTURES = Object.keys(CONTRAT.paths).filter((p) => CONTRAT.paths[p]!.get);
type Lecteur = { get: Awaited<ReturnType<typeof agent>>['get'] };

async function scene() {
  const cedant = await account('cedant@example.ma', { organizationName: 'Cabinet Cédant' });
  const [org] = await db.select().from(organizations).where(eq(organizations.name, 'Cabinet Cédant'));
  const l = await makeListing(cedant.id, { rubric: 'transfer', title: 'Cabinet à céder', price: SECRET, priceUnit: 'total', city: 'Rabat', organizationId: org!.id, details: { priceVisible: false, chairs: 2 } });
  const { enqueueTuples, orgRef, PLATFORM, userRef } = await import('../src/modules/authz/authz.service.js');
  await enqueueTuples(db, { writes: [{ user: PLATFORM, relation: 'platform', object: `listing:${l.id}` }, { user: userRef(cedant.id), relation: 'owner', object: `listing:${l.id}` }, { user: orgRef(org!.id), relation: 'organization', object: `listing:${l.id}` }, { user: `listing:${l.id}`, relation: 'deal', object: `data_room:${l.id}` }] });
  const repreneur = (email: string) => account(email, { accountType: 'buyer', organizationName: undefined });
  const [client, demandeur, accepte] = [await repreneur('client@example.ma'), await repreneur('demandeur@example.ma'), await repreneur('accepte@example.ma')];
  const autre = await account('autre@example.ma', { organizationName: 'Cabinet Autre' });
  await makeListing(autre.id, { rubric: 'transfer', title: 'Autre cabinet', price: 900_000, priceUnit: 'total', city: 'Rabat', details: { priceVisible: true } });
  const [membre, admin, ancien] = [await account('membre@example.ma', { organizationName: 'Cabinet Membre' }), await account('admin@example.ma', { organizationName: 'Cabinet Admin' }), await account('ancien@example.ma', { organizationName: 'Cabinet Ancien' })];
  await joinOrg(org!.id, 'membre@example.ma', 'member');
  await joinOrg(org!.id, 'admin@example.ma', 'admin');
  await joinOrg(org!.id, 'ancien@example.ma', 'admin');
  await flushOutbox();
  // Traces laissées par chacun : favori, alerte, contact, financement, demande d'accès
  for (const p of [client, demandeur, accepte, autre, membre, admin, ancien]) {
    await p.post(`/api/immo/listings/${l.id}/favorite`).expect((r) => expect(r.status).toBeLessThan(300));
    await p.post('/api/alerts', { rubric: 'transfer', name: 'Rabat', filters: { city: 'Rabat' }, frequency: 'daily' }).expect(201);
    await p.post(`/api/immo/listings/${l.id}/contact`, { message: 'Bonjour, ce cabinet m’intéresse beaucoup.' }).expect(201);
    await p.post(`/api/transfer/listings/${l.id}/finance`, { personalContribution: 300_000 }).expect(201);
  }
  const { NDA_VERSION } = await import('../src/modules/transfer/transfer.nda.js');
  for (const p of [demandeur, accepte]) await p.post(`/api/transfer/listings/${l.id}/access`, { message: 'Je souhaite reprendre un cabinet à Rabat.', acceptNda: true, ndaVersion: NDA_VERSION }).expect(201);
  const mod = await staffAgent('nadia@wisal.ma', 'moderator');
  const sales = await staffAgent('karim@wisal.ma', 'sales');
  const [req] = await db.select().from(accessRequests).where(eq(accessRequests.buyerId, accepte.id));
  await sales.post(`/api/admin/transfer/access-requests/${req!.id}`, { decision: 'prequalify' }).expect(200);
  await cedant.post(`/api/transfer/my-listings/${l.id}/access-requests/${req!.id}`, { decision: 'approve' }).expect(200);
  // Modification par l'équipe : l'ancien et le nouveau prix entrent au journal
  await db.update(listings).set({ price: 1 }).where(eq(listings.id, l.id));
  await mod.a.patch(`/api/admin/content/listings/${l.id}`).set('X-CSRF-Token', mod.csrf).send({ data: { price: SECRET } }).expect(200);
  await db.update(listings).set({ status: 'published', expiresAt: new Date(Date.now() + 30 * DAY) }).where(eq(listings.id, l.id));
  const [doc] = await db.insert(documents).values({ contextType: 'data_room', contextId: l.id, storageKey: 'x', filename: 'bail.pdf', mime: 'application/pdf', sizeBytes: 1, sha256: 'x', uploadedById: cedant.id }).returning();
  await cedant.a.delete(`/api/account/organizations/${org!.id}/members/${ancien.id}`).set('X-CSRF-Token', cedant.csrf).send({}).expect(204);
  await flushOutbox();
  const dossiers = await db.select().from(leads).where(eq(leads.requesterId, accepte.id));
  const ids = [l.id, org!.id, accepte.id, cedant.id, req!.id, doc!.id, ...dossiers.map((d) => d.id)];
  return { l, org: org!, cedant, client, demandeur, accepte, autre, membre, admin, ancien, mod, sales, ids };
}

/** Toutes les lectures de l'API par cette personne : celles où le prix apparaît. Une limite de débit ou une panne ne prouverait rien. */
async function parcourir(p: Lecteur, l: { id: string; slug: string }, ids: string[], prefixe: (r: string) => boolean) {
  const vues: string[] = [];
  let lues = 0;
  for (const route of LECTURES.filter(prefixe)) {
    const param = /\{(\w+)\}/.exec(route)?.[1];
    const valeurs = !param ? [''] : /id$/i.test(param) ? ids : param === 'slug' ? [l.slug] : param === 'rubric' || param === 'section' ? ['transfer'] : [l.id];
    for (const v of valeurs) {
      const url = route.replace(/\{\w+\}/, v).replace(/\{\w+\}/g, l.id) + (route === '/api/admin/content/history' ? `?targetType=listing&targetId=${l.id}` : route === '/api/search/suggest' ? '?q=cabinet' : '');
      const r = await p.get(url).set('x-wisal-internal', INTERNE).buffer(true).parse((res, cb) => {
        const m: Buffer[] = [];
        res.on('data', (c: Buffer) => m.push(c));
        res.on('end', () => cb(null, Buffer.concat(m)));
      });
      expect(r.status, url).not.toBe(429);
      if (r.status === 200) lues++;
      const tout = JSON.stringify(r.headers) + (r.body as Buffer).toString('utf8');
      if (MONTANT.test(tout) || (r.status === 200 && !route.startsWith('/api/admin') && /"(ownerPrice|askingPrice)":\s*\d/.test(tout))) vues.push(route);
    }
  }
  return { vues: [...new Set(vues)].sort(), lues };
}
const site = (r: string) => !r.startsWith('/api/admin');
const equipe = (r: string) => r.startsWith('/api/admin');

describe('lectures de l’API', () => {
  it('le prix masqué n’apparaît nulle part pour qui n’y a pas droit, et seulement là où il est attendu pour les autres', { timeout: 600_000 }, async () => {
    const s = await scene();
    const visiteur = await agent();
    const voir = (p: Lecteur, zone = site) => parcourir(p, s.l, s.ids, zone);
    const interdits = { visiteur, client: s.client, autreVendeur: s.autre, demandeur: s.demandeur, accepte: s.accepte, membre: s.membre, ancien: s.ancien };
    for (const [nom, p] of Object.entries(interdits)) {
      const r = await voir(p);
      expect(r.vues, nom).toEqual([]);
      expect(r.lues, nom).toBeGreaterThan(45);
    }
    // Le détecteur voit bien le prix là où il doit être
    expect((await voir(s.cedant)).vues).toEqual(['/api/account/export', '/api/transfer/listings/{slug}']);
    expect((await voir(s.admin)).vues).toEqual(['/api/transfer/listings/{slug}']);

    // Équipe : la modération gère les annonces, les commerciaux lisent la demande de financement, les autres rôles rien
    for (const role of ['editor', 'notifications_manager']) {
      const p = await staffAgent(`${role.replace('_', '-')}@wisal.ma`, role);
      for (const zone of [site, equipe]) expect((await voir(p, zone)).vues, role).toEqual([]);
    }
    expect((await voir(s.sales)).vues).toEqual([]);
    expect((await voir(s.sales, equipe)).vues).toEqual(['/api/admin/crm/leads/{id}']);
    expect((await voir(s.mod, equipe)).vues).toEqual(expect.arrayContaining(['/api/admin/content/history', '/api/admin/content/listings', '/api/admin/content/listings/export.csv', '/api/admin/content/listings/{id}']));
    for (const p of [visiteur, s.accepte]) expect((await p.get('/api/admin/content/listings')).status).toBeGreaterThanOrEqual(401);

    // E-mails : alertes comprises, aucun ne porte le montant
    await db.execute(sql`update saved_searches set last_notified_at = now() - interval '8 days'`);
    await db.update(listings).set({ publishedAt: new Date() }).where(eq(listings.id, s.l.id));
    expect(await runAlerts(db)).toBeGreaterThan(0);
    expect(devOutbox.some((m) => m.html.includes(s.l.slug))).toBe(true);
    expect(devOutbox.filter((m) => MONTANT.test(`${m.subject} ${m.html} ${m.text}`)).map((m) => m.subject)).toEqual([]);
  });
});

it('administrateur parti : prix et dossier refusés tout de suite, même si la file des droits est arrêtée', async () => {
  const cedant = await account('cedant@example.ma', { organizationName: 'Cabinet Cédant' });
  const karim = await account('karim@example.ma', { organizationName: 'Cabinet Karim' });
  const [org] = await db.select().from(organizations).where(eq(organizations.name, 'Cabinet Cédant'));
  await joinOrg(org!.id, 'karim@example.ma', 'admin');
  const vente = { transaction: 'full_sale', category: 'general', title: 'Cabinet d’omnipratique à céder', description: 'Cabinet installé depuis 18 ans, deux fauteuils, assistante formée, bail commercial récent. Accompagnement possible.', city: 'Rabat', price: SECRET, organizationId: org!.id, details: { priceVisible: false } };
  const l = (await cedant.post('/api/transfer/my-listings', vente).expect(201)).body as { id: string; slug: string };
  await db.update(listings).set({ status: 'published', publishedAt: new Date(), expiresAt: new Date(Date.now() + 30 * DAY) }).where(eq(listings.id, l.id));
  await flushOutbox();
  const fiche = async () => JSON.stringify((await karim.get(`/api/transfer/listings/${l.slug}`).expect(200)).body);
  const dossier = async () => (await karim.get(`/api/transfer/listings/${l.id}/documents`)).status;
  expect([MONTANT.test(await fiche()), await dossier()]).toEqual([true, 200]);
  await cedant.send('delete', `/api/account/organizations/${org!.id}/members/${karim.id}`).expect(204);
  expect([MONTANT.test(await fiche()), await dossier()]).toEqual([false, 403]);
});

describe('déduction du prix', () => {
  it('recherche : le même résultat quel que soit le montant masqué (bornes, tris, total, pages, encart)', async () => {
    const seller = await account('cedant@example.ma');
    const ids: string[] = [];
    for (const [title, price, priceVisible] of [['Bas', 1_000_000, true], ['Caché A', 1, false], ['Moyen', 2_000_000, true], ['Caché B', 1, undefined], ['Haut', 3_000_000, true]] as const) {
      const l = await makeListing(seller.id, { rubric: 'transfer', title, price, priceUnit: 'total', details: priceVisible === undefined ? {} : { priceVisible } });
      if (!priceVisible) ids.push(l.id);
    }
    const v = await agent();
    const tout = async () => {
      const out: string[] = [];
      for (const sort of ['', 'recent', 'relevance', 'price_asc', 'price_desc'])
        for (const borne of ['', 'maxPrice=0', 'maxPrice=1500000', 'maxPrice=1000000000', 'minPrice=1500000', 'q=cache', 'perPage=2&page=2'])
          for (const chemin of ['/api/transfer/listings', '/api/immo/listings']) out.push(JSON.stringify((await v.get(`${chemin}?${[sort && `sort=${sort}`, borne].filter(Boolean).join('&')}`)).body));
      out.push(JSON.stringify((await v.get('/api/immo/barometer')).body), JSON.stringify((await v.get('/api/search/suggest?q=cache')).body));
      return out;
    };
    const petit = await tout();
    await db.update(listings).set({ price: 2_500_000 }).where(sql`${listings.id} in (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})`);
    expect(await tout()).toEqual(petit);
  });

  it('demande recopiée avec un prix deviné : même réponse que le prix soit juste ou faux', async () => {
    const seller = await account('cedant@example.ma');
    const buyer = await account('repreneur@example.ma', { accountType: 'buyer', organizationName: undefined });
    const l = await makeListing(seller.id, { rubric: 'transfer', title: 'Cabinet à céder', price: SECRET, priceUnit: 'total', details: { priceVisible: false } });
    const vraie = (await buyer.post(`/api/transfer/listings/${l.id}/finance`, {}).expect(201)).body.reference as string;
    const deviner = async (askingPrice: number) => {
      const r = await buyer.post('/api/leads', { rubric: 'finance', type: 'financement_reprise', subjectType: 'listing', subjectId: l.id, city: l.city, data: { purpose: 'reprise', listingTitle: l.title, askingPrice, askingPriceVisible: false, personalContribution: null } });
      expect(r.status).toBe(201);
      return r.body.reference === vraie;
    };
    expect([await deviner(SECRET - 1), await deviner(SECRET)]).toEqual([false, false]);
  });
});
