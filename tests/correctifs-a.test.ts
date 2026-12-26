// Non-régression des constats de la vérification A→Z du 19/12/2026 corrigés par CORRECTIFS-A (API).
// Chaque bloc porte l'identifiant du constat (tech-NN, parcours-NN, admin-NN, #NN du backlog).
import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { cmsPages, contentTrash, emailDeliveries, emailUsage, memberships, organizations, settings, staffNotifications, taxonomyTerms, users } from '../src/db/schema.js';
import { env } from '../src/config/env.js';
import { resaleSchema } from '../src/modules/equip/equip.schema.js';
import { sitemapSection } from '../src/modules/seo/seo.service.js';
import { revalidationRequests } from '../src/shared/revalidate.js';
import { createLead } from '../src/modules/leads/leads.service.js';
import { emailsMaintenance } from '../src/modules/emails/emails.service.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { inputArgs } from '../src/modules/mediatheque/video.js';
import { agent, flushOutbox, registeredAgent, resetDb, staffAgent } from './helpers.js';
import { normalizeTuples } from '../src/modules/authz/fga.js';
import { outbox } from '../src/db/schema.js';

beforeEach(async () => {
  await resetDb();
  await db.execute(sql`truncate table content_trash, academy_registrations, academy_sessions, academy_courses restart identity cascade`);
});

type Ag = Awaited<ReturnType<typeof staffAgent>>;
const send = (ag: Ag, method: 'patch' | 'delete', url: string, body: object = {}) => ag.a[method](url).set('X-CSRF-Token', ag.csrf).send(body);
const userId = async (email: string) => (await db.select().from(users).where(eq(users.email, email)))[0]!.id;
const orgOf = async (uid: string) => (await db.select().from(memberships).where(eq(memberships.userId, uid)))[0]!.organizationId;

const immo = () => ({
  transaction: 'rent',
  category: 'medical_floor',
  title: 'Plateau médical de 120 m² idéal cabinet dentaire',
  description: 'Plateau lumineux au 2e étage avec ascenseur, arrivées d’eau prévues pour trois fauteuils, proche tramway.',
  city: 'Casablanca',
  district: 'Maârif',
  price: 18000,
  priceUnit: 'month',
  surfaceM2: 120,
  details: { floor: 2, elevator: true },
});
const course = (over: Record<string, unknown> = {}) => ({
  title: 'Implantologie : les bases chirurgicales',
  summary: 'Deux jours pour maîtriser la pose d’implants simples en cabinet.',
  description: 'Programme complet : indications, planification, chirurgie guidée, gestion des complications et suivi. Travaux pratiques sur modèles.',
  theme: 'implantologie',
  audiences: ['dentist'],
  format: 'in_person',
  ...over,
});
const session = () => {
  const start = new Date(Date.now() + 20 * 24 * 3600_000);
  return { startsAt: start.toISOString(), endsAt: new Date(start.getTime() + 8 * 3600_000).toISOString(), city: 'Casablanca', price: 2500, capacity: 12 };
};

