import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { auditLogs, campusEvents, contentTrash, listings, memberships, organizations, reports, users } from '../src/db/schema.js';
import { trashCampusEvent } from '../src/modules/admin-content/admin-content.catalog.js';
import { createListing } from '../src/modules/listings/listings.service.js';
import { devOutbox, sendMail } from '../src/shared/email/mailer.js';
import { demoDataRefusal, isExampleEmail } from '../src/shared/example-data.js';
import { agent, registeredAgent, resetDb, staffAgent } from './helpers.js';

beforeEach(resetDb);

const immo = (title: string) => ({
  transaction: 'rent',
  category: 'bare_premises',
  title,
  description: 'Local de démonstration avec arrivées d’eau et évacuations, proche du tramway, idéal pour un cabinet.',
  city: 'Casablanca',
  price: 9000,
  priceUnit: 'month',
  surfaceM2: 70,
  details: { dentalSuitable: true },
});

/** Un compte d'exemple (avec sa structure) et une annonce publiée, à côté d'une vraie annonce. */
async function seedMixed() {
  const [ex] = await db
    .insert(users)
    .values({ email: 'cabinet@exemple.wisal.ma', passwordHash: 'x', firstName: 'Ex', lastName: 'Emple', phone: '+212600000000', accountType: 'practitioner', status: 'active', referralCode: 'EXDEMO01', isExample: true })
    .returning();
  const [org] = await db.insert(organizations).values({ type: 'cabinet', name: 'Cabinet d’exemple', isExample: true }).returning();
  await db.insert(memberships).values({ userId: ex!.id, organizationId: org!.id, role: 'owner' });
  const exListing = await createListing(db, 'immo', ex!.id, immo('Local d’exemple à Maârif pour cabinet') as never);
  await db.update(listings).set({ status: 'published', publishedAt: new Date(), expiresAt: new Date(Date.now() + 86_400_000), isExample: true }).where(eq(listings.id, exListing.id));
  await db.insert(campusEvents).values({ slug: 'exemple-forum', title: 'Forum d’exemple', kind: 'fair', description: 'Événement d’exemple pour la démonstration.', city: 'Rabat', startsAt: new Date(Date.now() + 86_400_000), status: 'published', isExample: true });

  const real = await registeredAgent({ email: 'vrai@cabinet.ma' });
  const [realUser] = await db.select().from(users).where(eq(users.email, 'vrai@cabinet.ma'));
  const realListing = await createListing(db, 'immo', realUser!.id, immo('Vrai local à Gauthier pour cabinet dentaire') as never);
  await db.update(listings).set({ status: 'published', publishedAt: new Date(), expiresAt: new Date(Date.now() + 86_400_000) }).where(eq(listings.id, realListing.id));
  return { ex: ex!, exListing, realListing, real };
}

