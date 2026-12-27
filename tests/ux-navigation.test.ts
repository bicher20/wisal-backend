import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { PoolClient } from 'pg';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, pool } from '../src/db/client.js';
import { listings, users } from '../src/db/schema.js';
import { blockSchema } from '../src/modules/cms/cms.schema.js';
import { isCardPaymentAvailable } from '../src/modules/payments/payments.service.js';
import { app, registeredAgent, resetDb, staffAgent } from './helpers.js';

const mettre = (ed: Awaited<ReturnType<typeof staffAgent>>, url: string, value: unknown) => ed.a.put(url).set('X-CSRF-Token', ed.csrf).send({ value });
const lire = (f: string) => readFile(path.resolve('drizzle', f), 'utf8');
// Une annonce retenue laissée ici ferait refuser le retour arrière de la 0060 dans un autre fichier
afterAll(resetDb);
const compte = async (accountType: string, suite = '') => {
  const email = `${accountType}${suite}@exemple.test`;
  const a = await registeredAgent({ email });
  const [u] = await db.update(users).set({ accountType: accountType as 'practitioner' }).where(eq(users.email, email)).returning();
  return { a, id: u!.id };
};
const annonce = async (ownerId: string, plus: Partial<typeof listings.$inferInsert> = {}) => {
  const slug = `annonce-${randomUUID().slice(0, 8)}`;
  const hier = new Date(Date.now() - 86_400_000);
  await db.insert(listings).values({ rubric: 'immo', transaction: 'rent', category: 'office', title: 'Local clair à louer', slug, description: 'Un local clair, bien placé, prêt à être aménagé.', city: 'Rabat', ownerId, status: 'expired', publishedAt: new Date(hier.getTime() - 86_400_000), expiresAt: hier, ...plus });
  return slug;
};

describe('GET /api/site/pricing', () => {
  beforeEach(resetDb);
  it('public, tiré des réglages : un changement dans l’admin se voit aussitôt ; aucune donnée interne', async () => {
    const lu = async () => (await request(app).get('/api/site/pricing')).body;
    expect(await lu()).toEqual({
      cardPayment: isCardPaymentAvailable(),
      credits: { welcome: 10, perCv: 1, packs: expect.arrayContaining([{ key: 'pro', label: 'Pro', credits: 50, priceMad: 1190 }]) },
      featured: expect.arrayContaining([{ key: 'semaine', label: '7 jours', days: 7, priceMad: 149 }]),
    });
    const a = await staffAgent('admin@exemple.test', 'super_admin');
    expect((await mettre(a, '/api/admin/settings/credits.costs', { cvUnlock: 3 })).status).toBe(200);
    expect((await lu()).credits.perCv).toBe(3);
  });
});

describe('« Qui sommes-nous » : parties à remplir', () => {
  beforeEach(resetDb);
  it('vides au départ ; remplies dans Libellés et listes, puis vidées, sans jamais de texte inventé', async () => {
    const a = await staffAgent('redaction@exemple.test', 'super_admin');
    const lu = async () => (await request(app).get('/api/content/dictionary')).body;
    expect([(await lu()).texts['apropos.lien_editeur'], (await lu()).lists['apropos.equipe']]).toEqual(['', []]);
    const equipe = '/api/admin/dictionary/entries/apropos.equipe';
    expect((await mettre(a, equipe, { items: [{ value: 'a', label: { fr: 'Personne Essai' }, description: { fr: 'Conseil' } }] })).status).toBe(200);
    expect((await lu()).lists['apropos.equipe']).toEqual([{ value: 'a', label: 'Personne Essai', description: 'Conseil' }]);
    expect((await mettre(a, equipe, { items: [] })).status).toBe(200);
    expect((await lu()).lists['apropos.equipe']).toEqual([]);
  });
});