describe('tech-01 : le rédacteur n’accède plus aux contenus des membres', () => {
  it('annonces et fiches pros des membres : lecture, export, modification, corbeille, restauration refusées (403) ; modération OK', async () => {
    await registeredAgent();
    const mod = await staffAgent('mod@wisal.ma', 'moderator');
    const l = await mod.post('/api/admin/content/listings', { rubric: 'immo', ownerId: await userId('dr.amal@example.ma'), data: immo() });
    expect(l.status).toBe(201);
    const ed = await staffAgent('redac@wisal.ma', 'editor');
    for (const url of ['/api/admin/content/listings', '/api/admin/content/listings?rubric=transfer', `/api/admin/content/listings/${l.body.id}`, '/api/admin/content/listings/export.csv', '/api/admin/content/pros', '/api/admin/content/pros/export.csv', '/api/admin/content/owners?q=amal', '/api/admin/content/organizations'])
      expect((await ed.get(url)).status, url).toBe(403);
    expect((await send(ed, 'patch', `/api/admin/content/listings/${l.body.id}`, { data: { title: 'Titre modifié par la rédaction' } })).status).toBe(403);
    expect((await send(ed, 'delete', `/api/admin/content/listings/${l.body.id}`, { reason: 'x' })).status).toBe(403);
    expect((await ed.post(`/api/admin/content/listings/${l.body.id}/status`, { action: 'unpublish' })).status).toBe(403);
    expect((await ed.post('/api/admin/content/listings/bulk', { ids: [l.body.id], action: 'trash' })).status).toBe(403);
    expect((await ed.post('/api/admin/content/listings', { rubric: 'immo', ownerId: await userId('dr.amal@example.ma'), data: immo() })).status).toBe(403);
    // Corbeille : l'annonce mise à la corbeille par la modération est invisible et non restaurable pour la rédaction
    await send(mod, 'delete', `/api/admin/content/listings/${l.body.id}`, { reason: 'Doublon' }).expect(200);
    const [t] = await db.select().from(contentTrash);
    expect((await ed.get('/api/admin/content/trash')).body.total).toBe(0);
    expect((await mod.get('/api/admin/content/trash')).body.total).toBe(1);
    expect((await ed.post(`/api/admin/content/trash/${t!.id}/restore`)).status).toBe(403);
    expect((await ed.get(`/api/admin/content/history?targetType=listing&targetId=${l.body.id}`)).status).toBe(403);
    expect((await mod.get(`/api/admin/content/history?targetType=listing&targetId=${l.body.id}`)).status).toBe(200);
    // Route membre : toujours refusée au rédacteur
    expect((await ed.get(`/api/admin/content/listings/${l.body.id}`)).status).toBe(403);
  });

  it('formations : le rédacteur ne voit et ne gère que celles de Wisal ; les formations d’organismes restent à la modération', async () => {
    await registeredAgent({ email: 'of@example.ma', accountType: 'training_org', organizationName: 'Institut Atlas' });
    const orgId = await orgOf(await userId('of@example.ma'));
    const mod = await staffAgent('mod@wisal.ma', 'moderator');
    const ed = await staffAgent('redac@wisal.ma', 'editor');
    const orgCourse = await mod.post('/api/admin/content/courses', course({ organizationId: orgId }));
    expect(orgCourse.status).toBe(201);
    // Création au nom d'un organisme : refus explicite (403, plus de 404 trompeur)
    const refused = await ed.post('/api/admin/content/courses', course({ organizationId: orgId }));
    expect(refused.status).toBe(403);
    expect(refused.body.message).toMatch(/modération/);
    expect((await ed.get(`/api/admin/content/courses/${orgCourse.body.id}`)).status).toBe(403);
    expect((await send(ed, 'patch', `/api/admin/content/courses/${orgCourse.body.id}`, { title: 'Titre modifié par la rédaction' })).status).toBe(403);
    expect((await ed.post(`/api/admin/content/courses/${orgCourse.body.id}/sessions`, session())).status).toBe(403);
    expect((await send(ed, 'delete', `/api/admin/content/courses/${orgCourse.body.id}`, {})).status).toBe(403);
    expect((await ed.post('/api/admin/content/courses/bulk', { ids: [orgCourse.body.id], action: 'unpublish' })).body.failed).toBe(1);
    // Formation de Wisal : création, session, publication (admin-04), liste filtrée
    const own = await ed.post('/api/admin/content/courses', course({ title: 'Webinaire Wisal : ouvrir son cabinet' }));
    expect(own.status).toBe(201);
    const list = await ed.get('/api/admin/content/courses');
    expect(list.body.items.map((c: { id: string }) => c.id)).toEqual([own.body.id]);
    expect((await mod.get('/api/admin/content/courses')).body.total).toBe(2);
    const csv = await ed.get('/api/admin/content/courses/export.csv');
    expect(csv.text).not.toContain('Institut Atlas');
    // Session d'une formation d'organisme créée par la modération : rédaction refusée
    const orgSession = await mod.post(`/api/admin/content/courses/${orgCourse.body.id}/sessions`, session());
    expect(orgSession.status).toBe(201);
    expect((await send(ed, 'patch', `/api/admin/content/sessions/${orgSession.body.id}`, { capacity: 20 })).status).toBe(403);
    expect((await ed.get(`/api/admin/content/history?targetType=academy_course&targetId=${orgCourse.body.id}`)).status).toBe(403);
    expect((await ed.get(`/api/admin/content/history?targetType=academy_course&targetId=${own.body.id}`)).status).toBe(200);
  });
});