describe('données d’exemple (démo client)', () => {
  it('le badge « Exemple » est exposé par l’API publique', async () => {
    const { exListing, realListing } = await seedMixed();
    const ag = await agent();
    const search = await ag.get('/api/immo/listings');
    const byId = new Map((search.body.items as { id: string; isExample: boolean }[]).map((i) => [i.id, i.isExample]));
    expect(byId.get(exListing.id)).toBe(true);
    expect(byId.get(realListing.id)).toBe(false);
    expect((await ag.get(`/api/immo/listings/${exListing.slug}`)).body.isExample).toBe(true);
    // Actualités : la fiche article porte aussi le marquage
    const { createPage } = await import('../src/modules/cms/cms.service.js');
    const page = await createPage(db, { type: 'article', slug: 'exemple-article', title: 'Article d’exemple', locale: 'fr', blocks: [], status: 'published', publishedAt: new Date(), isExample: true } as never, exListing.ownerId);
    expect(page.id).toBeTruthy();
    expect((await ag.get('/api/media/articles/article/exemple-article')).body.isExample).toBe(true);
    const events = await ag.get('/api/campus/events');
    expect(events.body.items[0]).toMatchObject({ slug: 'exemple-forum', isExample: true });
  });

  it('suppression réservée au super-admin, confirmation saisie, journalisée, sans toucher aux vraies données', async () => {
    const { ex, exListing, realListing } = await seedMixed();
    const moderator = await staffAgent('modo@wisal.ma', 'moderator');
    expect((await moderator.get('/api/admin/demo-data')).status).toBe(403);
    expect((await moderator.post('/api/admin/demo-data/purge', { confirm: 'SUPPRIMER LES EXEMPLES' })).status).toBe(403);

    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    const counts = await admin.get('/api/admin/demo-data');
    expect(counts.status).toBe(200);
    expect(counts.body.counts).toMatchObject({ users: 1, organizations: 1, listings: { immo: 1 }, campusEvents: 1 });
    expect((await admin.post('/api/admin/demo-data/purge', { confirm: 'oui' })).status).toBe(400);

    const purge = await admin.post('/api/admin/demo-data/purge', { confirm: 'SUPPRIMER LES EXEMPLES' });
    expect(purge.status).toBe(200);
    expect(purge.body.total).toBeGreaterThanOrEqual(4);
    expect(await db.select().from(users).where(eq(users.id, ex.id))).toHaveLength(0);
    expect(await db.select().from(listings).where(eq(listings.id, exListing.id))).toHaveLength(0);
    expect(await db.select().from(listings).where(eq(listings.id, realListing.id))).toHaveLength(1);
    expect(await db.select().from(users).where(eq(users.email, 'vrai@cabinet.ma'))).toHaveLength(1);
    const [log] = await db.select().from(auditLogs).where(eq(auditLogs.action, 'demo.examples_purged'));
    expect(log?.actorId).toBeTruthy();
    expect((await admin.get('/api/admin/demo-data')).body.total).toBe(0);
  });

  it('#60 : la corbeille et les signalements ne gardent aucune ligne vers un contenu d’exemple supprimé ; vraies données et journal intacts', async () => {
    const { exListing, realListing } = await seedMixed();
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    const [ev] = await db.select().from(campusEvents).where(eq(campusEvents.slug, 'exemple-forum'));
    // Contenus d'exemple ET vrai contenu mis à la corbeille par l'équipe, signalements sur les deux
    expect((await admin.a.delete(`/api/admin/content/listings/${exListing.id}`).set('X-CSRF-Token', admin.csrf).send({ reason: 'test' })).status).toBe(200);
    expect((await admin.a.delete(`/api/admin/content/listings/${realListing.id}`).set('X-CSRF-Token', admin.csrf).send({ reason: 'test' })).status).toBe(200);
    await trashCampusEvent(db, ev!.id, 'test', (await db.select().from(users).where(eq(users.email, 'sara@wisal.ma')))[0]!.id);
    await db.insert(reports).values([
      { targetType: 'listing', targetId: exListing.id, reason: 'fraud' },
      { targetType: 'listing', targetId: realListing.id, reason: 'fraud' },
    ]);
    expect(await db.select().from(contentTrash)).toHaveLength(3);
    const auditBefore = (await db.select().from(auditLogs)).length;

    expect((await admin.post('/api/admin/demo-data/purge', { confirm: 'SUPPRIMER LES EXEMPLES' })).status).toBe(200);
    const left = await db.select().from(contentTrash);
    expect(left.map((t) => t.targetId)).toEqual([realListing.id]);
    expect((await db.select().from(reports)).map((r) => r.targetId)).toEqual([realListing.id]);
    // La corbeille de l'admin s'affiche et la restauration du vrai contenu fonctionne
    const trash = await admin.get('/api/admin/content/trash');
    expect(trash.status).toBe(200);
    expect(trash.body.items).toHaveLength(1);
    expect((await admin.post(`/api/admin/content/trash/${left[0]!.id}/restore`)).status).toBe(200);
    // Journal d'audit : rien d'effacé (append-only), la suppression y est consignée avec les orphelins retirés
    const logs = await db.select().from(auditLogs);
    expect(logs.length).toBeGreaterThan(auditBefore);
    expect(logs.find((l) => l.action === 'demo.examples_purged')?.meta).toMatchObject({ orphans: { trash: 2, reports: 1 } });
  });

  it('aucun email n’est envoyé aux adresses d’exemple', async () => {
    devOutbox.length = 0;
    await sendMail({ to: 'demo.praticien@exemple.wisal.ma', subject: 'Test', html: '<p>x</p>', text: 'x' });
    expect(devOutbox).toHaveLength(0);
    await sendMail({ to: 'vrai@cabinet.ma', subject: 'Test', html: '<p>x</p>', text: 'x' });
    expect(devOutbox).toHaveLength(1);
    expect(isExampleEmail('X@EXEMPLE.WISAL.MA')).toBe(true);
    expect(isExampleEmail('x@wisal.ma')).toBe(false);
  });

  it('chargement refusé en production sauf instance de démonstration autorisée hors wisal.ma', () => {
    const local = 'postgresql://postgres@127.0.0.1:5432/wisal';
    expect(demoDataRefusal({ NODE_ENV: 'development', DATABASE_URL: local, WEB_URL: 'http://localhost:3000' })).toBeNull();
    expect(demoDataRefusal({ NODE_ENV: 'development', DATABASE_URL: 'postgresql://u@db.example.net/wisal', WEB_URL: 'http://localhost:3000' })).toMatch(/pas locale/);
    expect(demoDataRefusal({ NODE_ENV: 'production', DATABASE_URL: local, WEB_URL: 'https://demo.wisal.ma' })).toMatch(/DEMO_DATA_ALLOWED/);
    expect(demoDataRefusal({ NODE_ENV: 'production', DATABASE_URL: local, WEB_URL: 'https://wisal.ma', DEMO_DATA_ALLOWED: 'true' })).toMatch(/site public/);
    expect(demoDataRefusal({ NODE_ENV: 'production', DATABASE_URL: local, WEB_URL: 'https://demo.wisal.ma', API_PUBLIC_URL: 'https://api.wisal.ma', DEMO_DATA_ALLOWED: 'true' })).toMatch(/site public/);
    expect(demoDataRefusal({ NODE_ENV: 'production', DATABASE_URL: local, WEB_URL: 'https://demo.wisal.ma', API_PUBLIC_URL: 'https://api-demo.wisal.ma', DEMO_DATA_ALLOWED: 'true' })).toBeNull();
  });

  it('écriture dans une rubrique sans revalidation fine : le site est revalidé (liste, fiches, plan du site)', async () => {
    const { env } = await import('../src/config/env.js');
    const { revalidationRequests } = await import('../src/shared/revalidate.js');
    const saved = { u: env.SITE_REVALIDATE_URL, t: env.REVALIDATE_TOKEN };
    (env as { SITE_REVALIDATE_URL?: string }).SITE_REVALIDATE_URL = 'http://site.test/api/revalidate';
    (env as { REVALIDATE_TOKEN?: string }).REVALIDATE_TOKEN = 'r'.repeat(40);
    try {
      const editor = await staffAgent('redac@wisal.ma', 'editor');
      revalidationRequests.length = 0;
      const created = await editor.post('/api/admin/campus/events', { title: 'Forum de test', kind: 'fair', description: 'Événement de test pour la revalidation du site.', city: 'Rabat', startsAt: new Date(Date.now() + 86_400_000).toISOString(), status: 'published' });
      expect(created.status).toBe(201);
      await new Promise((r) => setTimeout(r, 50)); // revalidation déclenchée à la fin de la réponse
      expect(revalidationRequests.flat()).toEqual(expect.arrayContaining(['campus-events', 'sitemap']));
      revalidationRequests.length = 0;
      // Suppression = corbeille 30 jours (ADMIN-CRUD-2) : l'événement quitte le site, le site est revalidé
      await editor.a.delete(`/api/admin/campus/events/${created.body.id}`).set('X-CSRF-Token', editor.csrf).send({}).expect(200);
      await new Promise((r) => setTimeout(r, 50));
      expect(revalidationRequests.flat()).toEqual(expect.arrayContaining(['campus-events', 'sitemap']));
      // Lecture ou écriture refusée : aucune revalidation
      revalidationRequests.length = 0;
      await editor.get('/api/admin/campus/events');
      expect((await editor.post('/api/admin/campus/events', { title: 'x' })).status).toBe(400);
      await new Promise((r) => setTimeout(r, 50));
      expect(revalidationRequests).toHaveLength(0);
    } finally {
      (env as { SITE_REVALIDATE_URL?: string }).SITE_REVALIDATE_URL = saved.u;
      (env as { REVALIDATE_TOKEN?: string }).REVALIDATE_TOKEN = saved.t;
    }
  });

  it('modifier le titre d’un événement Campus ne le dépublie pas (non-régression)', async () => {
    const editor = await staffAgent('redac2@wisal.ma', 'editor');
    const e = await editor.post('/api/admin/campus/events', { title: 'Forum à modifier', kind: 'fair', description: 'Événement de test pour la modification partielle.', city: 'Rabat', startsAt: new Date(Date.now() + 86_400_000).toISOString(), status: 'published' });
    expect(e.status).toBe(201);
    const patched = await editor.a.patch(`/api/admin/campus/events/${e.body.id}`).set('X-CSRF-Token', editor.csrf).send({ title: 'Forum modifié' });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ title: 'Forum modifié', status: 'published' });
    expect((await editor.get(`/api/campus/events/${e.body.slug}`)).body.title).toBe('Forum modifié');
  });

  it('Fournitures : supprimer un produit efface aussi ses images du disque (non-régression)', async () => {
    const { existsSync } = await import('node:fs');
    const sharp = (await import('sharp')).default;
    const boss = await staffAgent('boss@wisal.ma', 'super_admin');
    const p = await boss.post('/api/admin/supply/products', { name: 'Produit à supprimer', status: 'active', variants: [{ sku: 'DEL-1', label: 'Unité', priceCents: 1000, stock: 1 }] });
    expect(p.status).toBe(201);
    const jpeg = await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 200, g: 190, b: 180 } } }).jpeg().toBuffer();
    await boss.a.post(`/api/admin/supply/products/${p.body.id}/images`).set('X-CSRF-Token', boss.csrf).attach('images', jpeg, 'p.jpg').expect(201);
    const { supplyProductImages } = await import('../src/db/schema.js');
    const [img] = await db.select().from(supplyProductImages).where(eq(supplyProductImages.productId, p.body.id));
    const file = `./storage-test/public/${img!.storageKey}-lg.webp`;
    expect(existsSync(file)).toBe(true);
    // Suppression = corbeille 30 jours (ADMIN-CRUD-2) : fichiers conservés pour la restauration…
    await boss.a.delete(`/api/admin/supply/products/${p.body.id}`).set('X-CSRF-Token', boss.csrf).send({}).expect(200);
    expect(existsSync(file)).toBe(true);
    // …puis effacés à la suppression définitive depuis la corbeille
    const { contentTrash } = await import('../src/db/schema.js');
    const [t] = await db.select().from(contentTrash).where(eq(contentTrash.targetId, p.body.id));
    await boss.a.delete(`/api/admin/content/trash/${t!.id}`).set('X-CSRF-Token', boss.csrf).expect(200);
    expect(existsSync(file)).toBe(false);
  });
});