describe('GET /api/account/usages', () => {
  beforeEach(resetDb);
  it('réservé au compte connecté', async () => {
    expect((await request(app).get('/api/account/usages')).status).toBe(401);
  });

  it('ce qu’il peut publier suit les règles des routes ; l’activité ne compte que ses propres éléments', async () => {
    const dentiste = await compte('practitioner');
    const candidat = await compte('candidate');
    await annonce(dentiste.id);
    const d = (await dentiste.a.get('/api/account/usages')).body;
    expect(d.canPublish).toEqual({ listing: true, resale: true, job: true, course: false });
    expect(d.activity).toEqual({ listings: true, transfers: false, resales: false, career: false, lab: false, academy: false, orders: false, pro: false });
    const c = (await candidat.a.get('/api/account/usages')).body;
    expect(c.canPublish).toEqual({ listing: false, resale: false, job: false, course: false });
    expect(Object.values(c.activity).some(Boolean)).toBe(false);
  });

  it('annonce en attente d’une décision de l’équipe : rien n’en paraît', async () => {
    const { a, id } = await compte('practitioner');
    await annonce(id, { rubric: 'transfer', transaction: 'sale', category: 'cabinet', status: 'archived', heldAt: new Date() });
    expect((await a.get('/api/account/usages')).body.activity.transfers).toBe(false);
  });
});

describe('annonce absente : ce que l’API dit au public', () => {
  beforeEach(resetDb);
  const code = async (chemin: string) => {
    const r = await request(app).get(chemin);
    return [r.status, r.body.code];
  };
  it('durée finie : LISTING_ENDED, toujours en 404', async () => {
    const { id } = await compte('owner');
    expect(await code(`/api/immo/listings/${await annonce(id)}`)).toEqual([404, 'LISTING_ENDED']);
    // Pas encore passée en « expirée » par la tâche de nuit
    expect(await code(`/api/immo/listings/${await annonce(id, { status: 'published' })}`)).toEqual([404, 'LISTING_ENDED']);
  });

  it('retirée, refusée, brouillon, retenue, cession ou inconnue : la même réponse, mot pour mot', async () => {
    const { id } = await compte('practitioner');
    const inconnue = await request(app).get('/api/immo/listings/annonce-inconnue');
    expect(inconnue.status).toBe(404);
    const cas: Partial<typeof listings.$inferInsert>[] = [{ status: 'archived' }, { status: 'rejected' }, { status: 'draft', publishedAt: null, expiresAt: null }, { status: 'pending_review' }, { heldAt: new Date() }];
    for (const c of cas) {
      const r = await request(app).get(`/api/immo/listings/${await annonce(id, c)}`);
      expect([r.status, r.body.code, r.body.message], JSON.stringify(c)).toEqual([404, inconnue.body.code, inconnue.body.message]);
    }
    const cession = await request(app).get(`/api/transfer/listings/${await annonce(id, { rubric: 'transfer', transaction: 'sale', category: 'cabinet' })}`);
    expect([cession.status, cession.body.code, cession.body.message]).toEqual([404, inconnue.body.code, inconnue.body.message]);
  });
});