describe('admin-04 : sessions des formations gérables par qui gère la formation', () => {
  it('rédaction : formation de Wisal → session, modification, publication', async () => {
    const ed = await staffAgent('redac@wisal.ma', 'editor');
    const c = await ed.post('/api/admin/content/courses', course());
    expect(c.status).toBe(201);
    const s = await ed.post(`/api/admin/content/courses/${c.body.id}/sessions`, session());
    expect(s.status).toBe(201);
    expect((await send(ed, 'patch', `/api/admin/content/sessions/${s.body.id}`, { capacity: 20 })).status).toBe(200);
    expect((await ed.post(`/api/admin/content/courses/${c.body.id}/status`, { action: 'publish' })).body.status).toBe('published');
  });

  it('modération : formation de Wisal ET formation d’un organisme → sessions et publication', async () => {
    await registeredAgent({ email: 'of@example.ma', accountType: 'training_org', organizationName: 'Institut Atlas' });
    const orgId = await orgOf(await userId('of@example.ma'));
    const mod = await staffAgent('mod@wisal.ma', 'moderator');
    for (const body of [course(), course({ organizationId: orgId, title: 'Endodontie : la mise en forme canalaire' })]) {
      const c = await mod.post('/api/admin/content/courses', body);
      expect(c.status).toBe(201);
      expect((await mod.post(`/api/admin/content/courses/${c.body.id}/sessions`, session())).status).toBe(201);
      expect((await mod.post(`/api/admin/content/courses/${c.body.id}/status`, { action: 'publish' })).body.status).toBe('published');
    }
  });

  it('un commercial ou un membre n’y a pas accès', async () => {
    const sales = await staffAgent('sales@wisal.ma', 'sales');
    expect((await sales.get('/api/admin/content/courses')).status).toBe(403);
    const anon = await agent();
    expect((await anon.get('/api/admin/content/courses')).status).toBe(401);
  });
});

// ---------------------------------------------------------------------------------------------- SEO et site

describe('tech-04 / parcours-05 : plan du site sans pages de blocs rubrique-*', () => {
  it('les pages rubrique-* publiées n’entrent pas dans sitemaps/pages.xml, les pages normales oui', async () => {
    await db.insert(cmsPages).values([
      { type: 'page', slug: 'rubrique-finance', title: 'Blocs Financement', blocks: [], status: 'published', seo: {} },
      { type: 'page', slug: 'qui-sommes-nous', title: 'Qui sommes-nous', blocks: [], status: 'published', seo: {} },
    ] as never);
    const paths = (await sitemapSection(db, 'pages')).map((e) => e.path);
    expect(paths.filter((p) => /^\/(ar\/)?rubrique-/.test(p))).toEqual([]);
    expect(paths).toContain('/qui-sommes-nous');
  });
});

describe('admin-12 : SEO des rubriques revalidé tout de suite', () => {
  it('PUT /api/admin/seo/rubrics demande la revalidation de « seo-rubrics »', async () => {
    const saved = { u: env.SITE_REVALIDATE_URL, t: env.REVALIDATE_TOKEN };
    (env as { SITE_REVALIDATE_URL?: string }).SITE_REVALIDATE_URL = 'http://site.test/api/revalidate';
    (env as { REVALIDATE_TOKEN?: string }).REVALIDATE_TOKEN = 'r'.repeat(40);
    revalidationRequests.length = 0;
    try {
      const ed = await staffAgent('redac@wisal.ma', 'editor');
      const r = await ed.a.put('/api/admin/seo/rubrics').set('X-CSRF-Token', ed.csrf).send({ value: { immo: { title: 'Locaux dentaires' } } });
      expect(r.status).toBe(200);
      expect(revalidationRequests.flat()).toContain('seo-rubrics');
    } finally {
      (env as { SITE_REVALIDATE_URL?: string }).SITE_REVALIDATE_URL = saved.u;
      (env as { REVALIDATE_TOKEN?: string }).REVALIDATE_TOKEN = saved.t;
    }
  });
});

describe('tech-05 : catégorie fusionnée → adresse de redirection', () => {
  it('/api/seo/categories renvoie la redirection de l’ancienne adresse vers la catégorie cible', async () => {
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    const [target] = await db.select().from(taxonomyTerms).where(sql`${taxonomyTerms.scheme} = 'equip.category' and ${taxonomyTerms.parentId} is null and ${taxonomyTerms.status} = 'active'`).limit(1);
    const [src] = await db.insert(taxonomyTerms).values({ scheme: 'equip.category', code: 'test_ancienne', slug: 'test-ancienne-categorie', labelFr: 'Ancienne catégorie', status: 'active' } as never).returning();
    const m = await admin.post(`/api/admin/taxonomy/terms/${src!.id}/merge`, { targetId: target!.id });
    expect(m.status).toBe(200);
    const r = await (await agent()).get('/api/seo/categories?rubric=equip');
    expect(r.body.redirects).toEqual(expect.arrayContaining([{ rubric: 'equip', from: 'test-ancienne-categorie', to: target!.slug, path: `/equip/categorie/${target!.slug}` }]));
    expect(r.body.items.some((c: { slug: string }) => c.slug === 'test-ancienne-categorie')).toBe(false);
    await db.delete(taxonomyTerms).where(eq(taxonomyTerms.id, src!.id));
  });
});

// ---------------------------------------------------------------------------------------------- CRM
describe('admin-06 : taux « rappel dans le délai »', () => {
  it('une demande en retard jamais contactée compte hors délai (plus de 100 % avec des retards)', async () => {
    const lead = await createLead(db, { name: 'Visiteur', email: 'v@example.ma', phone: '0611223344' }, { rubric: 'immo', type: 'contact_annonce', message: 'Bonjour, toujours disponible ?', source: {}, partnerConsent: false } as never);
    await db.execute(sql`update leads set created_at = now() - interval '3 days', sla_due_at = now() - interval '2 days' where id = ${lead.id}`);
    const ok = await createLead(db, { name: 'Autre', email: 'w@example.ma', phone: '0611223355' }, { rubric: 'immo', type: 'contact_annonce', message: 'Bonjour, est-ce libre ?', source: {}, partnerConsent: false } as never);
    const sales = await staffAgent('com@wisal.ma', 'sales');
    // Contact enregistré : depuis le 27/12/2026, une date sans appel, e-mail ou WhatsApp ne compte plus
    await sales.post(`/api/admin/crm/leads/${ok.id}/activities`, { type: 'call', body: 'Rappelé.' }).expect(201);
    const s = (await sales.get('/api/admin/crm/stats')).body;
    expect(s.overdue).toBe(1);
    expect(s.slaRate).toBe(50);
  });
});