describe('migration 0067 : une personnalisation n’est jamais écrasée', () => {
  let client: PoolClient;
  beforeEach(async () => {
    client = await pool.connect();
    await client.query('BEGIN');
    await client.query("DELETE FROM cms_pages WHERE slug IN ('accueil', 'qui-sommes-nous'); DELETE FROM cms_menus");
  });
  afterEach(async () => {
    await client.query('ROLLBACK');
    client.release();
  });
  const migrer = async () => {
    for (const s of (await lire('0067_ux_navigation.sql')).split('--> statement-breakpoint')) await client.query(s);
  };
  const annuler = async () => {
    const s = await lire('rollback/0067_ux_navigation.down.sql');
    await client.query(s.slice(s.indexOf('INSERT INTO'), s.indexOf('DELETE FROM drizzle')));
  };
  const LIVRE = [{ label: 'Espace candidats', href: '/candidats' }, { label: 'Publier une annonce', href: '/immo/publier' }];
  const actions = async () => (await client.query<{ items: unknown }>("SELECT items FROM cms_menus WHERE key = 'header_actions'")).rows[0]?.items;
  const menu = (items: unknown, draft: unknown = null) => client.query("INSERT INTO cms_menus (key, items, draft) VALUES ('header_actions', $1, $2)", [JSON.stringify(items), draft && JSON.stringify(draft)]);
  const accueil = async (titre: string, updatedBy: string | null = null, draft: string | null = null) =>
    (await client.query<{ id: string }>("INSERT INTO cms_pages (type, slug, locale, title, blocks, draft, version, status, updated_by_id) VALUES ('page', 'accueil', 'fr', 'Accueil', $1, $2, 4, 'published', $3) RETURNING id", [JSON.stringify([{ type: 'hero', title: titre, bullets: ['Gratuit pour les praticiens', 'Autre'] }]), draft, updatedBy])).rows[0]!.id;
  const etat = async (id: string) => (await client.query('SELECT p.version, p.blocks->0->\'bullets\'->>0 AS puce, (SELECT count(*)::int FROM cms_page_versions v WHERE v.page_id = p.id) AS versions FROM cms_pages p WHERE id = $1', [id])).rows[0];

  it('boutons livrés : retirés, puis remis par le retour arrière', async () => {
    await menu(LIVRE);
    await migrer();
    expect(await actions()).toBeUndefined();
    await annuler();
    expect(await actions()).toEqual(LIVRE);
  });

  it('boutons modifiés par l’équipe, ou brouillon en cours : gardés', async () => {
    const perso = [{ label: 'Déposer une annonce', href: '/immo/publier' }];
    await menu(perso);
    await migrer();
    expect(await actions()).toEqual(perso);
    await client.query('DELETE FROM cms_menus');
    await menu(LIVRE, perso);
    await migrer();
    expect(await actions()).toEqual(LIVRE);
  });

  it('accueil jamais modifié par l’équipe : la phrase change, même si le reste de la page n’est plus celui livré', async () => {
    const id = await accueil('Un titre livré plus tard');
    await migrer();
    expect(await etat(id)).toEqual({ version: 5, puce: 'Compte et demandes gratuits', versions: 1 });
    await annuler();
    expect(await etat(id)).toMatchObject({ puce: 'Gratuit pour les praticiens' });
  });

  it('accueil modifié par l’équipe, ou brouillon en cours : rien ne bouge', async () => {
    for (const [qui, brouillon] of [[randomUUID(), null], [null, '{"title":"Brouillon"}']] as const) {
      const id = await accueil('Accueil', qui, brouillon);
      await migrer();
      expect(await etat(id)).toEqual({ version: 4, puce: 'Gratuit pour les praticiens', versions: 0 });
      await client.query('DELETE FROM cms_pages WHERE id = $1', [id]);
    }
  });

  it('« Qui sommes-nous » : créée et publiée avec des blocs que l’admin accepte ; une page déjà là est gardée', async () => {
    await migrer();
    const lue = async () => (await client.query<{ title: string; status: string; blocks: unknown[] }>("SELECT title, status, blocks FROM cms_pages WHERE slug = 'qui-sommes-nous'")).rows;
    const [p] = await lue();
    expect(p).toMatchObject({ title: 'Qui sommes-nous', status: 'published' });
    for (const b of p!.blocks) expect(blockSchema.safeParse(b).success, JSON.stringify(b)).toBe(true);
    expect(p!.blocks).toContainEqual({ type: 'main' });
    await client.query("UPDATE cms_pages SET title = 'Texte de l’équipe' WHERE slug = 'qui-sommes-nous'");
    await migrer();
    expect((await lue()).map((x) => x.title)).toEqual(['Texte de l’équipe']);
  });
});