describe('admin-03 / admin-15 : équipe commerciale et règles d’attribution', () => {
  it('un commercial lit la liste des commerciaux (pas le super admin seulement) ; règles : non-commercial et doublon refusés', async () => {
    const sales = await staffAgent('com@wisal.ma', 'sales');
    const ed = await staffAgent('redac@wisal.ma', 'editor');
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    const list = await sales.get('/api/admin/crm/assignees');
    expect(list.status).toBe(200);
    const ids = list.body.items.map((i: { id: string }) => i.id);
    expect(ids).toEqual(expect.arrayContaining([sales.id, boss.id]));
    expect(ids).not.toContain(ed.id);
    expect(list.body.items.find((i: { id: string }) => i.id === sales.id)).toMatchObject({ email: 'com@wisal.ma', relations: ['sales'] });
    expect((await ed.get('/api/admin/crm/assignees')).status).toBe(403);
    // Attribution par le commercial (sélecteur actif côté admin)
    const lead = await createLead(db, { name: 'Visiteur', email: 'v@example.ma', phone: '0611223344' }, { rubric: 'immo', type: 'contact_annonce', message: 'Bonjour, toujours disponible ?', source: {}, partnerConsent: false } as never);
    expect((await sales.post(`/api/admin/crm/leads/${lead.id}/assign`, { assigneeId: sales.id })).status).toBe(200);
    // Règles
    const bad = await sales.post('/api/admin/crm/config/routing-rules', { rubric: 'immo', city: 'Fès', assigneeIds: [ed.id] });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('INVALID_ASSIGNEE');
    expect((await sales.post('/api/admin/crm/config/routing-rules', { rubric: 'immo', city: 'Fès', assigneeIds: [sales.id] })).status).toBe(201);
    const dup = await sales.post('/api/admin/crm/config/routing-rules', { rubric: 'immo', city: 'fès', assigneeIds: [sales.id] });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('DUPLICATE_RULE');
    expect((await sales.post('/api/admin/crm/config/routing-rules', { rubric: 'immo', city: 'Rabat', assigneeIds: [sales.id] })).status).toBe(201);
  });
});

// ---------------------------------------------------------------------------------------------- Contenus et réglages
describe('admin-10 : menu d’origine restaurable', () => {
  it('DELETE /api/admin/cms/menus/:clé → le site retrouve son menu par défaut ; la version publiée reste restaurable', async () => {
    const ed = await staffAgent('redac@wisal.ma', 'editor');
    await ed.a.put('/api/admin/cms/menus/footer').set('X-CSRF-Token', ed.csrf).send({ items: [{ label: 'Lien ajouté', href: '/ajout' }] }).expect(200);
    expect((await (await agent()).get('/api/cms/menus/footer')).body.exists).toBe(true);
    const r = await send(ed, 'delete', '/api/admin/cms/menus/footer');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ exists: false, items: [] });
    expect((await (await agent()).get('/api/cms/menus/footer')).body).toMatchObject({ exists: false, items: [] });
    const versions = (await ed.get('/api/admin/cms/menus/footer/versions')).body.items;
    expect(versions.length).toBeGreaterThan(0);
    await ed.post(`/api/admin/cms/menus/footer/versions/${versions[0].version}/restore`).expect(200);
    expect((await (await agent()).get('/api/cms/menus/footer')).body.exists).toBe(true);
    expect((await (await registeredAgent()).a.delete('/api/admin/cms/menus/footer')).status).toBe(403);
  });
});

describe('admin-09 : réglages exposés avec leurs bornes', () => {
  it('les 4 réglages sans écran sont lus, décrits (min/max) et modifiables', async () => {
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    const all = (await boss.get('/api/admin/settings')).body;
    for (const k of ['career.applicationReminderDays', 'promotions.maxFeatured', 'payments.expiryMinutes', 'geo.providers', 'emails.retentionMonths']) expect(all, k).toHaveProperty([k]);
    const schema = (await boss.get('/api/admin/settings/schema')).body.items as { key: string; default: unknown; schema: { minimum?: number; maximum?: number } }[];
    expect(schema.find((i) => i.key === 'payments.expiryMinutes')).toMatchObject({ default: 60, schema: { minimum: 10, maximum: 1440 } });
    expect(schema.find((i) => i.key === 'emails.retentionMonths')).toMatchObject({ default: 12 });
    await boss.a.put('/api/admin/settings/promotions.maxFeatured').set('X-CSRF-Token', boss.csrf).send({ value: 2 }).expect(200);
    expect((await boss.get('/api/admin/settings')).body['promotions.maxFeatured']).toBe(2);
    expect((await (await staffAgent('com@wisal.ma', 'sales')).get('/api/admin/settings/schema')).status).toBe(403);
  });
});

describe('#64 : type de compte « Annonceur » masqué par défaut', () => {
  it('le dictionnaire public ne le propose plus à l’inscription ; les autres types restent', async () => {
    const d = (await (await agent()).get('/api/content/dictionary')).body;
    const values = d.lists['option.type_compte'].map((i: { value: string }) => i.value);
    expect(values).not.toContain('advertiser');
    expect(values).toEqual(expect.arrayContaining(['practitioner', 'candidate', 'supplier']));
  });
});

// ---------------------------------------------------------------------------------------------- Validation en français
describe('parcours-09 / admin-07 : erreurs de validation en français, champ indiqué', () => {
  it('400 : message français, `details` avec le chemin du champ et `fields`', async () => {
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    const r = await boss.a.put('/api/admin/settings/payments.expiryMinutes').set('X-CSRF-Token', boss.csrf).send({ value: 5 });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('VALIDATION_ERROR');
    expect(JSON.stringify(r.body)).not.toMatch(/Too small|Too big|Invalid input|expected/);
    expect(r.body.message).toBe('Données invalides : La valeur doit être supérieure ou égale à 10.');
    const purge = await boss.post('/api/admin/demo-data/purge', { confirm: 'mauvaise phrase' });
    expect(purge.status).toBe(400);
    expect(Object.values(purge.body.fields).join(' ')).toMatch(/Recopiez exactement|Champ/);
    const reg = await (await agent()).post('/api/auth/register', { email: 'pas-une-adresse', password: 'x' });
    expect(reg.status).toBe(400);
    expect(reg.body.fields.email).toMatch(/^Adresse e-?mail invalide\.$/);
    expect(reg.body.details.find((d: { path: string[] }) => d.path[0] === 'email')?.message).toMatch(/Adresse e-?mail invalide/);
    expect(reg.body.message).toMatch(/^Données invalides : \d+ champs à corriger\.$/);
    expect(JSON.stringify(reg.body)).not.toMatch(/Too small|Invalid|expected/);
  });

  it('messages métier explicites conservés : année d’achat d’une revente', () => {
    const out = resaleSchema.safeParse({ yearOfPurchase: 1980 });
    const issue = out.error!.issues.find((i) => i.path[0] === 'yearOfPurchase');
    expect(issue?.message).toBe('Année d’achat : 1990 au plus tôt.');
    // Les autres champs manquants : message générique français (plus de « Invalid input »)
    expect(out.error!.issues.find((i) => i.path[0] === 'name')?.message).toBe('Champ obligatoire.');
  });
});

// ---------------------------------------------------------------------------------------------- #62
describe('#62 : CGU non acceptées → l’API refuse les écritures', () => {
  it('écriture refusée (403 TERMS_REQUIRED) ; lecture, acceptation, déconnexion et suppression du compte permises', async () => {
    const ag = await registeredAgent();
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    await boss.a.put('/api/admin/settings/legal.termsVersion').set('X-CSRF-Token', boss.csrf).send({ value: '2027-01' }).expect(200);
    expect((await ag.get('/api/auth/me')).body.termsRequired).toBe(true);
    const fav = await ag.post('/api/alerts', { rubric: 'immo', filters: { city: 'Rabat' } });
    expect(fav.status).toBe(403);
    expect(fav.body.code).toBe('TERMS_REQUIRED');
    expect((await ag.get('/api/account/organizations')).status).not.toBe(403);
    expect((await ag.post('/api/auth/accept-terms')).status).toBe(200);
    expect((await ag.post('/api/alerts', { rubric: 'immo', filters: { city: 'Rabat' } })).status).not.toBe(403);
    // Le super admin (équipe) n'est jamais bloqué
    expect((await boss.a.put('/api/admin/settings/legal.termsVersion').set('X-CSRF-Token', boss.csrf).send({ value: '2027-02' })).status).toBe(200);
    // Suppression du compte : toujours possible (loi 09-08)
    const del = await ag.a.delete('/api/account').set('X-CSRF-Token', ag.csrf).send({ password: 'MotDePasse2026', confirm: 'SUPPRIMER' });
    expect(del.status).not.toBe(403);
  });
});

// ---------------------------------------------------------------------------------------------- E-mails
describe('admin-14 : pied de page des e-mails modifiable (dictionnaire)', () => {
  it('le texte rédigé dans l’admin remplace le pied par défaut (HTML et texte)', async () => {
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    const put = await boss.a.put('/api/admin/dictionary/entries/email.pied.editeur').set('X-CSRF-Token', boss.csrf).send({ value: { fr: 'Publication : {societe} (test)' } });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    devOutbox.length = 0;
    await registeredAgent({ email: 'pied@example.ma' });
    const m = devOutbox.find((x) => x.to === 'pied@example.ma')!;
    // La variable {societe} (ligne légale des réglages) est obligatoire : le texte autour est libre
    expect(m.html).toContain('Publication : ALL MEDICAL, société');
    expect(m.text).toContain('Publication : ALL MEDICAL, société');
    await boss.a.delete('/api/admin/dictionary/entries/email.pied.editeur').set('X-CSRF-Token', boss.csrf);
  });
});

describe('admin-18 : plafond d’e-mails abaissé sous la consommation → alerte', () => {
  it('modifier le plafond du jour en dessous des envois déjà faits prévient l’équipe tout de suite', async () => {
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    const day = new Date().toISOString().slice(0, 10);
    await db.insert(emailUsage).values({ kind: 'day', period: day, count: 10 } as never).onConflictDoUpdate({ target: [emailUsage.kind, emailUsage.period], set: { count: 10 } });
    const r = await boss.a.put('/api/admin/emails/quota').set('X-CSRF-Token', boss.csrf).send({ proMode: false, dailyCap: 8, monthlyCap: 3000, engagementDeferPct: 80, marketingDeferPct: 50, alertPct: 80 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const alerts = await db.select().from(staffNotifications).where(eq(staffNotifications.category, 'email_quota'));
    expect(alerts.length).toBe(1);
  });
});

describe('tech-07 / admin-19 : journal des e-mails et effacement 09-08', () => {
  it('suppression du compte : adresse remplacée et contenu effacé dans le journal ; structure seule retirée de la file', async () => {
    const ag = await registeredAgent({ email: 'efface@example.ma' });
    const uid = await userId('efface@example.ma');
    const org = await orgOf(uid);
    expect((await db.select().from(organizations).where(eq(organizations.id, org)))[0]!.verificationStatus).toBe('pending');
    const before = await db.execute(sql`select count(*)::int n from email_deliveries where 'efface@example.ma' = any(recipients)`);
    expect((before.rows[0] as { n: number }).n).toBeGreaterThan(0);
    const del = await ag.a.delete('/api/account').set('X-CSRF-Token', ag.csrf).send({ password: 'MotDePasse2026', confirm: 'SUPPRIMER' });
    expect(del.status).toBeLessThan(300);
    const rows = await db.select().from(emailDeliveries).where(sql`${`supprime-${uid}@wisal.invalid`} = any(${emailDeliveries.recipients})`);
    expect(rows.length).toBe((before.rows[0] as { n: number }).n);
    expect(rows.every((r) => r.payload === null)).toBe(true);
    expect((await db.execute(sql`select count(*)::int n from email_deliveries where lower(array_to_string(recipients, ',')) like '%efface@example.ma%'`)).rows[0]).toMatchObject({ n: 0 });
    const [o] = await db.select().from(organizations).where(eq(organizations.id, org));
    expect(o!.verificationStatus).toBe('rejected');
  });

  it('durée de conservation réglable (12 mois par défaut) : lignes plus anciennes supprimées par la maintenance', async () => {
    const old = new Date(Date.now() - 400 * 86400_000);
    const recent = new Date(Date.now() - 100 * 86400_000);
    await db.insert(emailDeliveries).values([
      { template: 'test', recipients: ['a@example.ma'], subject: 'ancien', createdAt: old },
      { template: 'test', recipients: ['b@example.ma'], subject: 'récent', createdAt: recent },
    ] as never);
    expect(await emailsMaintenance(db)).toMatchObject({ deliveriesDeleted: 1 });
    expect((await db.select().from(emailDeliveries)).map((r) => r.subject)).toEqual(['récent']);
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    await boss.a.put('/api/admin/settings/emails.retentionMonths').set('X-CSRF-Token', boss.csrf).send({ value: 3 }).expect(200);
    expect(await emailsMaintenance(db)).toMatchObject({ deliveriesDeleted: 1 });
    expect((await boss.a.put('/api/admin/settings/emails.retentionMonths').set('X-CSRF-Token', boss.csrf).send({ value: 0 })).status).toBe(400);
    await db.delete(settings).where(eq(settings.key, 'emails.retentionMonths'));
  });
});

describe('admin-13 : un seul e-mail au demandeur quand le parcours confirme déjà', () => {
  it('createLead(silentAck) n’envoie pas d’accusé « demande reçue » ; sans l’option, un accusé part', async () => {
    devOutbox.length = 0;
    await createLead(db, { name: 'Acheteur', email: 'acheteur@example.ma', phone: '0611223344' }, { rubric: 'supply', type: 'commande_supply', source: {}, partnerConsent: false, data: {} } as never, { silentAck: true });
    expect(devOutbox.filter((m) => m.to === 'acheteur@example.ma')).toHaveLength(0);
    await createLead(db, { name: 'Visiteur', email: 'visiteur@example.ma', phone: '0611223355' }, { rubric: 'immo', type: 'contact_annonce', message: 'Bonjour, toujours disponible ?', source: {}, partnerConsent: false } as never);
    expect(devOutbox.filter((m) => m.to === 'visiteur@example.ma')).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------- Équipe : droits effectifs
describe('admin-02 (contrat pour CORRECTIFS-B) : droits effectifs de l’équipe dans /api/auth/me', () => {
  it('rédaction, modération, client', async () => {
    const ed = await staffAgent('redac@wisal.ma', 'editor');
    const p = (await ed.get('/api/auth/me')).body.staffPermissions as string[];
    expect(p).toEqual(expect.arrayContaining(['can_access_admin', 'can_edit_content', 'can_manage_wisal_content']));
    expect(p).not.toContain('can_manage_content');
    const mod = await staffAgent('mod@wisal.ma', 'moderator');
    expect((await mod.get('/api/auth/me')).body.staffPermissions).toEqual(expect.arrayContaining(['can_manage_content', 'can_manage_wisal_content', 'can_moderate']));
    expect((await (await registeredAgent()).get('/api/auth/me')).body.staffPermissions).toBeUndefined();
  });
});

describe('tech-09 : ffmpeg limité aux fichiers locaux, démuxeur imposé', () => {
  it('arguments d’entrée', () => {
    expect(inputArgs('video/mp4', '/tmp/x.mp4')).toEqual(['-protocol_whitelist', 'file', '-f', 'mov', '-i', '/tmp/x.mp4']);
    expect(inputArgs('video/webm', '/tmp/x.webm')).toEqual(['-protocol_whitelist', 'file', '-f', 'matroska', '-i', '/tmp/x.webm']);
  });
});

describe('outbox OpenFGA : réattribution à la même personne (bloquait l’outbox, constaté le 19/12)', () => {
  it('le message est appliqué (plus de « duplicate tuple ») et le droit reste en place', async () => {
    const sales = await staffAgent('com@wisal.ma', 'sales');
    const other = await staffAgent('com2@wisal.ma', 'sales');
    const lead = await createLead(db, { name: 'Visiteur', email: 'v@example.ma', phone: '0611223344' }, { rubric: 'immo', type: 'contact_annonce', message: 'Bonjour, toujours disponible ?', source: {}, partnerConsent: false } as never);
    await sales.post(`/api/admin/crm/leads/${lead.id}/assign`, { assigneeId: other.id }).expect(200);
    await sales.post(`/api/admin/crm/leads/${lead.id}/assign`, { assigneeId: other.id }).expect(200);
    await flushOutbox();
    expect((await db.select().from(outbox)).filter((o) => o.status !== 'done')).toEqual([]);
    expect((await other.get(`/api/admin/crm/leads/${lead.id}`)).status).toBe(200);
    // Normalisation : un même tuple retiré et ajouté n'est qu'ajouté ; doublons retirés
    const t = { user: 'user:a', relation: 'assignee', object: 'lead:b' };
    expect(normalizeTuples([t, { ...t }], [t])).toEqual({ writes: [t], deletes: [] });
  });
});
