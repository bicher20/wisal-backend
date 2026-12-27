import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, pool } from '../src/db/client.js';
import { cabinetProjectEvents, cabinetProjectItems, cabinetProjects, equipCategories, leadEvents, leads, listings, memberships, notifications, partners, products, proProfiles, projectForwards, projectQuotes, supplyProducts, supplyVariants, users } from '../src/db/schema.js';
import { CONTENT_INDEX } from '../src/modules/content/content.registry.js';
import { requestConsent } from '../src/modules/consents/consents.service.js';
import { setProjectStatus, submitQuote } from '../src/modules/designbuild/designbuild.service.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { projectForStaff } from '../src/modules/projets/projets.service.js';
import { projectStats } from '../src/modules/projets/projets.stats.js';
import * as collect from '../src/modules/stats/stats.collect.js';
import { NDA_VERSION } from '../src/modules/transfer/transfer.nda.js';
import { account, DAY, makeListing } from './annonces.helpers.js';
import { agent, joinOrg, partnerShare, resetDb, staffAgent, verrouTenu } from './helpers.js';

/** Projet de cabinet : le dossier du praticien, ce qu'il relie, et ce que les autres n'en voient jamais. */
beforeEach(resetDb);
afterAll(() => rm('./storage-test', { recursive: true, force: true }));

type Compte = Awaited<ReturnType<typeof account>>;
type Etape = { key: string; state: string; hidden?: boolean; mark: string | null; dueDate: string | null; note: string | null; leads: Record<string, never>[]; items: Record<string, never>[] };
const URL = '/api/cabinet-projects';
const put = (c: Compte, url: string, body: object = {}) => c.a.put(url).set('X-CSRF-Token', c.csrf).send(body);
const etape = (body: { steps: Etape[] }, key: string) => body.steps.find((s) => s.key === key)! as unknown as Etape & { leads: { id: string; reference: string }[]; items: { id: string; available: boolean; title: string | null }[] };
const creer = async (c: Compte, over: object = {}) => {
  const r = await c.post(URL, { kind: 'creation', city: 'Marrakech', chairs: 2, ...over });
  expect(r.status, r.text).toBe(201);
  return r.body as { id: string; name: string; steps: Etape[] } & Record<string, never>;
};
const lire = async (c: Compte, id: string) => (await c.get(`${URL}/${id}`)).body;
const finance = (over: object = {}) => ({ object: 'equipment', amount: 200_000, situation: 'installed', ...over });
const amenagement = (over: object = {}) => ({ rubric: 'design', city: 'Marrakech', details: { surfaceM2: 90, chairs: 2, timeline: 'within_3_months', premises: 'found_elsewhere', services: [] }, ...over });
const orgDe = async (id: string) => (await db.select({ id: memberships.organizationId }).from(memberships).where(eq(memberships.userId, id)))[0]!.id;
const demandes = () => db.select().from(leads);

async function produit(over: Partial<typeof products.$inferInsert> = {}) {
  const [c] = await db.select({ id: equipCategories.id }).from(equipCategories).limit(1);
  const [p] = await db.insert(products).values({ slug: `fauteuil-${randomUUID()}`, name: 'Fauteuil Alpha', categoryId: c!.id, status: 'published', priceMode: 'quote', ...over } as typeof products.$inferInsert).returning();
  return p!;
}
async function devis(requestId: string, pro: Compte, validUntil?: Date) {
  const [profil] = await db.insert(proProfiles).values({ organizationId: await orgDe(pro.id), slug: `atelier-${randomUUID()}`, rubrics: ['design'], headline: 'Cabinets dentaires clés en main', status: 'published', cities: ['Marrakech'] } as typeof proProfiles.$inferInsert).returning();
  const [f] = await db.insert(projectForwards).values({ requestId, profileId: profil!.id, forwardedById: pro.id, status: 'quoted' }).returning();
  await db.insert(projectQuotes).values({ forwardId: f!.id, amountMad: 456_789, message: 'Devis complet.', createdById: pro.id, validUntil });
  return { profil: profil!, forwardId: f!.id };
}

describe('cycle complet', () => {
  it('création, demandes, éléments, étapes, archivage, suppression : les demandes restent', async () => {
    const dr = await account('dr@example.ma');
    const vendeur = await account('vendeur@example.ma');
    const local = await makeListing(vendeur.id, { city: 'Marrakech', title: 'Plateau Guéliz' });
    const p = await creer(dr, { items: [{ kind: 'listing', refId: local.id }, { kind: 'simulation', data: { amountMad: 500_000, months: 84, purpose: 'equipment', mode: 'credit', monthlyMad: 7_200 } }] });
    expect(p).toMatchObject({ name: 'Mon cabinet à Marrakech', status: 'active', role: 'owner', progress: { done: 1, total: 9 }, sharedWith: null });
    expect(p.steps.map((s) => [s.key, s.state])).toEqual([['preparation', 'done'], ['local', 'active'], ['finance', 'active'], ['design', 'todo'], ['formalities', 'todo'], ['build', 'todo'], ['equip', 'todo'], ['team', 'todo'], ['opening', 'todo']]);
    expect(etape(p, 'local').items[0]).toMatchObject({ kind: 'listing', refId: local.id, title: 'Plateau Guéliz', subtitle: 'Marrakech', href: `/immo/annonce/${local.slug}`, available: true });

    // Demandes envoyées depuis le projet
    expect((await dr.post(`/api/immo/listings/${local.id}/contact`, { message: 'Bonjour, ce local est-il libre ?', cabinetProjectId: p.id })).status).toBe(201);
    expect((await dr.post('/api/finance/requests', finance({ cabinetProjectId: p.id }))).status).toBe(201);
    const brief = await dr.post('/api/projects', amenagement({ cabinetProjectId: p.id }));
    expect(brief.status, brief.text).toBe(201);
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
    expect((await dr.a.post(`/api/projects/mine/${brief.body.id}/documents`).set('X-CSRF-Token', dr.csrf).attach('file', pdf, 'plan.pdf')).status).toBe(201);
    await devis(brief.body.id, await account('archi@example.ma'), new Date('2027-03-01'));

    expect((await put(dr, `${URL}/${p.id}/steps/equip`, { mark: 'done', dueDate: '2027-02-01', note: 'Déjà commandé' })).status).toBe(200);
    const patch = await dr.send('patch', `${URL}/${p.id}`, { city: 'Rabat', openingDate: '2027-09-01' });
    expect(patch.body).toMatchObject({ name: 'Mon cabinet à Rabat', openingDate: '2027-09-01' });
    const d = await lire(dr, p.id);
    expect(d.steps.map((s: Etape) => s.state)).toEqual(['done', 'waiting', 'waiting', 'answered', 'todo', 'todo', 'done', 'todo', 'todo']);
    expect(etape(d, 'design').leads[0]).toMatchObject({ rubric: 'design', status: 'answered', journeyStep: 'answered', statusLabel: 'Réponse reçue', closed: false, href: `/espace/projets/demandes/${brief.body.id}`, quotes: { total: 1, chosen: false } });
    expect(etape(d, 'equip')).toMatchObject({ mark: 'done', dueDate: '2027-02-01', note: 'Déjà commandé' });
    expect(d.nextActions.map((a: { key: string }) => a.key)).toEqual(['comparer_devis', 'deposer_pieces', 'suivre_demarches']);
    expect(d.nextAction).toEqual(d.nextActions[0]);
    expect(d.documents).toMatchObject([{ filename: 'plan.pdf', step: 'design', href: `/espace/projets/demandes/${brief.body.id}` }]);
    expect(d.dates.map((x: { date: string; key: string }) => [x.date, x.key])).toEqual([['2027-02-01', 'echeance'], ['2027-03-01', 'devis_valable'], ['2027-09-01', 'ouverture']]);
    const historique = d.timeline.map((t: { key: string }) => t.key) as string[];
    expect(historique).toEqual(expect.arrayContaining(['projet_cree', 'element_garde', 'demande_envoyee', 'etape_reglee']));
    expect(historique).not.toContain('demande_rattachee');
    expect([...historique.map((k) => `projet.historique.${k}`), ...d.dates.map((x: { key: string }) => `projet.date.${x.key}`)].filter((k) => !CONTENT_INDEX.has(k))).toEqual([]);

    await dr.post('/api/projects', amenagement({ message: 'Autre local.' }));
    expect((await dr.get('/api/projects/mine')).body.items.map((x: { cabinetProjectId: string | null }) => x.cabinetProjectId)).toEqual([null, p.id]);

    // Liste : même état, sans le détail
    const [resume] = (await dr.get(URL)).body.items;
    expect(resume).toMatchObject({ id: p.id, progress: d.progress, nextAction: d.nextAction, steps: d.steps.map((s: Etape) => ({ key: s.key, state: s.state })) });
    expect(resume).not.toHaveProperty('budgetMad');

    // Vue du CRM : étapes sans montant, note ni pièce
    expect(await projectForStaff(db, p.id)).toEqual({ id: p.id, name: 'Mon cabinet à Rabat', kind: 'creation', city: 'Rabat', steps: d.steps.map((s: Etape) => ({ key: s.key, state: s.state })) });
    expect(await projectForStaff(db, randomUUID())).toBeNull();

    // Archivé : plus rien ne s'y ajoute, ni par un formulaire ; repris, tout revient
    expect((await dr.send('patch', `${URL}/${p.id}`, { status: 'archived' })).body.nextActions).toEqual([]);
    expect((await put(dr, `${URL}/${p.id}/steps/team`, { mark: 'done' })).body.code).toBe('PROJECT_ARCHIVED');
    const avant = (await demandes()).length;
    expect((await dr.post('/api/finance/requests', finance({ amount: 300_000, cabinetProjectId: p.id }))).status).toBe(404);
    expect(await demandes()).toHaveLength(avant);
    expect((await dr.send('patch', `${URL}/${p.id}`, { status: 'active', name: 'Guéliz' })).body).toMatchObject({ status: 'active', name: 'Guéliz' });

    expect((await dr.send('delete', `${URL}/${p.id}`)).status).toBe(204);
    expect((await dr.get(`${URL}/${p.id}`)).status).toBe(404);
    const restent = await demandes();
    expect(restent).toHaveLength(avant);
    expect(restent.every((l) => l.cabinetProjectId === null)).toBe(true);
  });

  it('type de projet : étapes inutiles écartées, choix du praticien respecté, changement de type', async () => {
    const dr = await account('dr@example.ma');
    const p = await creer(dr, { kind: 'equipment', city: undefined, steps: [{ step: 'team', mark: null }, { step: 'finance', mark: 'done' }] });
    expect(p.name).toBe('Renouveler mon matériel');
    expect(p.steps.filter((s) => s.mark === 'skipped').map((s) => s.key)).toEqual(['local', 'design', 'build', 'opening']);
    expect(etape(p, 'finance').state).toBe('done');
    await dr.post('/api/projects', amenagement()).then((r) => expect(r.status).toBe(201));
    const [brief] = await demandes();
    // Une demande rattachée à une étape écartée reste visible
    expect(etape((await put(dr, `${URL}/${p.id}/leads/${brief!.id}`)).body, 'design').leads).toHaveLength(1);
    const agrandir = (await dr.send('patch', `${URL}/${p.id}`, { kind: 'extension' })).body;
    expect(agrandir.steps.filter((s: Etape) => s.mark === 'skipped').map((s: Etape) => s.key)).toEqual(['local']);
    const retour = (await dr.send('patch', `${URL}/${p.id}`, { kind: 'equipment' })).body;
    expect(retour.steps.filter((s: Etape) => s.mark === 'skipped').map((s: Etape) => s.key)).toEqual(['local', 'build', 'opening']);
  });
});

describe('rattacher', () => {
  it('chaque formulaire : le sien 201 et rattaché ; celui d’un autre, ou sans compte : 404, rien n’est créé', async () => {
    const dr = await account('dr@example.ma');
    const autre = await account('autre@example.ma');
    const vendeur = await account('vendeur@example.ma');
    const [local, cession, article] = [await makeListing(vendeur.id), await makeListing(vendeur.id, { rubric: 'transfer', title: 'Cabinet à céder' }), await produit()];
    const [sien, tiers] = [await creer(dr), await creer(autre)];
    const nda = { message: 'Je souhaite reprendre un cabinet dans cette ville.', acceptNda: true, ndaVersion: NDA_VERSION };
    const formulaires: [string, object, string][] = [
      [`/api/immo/listings/${local.id}/contact`, { message: 'Bonjour, ce local est-il libre ?' }, 'local'],
      [`/api/transfer/listings/${cession.id}/access`, nda, 'local'],
      [`/api/transfer/listings/${cession.id}/finance`, {}, 'finance'],
      ['/api/finance/requests', finance(), 'finance'],
      ['/api/projects', amenagement(), 'design'],
      ['/api/projects', amenagement({ rubric: 'build', details: { surfaceM2: 90, timeline: 'within_3_months', premises: 'found_elsewhere', trades: ['electricity'] } }), 'build'],
      ['/api/equip/requests', { productIds: [article.id], action: 'quote' }, 'equip'],
      ['/api/career/assist', { message: 'Je cherche une assistante dentaire.' }, 'team'],
      ['/api/leads', { rubric: 'equip', type: 'demande_rappel', message: 'Rappelez-moi.' }, 'equip'],
    ];
    for (const [url, corps] of formulaires) expect([url, (await dr.post(url, { ...corps, cabinetProjectId: tiers.id })).status]).toEqual([url, 404]);
    const visiteur = await agent();
    expect((await visiteur.post(`/api/immo/listings/${local.id}/contact`, { message: 'Bonjour, ce local est-il libre ?', name: 'Amal', email: 'dr@example.ma', phone: '0612345678', cabinetProjectId: sien.id })).status).toBe(404);
    expect(await demandes()).toEqual([]);

    const envoyes = vi.spyOn(collect, 'trackServerEventInScope');
    for (const [url, corps, step] of formulaires) {
      const r = await dr.post(url, { ...corps, cabinetProjectId: sien.id });
      expect(r.status, `${url} ${r.text}`).toBe(201);
      expect(envoyes.mock.calls.filter(([n]) => n === 'projet_demande_rattachee').at(-1)?.[1]).toEqual({ etape: step });
    }
    envoyes.mockRestore();
    expect((await demandes()).every((l) => l.cabinetProjectId === sien.id)).toBe(true);
    // Hors projet de cabinet : refusée, et rien n'est créé
    expect((await dr.post('/api/leads', { rubric: 'lab', type: 'demande_rappel', cabinetProjectId: sien.id })).body.code).toBe('NOT_ATTACHABLE');
    expect(await demandes()).toHaveLength(formulaires.length);
  });

  it('commande : gardée dans l’étape équipement, avec la commande ou pas du tout', async () => {
    const dr = await account('dr@example.ma');
    const [sien, tiers] = [await creer(dr), await creer(await account('autre@example.ma'))];
    const [sp] = await db.insert(supplyProducts).values({ slug: `gants-${randomUUID()}`, name: 'Gants nitrile', status: 'active' } as typeof supplyProducts.$inferInsert).returning();
    const [v] = await db.insert(supplyVariants).values({ productId: sp!.id, sku: `G-${randomUUID().slice(0, 8)}`, label: 'M', priceCents: 8000, stock: 10 } as typeof supplyVariants.$inferInsert).returning();
    expect((await dr.post('/api/supply/cart/items', { variantId: v!.id, qty: 2 })).status).toBeLessThan(300);
    const caisse = { firstName: 'Amal', lastName: 'Bennani', email: 'dr@example.ma', phone: '06 61 23 45 67', address: '12 rue des Orangers', city: 'Marrakech', paymentMethod: 'cod', acceptTerms: true };
    expect((await dr.post('/api/supply/checkout', { ...caisse, cabinetProjectId: tiers.id })).status).toBe(404);
    expect((await db.select().from(supplyVariants).where(eq(supplyVariants.id, v!.id)))[0]!.stock).toBe(10);
    const r = await dr.post('/api/supply/checkout', { ...caisse, cabinetProjectId: sien.id });
    expect(r.status, r.text).toBe(201);
    expect(etape(await lire(dr, sien.id), 'equip')).toMatchObject({ state: 'waiting', items: [{ kind: 'order', title: r.body.order.code, data: { status: 'pending' } }] });

    // Projet plein : l'achat et la demande passent quand même ; seul un ajout à la main est refusé
    await db.insert(cabinetProjectItems).values(Array.from({ length: 199 }, () => ({ projectId: sien.id, kind: 'listing', step: 'local', refId: randomUUID() })));
    await dr.post('/api/supply/cart/items', { variantId: v!.id, qty: 1 });
    const vues = vi.spyOn(collect, 'trackServerEventInScope');
    const plein = await dr.post('/api/supply/checkout', { ...caisse, cabinetProjectId: sien.id });
    expect(plein.status, plein.text).toBe(201);
    expect(vues.mock.calls.filter(([n]) => n === 'projet_demande_rattachee')).toEqual([]);
    vues.mockRestore();
    expect((await dr.post('/api/finance/requests', finance({ cabinetProjectId: sien.id }))).status).toBe(201);
    expect(await db.select().from(cabinetProjectItems)).toHaveLength(200);
    expect((await dr.post(`${URL}/${sien.id}/items`, { kind: 'product', refId: (await produit()).id })).body.code).toBe('PROJECT_FULL');
  });

  it('demande répétée : rejointe, puis rattachée ; un projet étranger la laisse intacte', async () => {
    const dr = await account('dr@example.ma');
    const [un, deux, tiers] = [await creer(dr), await creer(dr), await creer(await account('autre@example.ma'))];
    const ref = (await dr.post('/api/finance/requests', finance())).body.reference;
    expect((await dr.post('/api/finance/requests', finance({ cabinetProjectId: tiers.id }))).status).toBe(404);
    expect((await demandes())[0]!.cabinetProjectId).toBeNull();
    for (const p of [un, un, deux]) {
      expect((await dr.post('/api/finance/requests', finance({ cabinetProjectId: p.id }))).body.reference).toBe(ref);
      expect((await demandes()).map((l) => l.cabinetProjectId)).toEqual([p.id]);
    }
    // Sans projet au nouvel envoi : le rattachement ne change pas
    await dr.post('/api/finance/requests', finance());
    expect((await demandes()).map((l) => l.cabinetProjectId)).toEqual([deux.id]);
    expect(await db.select().from(cabinetProjectEvents).where(eq(cabinetProjectEvents.type, 'demande_rattachee'))).toHaveLength(2);
  });

  it('candidats, rattachement et détachement d’une demande existante', async () => {
    const dr = await account('dr@example.ma');
    const autre = await account('autre@example.ma');
    const vendeur = await account('vendeur@example.ma');
    const local = await makeListing(vendeur.id);
    const offre = await makeListing(dr.id, { rubric: 'career', status: 'draft', title: 'Assistante dentaire' });
    await dr.post(`/api/immo/listings/${local.id}/favorite`);
    await dr.post('/api/finance/requests', finance());
    await dr.post('/api/leads', { rubric: 'lab', type: 'demande_rappel' });
    await autre.post('/api/finance/requests', finance());
    const p = await creer(dr);
    const c = (await dr.get(`${URL}/${p.id}/candidates`)).body;
    expect(c.leads).toMatchObject([{ rubric: 'finance', step: 'finance', sentAsGuest: false }]);
    expect([c.listings.map((x: { refId: string }) => x.refId), c.offers.map((x: { refId: string }) => x.refId), c.orders]).toEqual([[local.id], [offre.id], []]);
    const [demande] = c.leads;
    expect(etape((await put(dr, `${URL}/${p.id}/leads/${demande.id}`)).body, 'finance').leads).toHaveLength(1);
    await dr.post(`${URL}/${p.id}/items`, { kind: 'listing', refId: local.id });
    await dr.post(`${URL}/${p.id}/items`, { kind: 'job_offer', refId: offre.id });
    expect((await dr.get(`${URL}/${p.id}/candidates`)).body).toEqual({ leads: [], listings: [], orders: [], offers: [] });
    // Une demande d'autrui, une rubrique hors projet
    const [tierce] = await db.select().from(leads).where(eq(leads.requesterId, autre.id));
    const [labo] = await db.select().from(leads).where(eq(leads.rubric, 'lab'));
    expect((await put(dr, `${URL}/${p.id}/leads/${tierce!.id}`)).status).toBe(404);
    expect((await put(dr, `${URL}/${p.id}/leads/${labo!.id}`)).status).toBe(400);
    expect((await dr.send('delete', `${URL}/${p.id}/leads/${demande.id}`)).status).toBe(204);
    expect((await dr.send('delete', `${URL}/${p.id}/leads/${demande.id}`)).status).toBe(404);
    expect(etape(await lire(dr, p.id), 'finance')).toMatchObject({ state: 'todo', leads: [] });
  });

  it('accord demandé par l’équipe : action à faire ; accord donné : partenaire affiché, retiré : disparu', async () => {
    const dr = await account('dr@example.ma');
    const p = await creer(dr, { steps: [{ step: 'local', mark: 'done' }] });
    const { partnerConsents } = await partnerShare();
    await dr.post('/api/finance/requests', finance({ cabinetProjectId: p.id }));
    const [l] = await demandes();
    const [part] = await db.select().from(partners);
    await db.insert(leadEvents).values({ leadId: l!.id, type: 'note', meta: { kind: 'consent_requested', partnerId: part!.id } });
    expect((await lire(dr, p.id)).nextAction).toEqual({ key: 'repondre_accord', step: 'finance', href: `/espace/demandes/${l!.id}`, vars: {}, reason: 'repondre_accord', since: expect.any(String) });
    const demandee = async () => (await dr.get('/api/leads/mine')).body.items[0].consentAsked;
    expect(await demandee()).toBe(true);
    expect((await dr.post(`/api/leads/mine/${l!.id}/consents`, partnerConsents[0])).status).toBe(204);
    expect(await demandee()).toBe(false);
    const donne = await lire(dr, p.id);
    expect(donne.partners).toMatchObject([{ leadId: l!.id, name: 'Partenaire Test', step: 'finance' }]);
    expect(donne.nextAction.key).not.toBe('repondre_accord');
    await dr.send('delete', `/api/leads/mine/${l!.id}/consents`);
    expect((await lire(dr, p.id)).partners).toEqual([]);
  });
});

it('devis, avancement et accord demandé : les liens ouvrent la page de la demande, pas celle d’un projet de cabinet', async () => {
  const dr = await account('dr@example.ma');
  const pro = await account('archi@example.ma', { organizationName: 'Atelier' });
  const equipe = await staffAgent('karim@wisal.ma', 'sales');
  const id = (await dr.post('/api/projects', amenagement())).body.id as string;
  const [profil] = await db.insert(proProfiles).values({ organizationId: await orgDe(pro.id), slug: 'atelier', rubrics: ['design'], headline: 'Cabinets clés en main', status: 'published', cities: ['Marrakech'] } as typeof proProfiles.$inferInsert).returning();
  const [f] = await db.insert(projectForwards).values({ requestId: id, profileId: profil!.id, forwardedById: equipe.id }).returning();
  await submitQuote(db, pro.id, f!.id, { message: 'Devis complet.' });
  await setProjectStatus(db, equipe.id, id, 'in_progress');
  await partnerShare();
  const [l] = await demandes();
  await requestConsent(db, l!.id, (await db.select().from(partners).where(eq(partners.name, 'Partenaire Test')))[0]!.id, equipe.id);
  const page = `/espace/projets/demandes/${id}`;
  const recus = (await db.select().from(notifications).where(eq(notifications.userId, dr.id))).filter((n) => ['project.quote', 'project.status', 'lead.consent_requested'].includes(n.type));
  expect(recus.map((n) => n.link)).toEqual([page, page, page]);
  const mails = devOutbox.filter((m) => m.to === 'dr@example.ma' && m.text.includes('/espace/projets/'));
  expect(mails.map((m) => m.text.includes(page))).toEqual([true, true]);
});

it('chantier : en cours, puis terminé (à marquer réglé) ou annulé (à reproposer)', async () => {
  const dr = await account('dr@example.ma');
  const equipe = await staffAgent('karim@wisal.ma', 'sales');
  const p = await creer(dr, { steps: [{ step: 'local', mark: 'skipped' }, { step: 'finance', mark: 'skipped' }] });
  for (const [fin, cle] of [['cancelled', 'relancer_demande'], ['completed', 'marquer_etape_reglee']] as const) {
    const r = await dr.post('/api/projects', amenagement({ message: fin, cabinetProjectId: p.id }));
    expect(etape(await lire(dr, p.id), 'design')).not.toHaveProperty('inProgress');
    await setProjectStatus(db, equipe.id, r.body.id, 'in_progress');
    const d = etape(await lire(dr, p.id), 'design');
    expect(d).toMatchObject({ state: 'waiting', inProgress: true });
    expect(d.leads.filter((l) => 'inProgress' in l)).toHaveLength(1);
    await setProjectStatus(db, equipe.id, r.body.id, fin, 'Clôture.', fin === 'cancelled' ? 'other' : undefined);
    const fini = await lire(dr, p.id);
    expect([etape(fini, 'design').state, fini.nextAction.key, fini.nextAction.step]).toEqual(['active', cle, 'design']);
  }
});

it('offre d’emploi à soi : brouillon ou en vérification, elle n’est pas retirée ; archivée, si', async () => {
  const dr = await account('dr@example.ma');
  const offre = await makeListing(dr.id, { rubric: 'career', status: 'draft', title: 'Assistante dentaire' });
  const p = await creer(dr, { items: [{ kind: 'job_offer', refId: offre.id }], steps: ['local', 'finance', 'design', 'formalities', 'build', 'equip'].map((step) => ({ step, mark: 'skipped' })) });
  for (const [status, available] of [['draft', true], ['pending_review', true], ['published', true], ['archived', false]] as const) {
    await db.update(listings).set({ status }).where(eq(listings.id, offre.id));
    const d = await lire(dr, p.id);
    expect(etape(d, 'team').items).toMatchObject([{ available, title: 'Assistante dentaire', href: `/espace/career/offres/${offre.id}`, data: { status } }]);
    expect(d.nextAction).toBeNull();
  }
});

it('création envoyée deux fois avec la même clé (réponse perdue) : un seul projet, compté une fois', async () => {
  const dr = await account('dr@example.ma');
  const vues = vi.spyOn(collect, 'trackServerEventInScope');
  const envoyer = (city: string) => dr.a.post(URL).set('X-CSRF-Token', dr.csrf).set('Idempotency-Key', 'cle-du-projet-0001').send({ kind: 'creation', city });
  const [un, deux] = [await envoyer('Rabat'), await envoyer('Rabat')];
  const comptes = vues.mock.calls.filter(([n]) => n === 'projet_cree').length;
  vues.mockRestore();
  expect([un.status, deux.status, deux.body.id, deux.headers['idempotent-replayed'], comptes]).toEqual([201, 201, un.body.id, 'true', 1]);
  expect((await envoyer('Agadir')).status).toBe(422);
  expect(await db.select().from(cabinetProjects)).toHaveLength(1);
});

describe('éléments', () => {
  it('vérifiés à l’ajout et relus à chaque lecture : retiré, il reste sans rien montrer', async () => {
    const dr = await account('dr@example.ma');
    const vendeur = await account('vendeur@example.ma');
    const p = await creer(dr);
    const local = await makeListing(vendeur.id, { title: 'Plateau Guéliz' });
    const brouillon = await makeListing(vendeur.id, { status: 'draft' });
    const expiree = await makeListing(vendeur.id, { expiresAt: new Date(Date.now() - DAY) });
    const offreTierce = await makeListing(vendeur.id, { rubric: 'career' });
    const article = await produit();
    const ajouter = (item: object) => dr.post(`${URL}/${p.id}/items`, item);
    for (const item of [{ kind: 'listing', refId: brouillon.id }, { kind: 'listing', refId: expiree.id }, { kind: 'job_offer', refId: offreTierce.id }, { kind: 'listing', refId: offreTierce.id }, { kind: 'order', refId: randomUUID() }, { kind: 'product', refId: local.id }]) expect((await ajouter(item)).status).toBe(404);
    expect((await ajouter({ kind: 'listing', refId: local.id, step: 'finance' })).body.code).toBe('INVALID_STEP');
    expect((await ajouter({ kind: 'listing', refId: local.id })).status).toBe(201);
    expect((await ajouter({ kind: 'listing', refId: local.id })).status).toBe(200);
    expect((await ajouter({ kind: 'product', refId: article.id })).status).toBe(201);
    const sim = { kind: 'simulation', data: { amountMad: 500_000, months: 84, purpose: 'equipment', mode: 'credit', monthlyMad: 7_200.5 } };
    expect([(await ajouter(sim)).status, (await ajouter(sim)).status]).toEqual([201, 200]);

    await db.update(listings).set({ status: 'archived' }).where(eq(listings.id, local.id));
    await db.update(products).set({ status: 'archived' }).where(eq(products.id, article.id));
    const d = await lire(dr, p.id);
    for (const s of ['local', 'equip']) expect(etape(d, s)).toMatchObject({ state: 'active', items: [{ available: false, title: null, subtitle: null, href: null, imageUrl: null }] });
    for (const mot of ['Guéliz', local.slug, 'Fauteuil Alpha', article.slug]) expect(JSON.stringify(d)).not.toContain(mot);
    expect((await dr.send('delete', `${URL}/${p.id}/items/${etape(d, 'local').items[0]!.id}`)).status).toBe(204);
    expect(etape(await lire(dr, p.id), 'local')).toMatchObject({ state: 'todo', items: [] });
  });

  it('professionnel : rangé selon sa fiche, retiré quand elle n’est plus en ligne', async () => {
    const dr = await account('dr@example.ma');
    const p = await creer(dr);
    const pro = await account('btp@example.ma', { organizationName: 'Travaux Atlas' });
    const [fiche] = await db.insert(proProfiles).values({ organizationId: await orgDe(pro.id), slug: 'travaux-atlas', rubrics: ['build'], headline: 'Travaux de cabinets', status: 'published', cities: ['Rabat'] } as typeof proProfiles.$inferInsert).returning();
    const r = await dr.post(`${URL}/${p.id}/items`, { kind: 'professional', refId: fiche!.id });
    expect(etape(r.body, 'build').items).toMatchObject([{ title: 'Travaux Atlas', href: '/build/pro/travaux-atlas' }]);
    await db.update(proProfiles).set({ status: 'suspended' });
    expect(JSON.stringify(await lire(dr, p.id))).not.toMatch(/Atlas|travaux-atlas/);
  });

  it('demande supprimée : elle quitte le projet et son historique', async () => {
    const dr = await account('dr@example.ma');
    const p = await creer(dr);
    await dr.post('/api/finance/requests', finance());
    const [l] = await demandes();
    await put(dr, `${URL}/${p.id}/leads/${l!.id}`);
    expect((await lire(dr, p.id)).timeline.map((t: { key: string }) => t.key)).toContain('demande_rattachee');
    await db.delete(leads);
    const d = await lire(dr, p.id);
    expect(etape(d, 'finance')).toMatchObject({ state: 'todo', leads: [] });
    expect(d.timeline.map((t: { key: string }) => t.key)).toEqual(['projet_cree']);
  });
});

describe('confidentialité', () => {
  const SECRET = 8_765_493;
  const cacher = (d: unknown) => expect(JSON.stringify(d)).not.toMatch(new RegExp(`${SECRET}|askingPrice`));

  it('prix de cession masqué : absent de toute réponse du projet, même gardée et financée', async () => {
    const dr = await account('dr@example.ma');
    const cedant = await account('cedant@example.ma');
    const l = await makeListing(cedant.id, { rubric: 'transfer', title: 'Cabinet à céder', price: SECRET, priceUnit: 'total', details: { priceVisible: false } });
    const p = await creer(dr, { kind: 'takeover' });
    const reponses = [
      await dr.post(`${URL}/${p.id}/items`, { kind: 'listing', refId: l.id }),
      await dr.post(`/api/transfer/listings/${l.id}/finance`, { cabinetProjectId: p.id }),
      await dr.post(`/api/immo/listings/${l.id}/contact`, { message: 'Bonjour, ce cabinet m’intéresse.', cabinetProjectId: p.id }),
      await dr.post(`/api/transfer/listings/${l.id}/favorite`),
      await dr.get(`${URL}/${p.id}`),
      await dr.get(URL),
      await dr.get(`${URL}/${p.id}/candidates`),
      await dr.get(`${URL}/${(await creer(dr)).id}/candidates`),
      await dr.get('/api/account/export'),
    ];
    expect(etape(reponses[4]!.body, 'local').items).toMatchObject([{ title: 'Cabinet à céder', data: { price: null } }]);
    expect(etape(reponses[4]!.body, 'finance').leads).toHaveLength(1);
    for (const r of reponses) cacher(r.body);
    cacher(await projectForStaff(db, p.id));
    // Affiché par le cédant : il l'est aussi ici
    await db.update(listings).set({ details: { priceVisible: true } });
    expect(etape(await lire(dr, p.id), 'local').items).toMatchObject([{ data: { price: SECRET } }]);
  });

  it('autre compte, équipe Wisal et visiteur : rien, sur chaque route', async () => {
    const dr = await account('dr@example.ma');
    const p = await creer(dr, { items: [{ kind: 'simulation', data: { amountMad: 500_000, months: 84, purpose: 'equipment', mode: 'credit', monthlyMad: 7_200 } }] });
    await dr.post('/api/finance/requests', finance({ cabinetProjectId: p.id }));
    // Partagé : l'équipe Wisal n'est pas membre pour autant (stillActsFor la croirait partout)
    await put(dr, `${URL}/${p.id}/share`, { organizationId: await orgDe(dr.id) });
    const [l] = await demandes();
    const [i] = await db.select().from(cabinetProjectItems);
    const base = `${URL}/${p.id}`;
    const essais = (c: Compte) => [
      c.get(base), c.get(`${base}/candidates`), c.send('patch', base, { name: 'Pris' }), c.send('delete', base), put(c, `${base}/steps/local`, { mark: 'done' }),
      c.post(`${base}/items`, { kind: 'simulation', data: { amountMad: 90_000, months: 12, purpose: 'cash', mode: 'credit', monthlyMad: 1 } }), c.send('delete', `${base}/items/${i!.id}`), put(c, `${base}/leads/${l!.id}`), c.send('delete', `${base}/leads/${l!.id}`), put(c, `${base}/share`, { organizationId: null }),
    ];
    const equipe = await staffAgent('karim@wisal.ma', 'super_admin');
    const envoyer = (method: 'patch' | 'delete', url: string, body?: object) => equipe.a[method](url).set('X-CSRF-Token', equipe.csrf).send(body ?? {});
    for (const c of [await account('autre@example.ma'), { ...equipe, send: envoyer } as unknown as Compte]) {
      for (const r of await Promise.all(essais(c))) expect(r.status).toBe(404);
      expect((await c.get(URL)).body.items).toEqual([]);
    }
    expect((await (await agent()).get(base)).status).toBe(401);
    expect(await db.select().from(cabinetProjects)).toMatchObject([{ id: p.id, name: 'Mon cabinet à Marrakech' }]);
  });

  async function partage() {
    const dr = await account('dr@example.ma', { organizationName: 'Cabinet Atlas' });
    const membre = await account('salma@example.ma', { accountType: 'candidate', organizationName: undefined });
    const vendeur = await account('vendeur@example.ma');
    const org = await orgDe(dr.id);
    await joinOrg(org, 'salma@example.ma', 'member');
    const p = await creer(dr, { budgetMad: SECRET, openingDate: '2027-09-01' });
    return { dr, membre, vendeur, org, p };
  }

  it('membre de la structure : résumé sans cession, financement, montant, note ni pièce ; lecture seule', async () => {
    const { dr, membre, vendeur, org, p } = await partage();
    const [local, cession, article] = [await makeListing(vendeur.id, { title: 'Plateau Guéliz' }), await makeListing(vendeur.id, { rubric: 'transfer', title: 'Cession confidentielle' }), await produit()];
    for (const item of [{ kind: 'listing', refId: local.id }, { kind: 'listing', refId: cession.id }, { kind: 'product', refId: article.id }, { kind: 'simulation', data: { amountMad: SECRET, months: 84, purpose: 'equipment', mode: 'credit', monthlyMad: 7_200 } }]) expect((await dr.post(`${URL}/${p.id}/items`, item)).status).toBe(201);
    await dr.post(`/api/immo/listings/${cession.id}/contact`, { message: 'Bonjour, ce cabinet m’intéresse.', cabinetProjectId: p.id });
    await dr.post('/api/finance/requests', finance({ cabinetProjectId: p.id, ...(await partnerShare()) }));
    const brief = await dr.post('/api/projects', amenagement({ cabinetProjectId: p.id }));
    await devis(brief.body.id, await account('archi@example.ma'));
    await put(dr, `${URL}/${p.id}/steps/finance`, { mark: 'done', note: 'Banque X', dueDate: '2027-01-15' });
    await put(dr, `${URL}/${p.id}/steps/design`, { note: 'Note privée' });

    expect((await membre.get(`${URL}/${p.id}`)).status).toBe(404);
    expect((await put(dr, `${URL}/${p.id}/share`, { organizationId: org })).body.sharedWith).toEqual({ id: org, name: 'Cabinet Atlas' });
    const d = (await membre.get(`${URL}/${p.id}`)).body;
    expect(d).toMatchObject({ role: 'member', city: 'Marrakech', chairs: null, budgetMad: null, openingDate: null, nextAction: null, nextActions: [], documents: [], partners: [], dates: [], timeline: [] });
    expect(etape(d, 'finance')).toEqual({ key: 'finance', state: 'todo', hidden: true, mark: null, dueDate: null, note: null, leads: [], items: [] });
    expect(etape(d, 'formalities')).toEqual({ key: 'formalities', state: 'todo', hidden: true, mark: null, dueDate: null, note: null, leads: [], items: [] });
    // La demande de cession ne fait pas même changer l'état
    expect(etape(d, 'local')).toMatchObject({ state: 'active', leads: [], items: [{ title: 'Plateau Guéliz' }] });
    const [demande] = etape(d, 'design').leads as unknown as Record<string, unknown>[];
    expect(demande).toMatchObject({ rubric: 'design', status: 'answered', title: null });
    expect(demande).not.toHaveProperty('quotes');
    expect(etape(d, 'equip').items).toHaveLength(1);
    const liste = (await membre.get(URL)).body.items;
    expect(liste).toMatchObject([{ id: p.id, role: 'member', progress: { done: 1, total: 9 }, nextAction: null }]);
    for (const x of [d, liste]) expect(JSON.stringify(x)).not.toMatch(new RegExp(`${SECRET}|456789|Cession|Banque|privée|Partenaire Test|transfer`));

    for (const r of [await membre.send('patch', `${URL}/${p.id}`, { name: 'Pris' }), await put(membre, `${URL}/${p.id}/share`, { organizationId: null }), await membre.get(`${URL}/${p.id}/candidates`), await membre.post('/api/finance/requests', finance({ cabinetProjectId: p.id }))]) expect(r.status).toBe(404);
    // Partager n'est pas un accord pour un partenaire
    expect((await lire(dr, p.id)).partners).toHaveLength(1);
  });

  it('partage : seulement avec sa structure ; membre retiré, propriétaire parti ou suspendu : fermé tout de suite', async () => {
    const { dr, membre, vendeur, org, p } = await partage();
    expect((await put(dr, `${URL}/${p.id}/share`, { organizationId: await orgDe(vendeur.id) })).status).toBe(404);
    await put(dr, `${URL}/${p.id}/share`, { organizationId: org });
    const lu = async () => (await membre.get(`${URL}/${p.id}`)).status;
    expect(await lu()).toBe(200);
    await db.update(users).set({ status: 'disabled' }).where(eq(users.id, dr.id));
    expect(await lu()).toBe(404);
    await db.update(users).set({ status: 'active' }).where(eq(users.id, dr.id));
    // Sans vider la file des droits : OpenFGA croit encore à l'adhésion
    expect((await dr.send('delete', `/api/account/organizations/${org}/members/${membre.id}`)).status).toBeLessThan(300);
    expect(await lu()).toBe(404);
    expect((await membre.get(URL)).body.items).toEqual([]);

    // Le membre parti partageait aussi le sien : le partage tombe, et ne revit pas s'il revient
    await joinOrg(org, 'salma@example.ma', 'member');
    const sien = await creer(membre);
    await put(membre, `${URL}/${sien.id}/share`, { organizationId: org });
    expect((await dr.get(`${URL}/${sien.id}`)).status).toBe(200);
    expect((await dr.send('delete', `/api/account/organizations/${org}/members/${membre.id}`)).status).toBeLessThan(300);
    await joinOrg(org, 'salma@example.ma', 'member');
    expect((await dr.get(`${URL}/${sien.id}`)).status).toBe(404);
    expect((await lire(membre, sien.id)).sharedWith).toBeNull();
  });
});

describe('simultané', () => {
  it('même élément deux fois : une ligne, 201 et 200', async () => {
    const dr = await account('dr@example.ma');
    const p = await creer(dr);
    const local = await makeListing((await account('vendeur@example.ma')).id);
    const ajouter = () => dr.post(`${URL}/${p.id}/items`, { kind: 'listing', refId: local.id }).then((r) => r.status);
    const statuts = await verrouTenu((c) => c.query('select 1 from cabinet_projects where id = $1 for update', [p.id]), () => Promise.all([ajouter(), ajouter()]), undefined, 2);
    expect(statuts.sort()).toEqual([200, 201]);
    expect(await db.select().from(cabinetProjectItems)).toHaveLength(1);
  });

  it('dix projets en cours au plus, même créés ou repris ensemble ; un projet archivé ne compte pas', async () => {
    const dr = await account('dr@example.ma');
    await db.insert(cabinetProjects).values(Array.from({ length: 9 }, (_, i) => ({ ownerId: dr.id, name: `P${i}`, kind: 'creation' })));
    const [vieux] = await db.insert(cabinetProjects).values({ ownerId: dr.id, name: 'Vieux', kind: 'creation', status: 'archived' }).returning();
    const essai = () => dr.post(URL, { kind: 'creation' }).then((r) => r.status);
    const reprise = () => dr.send('patch', `${URL}/${vieux!.id}`, { status: 'active' }).then((r) => r.status);
    const statuts = await verrouTenu((c) => c.query('select 1 from users where id = $1 for update', [dr.id]), () => Promise.all([essai(), essai(), reprise()]), undefined, 2);
    expect(statuts.filter((s) => s < 300)).toHaveLength(1);
    expect(statuts.filter((s) => s === 409)).toHaveLength(2);
    expect(await db.select().from(cabinetProjects).where(sql`status <> 'archived'`)).toHaveLength(10);
  });

  it('projet archivé pendant l’envoi d’une demande : 404, aucune demande', async () => {
    const dr = await account('dr@example.ma');
    const p = await creer(dr);
    const r = await verrouTenu((c) => c.query(`update cabinet_projects set status = 'archived' where id = $1`, [p.id]), () => dr.post('/api/finance/requests', finance({ cabinetProjectId: p.id })).then((x) => x));
    expect(r.status).toBe(404);
    expect(await demandes()).toEqual([]);
  });

  it('liste et détail : même nombre de requêtes pour un projet ou pour huit', async () => {
    const dr = await account('dr@example.ma');
    const vendeur = await account('vendeur@example.ma');
    const article = await produit();
    const remplir = async () => {
      const p = await creer(dr);
      const l = await makeListing(vendeur.id);
      await dr.post(`${URL}/${p.id}/items`, { kind: 'listing', refId: l.id });
      await dr.post(`${URL}/${p.id}/items`, { kind: 'product', refId: article.id });
      await dr.post(`/api/immo/listings/${l.id}/contact`, { message: 'Bonjour, ce local est-il libre ?', cabinetProjectId: p.id });
      return { p, l };
    };
    const { p } = await remplir();
    const compter = async (url: string) => {
      const vues = vi.spyOn(pool, 'query');
      expect((await dr.get(url)).status).toBe(200);
      const n = vues.mock.calls.length;
      vues.mockRestore();
      return n;
    };
    await compter(URL); // réglages mis en mémoire
    const [liste, detail] = [await compter(URL), await compter(`${URL}/${p.id}`)];
    for (let i = 0; i < 7; i++) await remplir();
    for (let i = 0; i < 5; i++) await dr.post('/api/finance/requests', finance({ amount: 20_000 + i, cabinetProjectId: p.id }));
    expect(await compter(URL)).toBe(liste);
    // Une demande de financement ouvre la lecture de ses pièces : une requête de plus, pas une par demande
    expect(await compter(`${URL}/${p.id}`)).toBeLessThanOrEqual(detail + 1);
    // Nombre fixe, quel que soit le nombre de projets ; la suite des demandes (une même vérité que « Mes demandes ») en compte quelques-unes
    expect(liste).toBeLessThan(25);
  });
});

describe('compte et statistiques', () => {
  it('export : le projet et ses liens ; compte supprimé : plus rien', async () => {
    const dr = await account('dr@example.ma');
    const p = await creer(dr, { name: 'Projet Guéliz', budgetMad: 900_000 });
    await put(dr, `${URL}/${p.id}/steps/local`, { note: 'Voir le notaire' });
    const ref = (await dr.post('/api/finance/requests', finance({ cabinetProjectId: p.id }))).body.reference;
    const e = await dr.get('/api/account/export');
    expect(e.body.cabinetProjects).toMatchObject([{ name: 'Projet Guéliz', budgetMad: 900_000, steps: [{ step: 'local', note: 'Voir le notaire' }], requests: [ref] }]);
    expect((await dr.send('delete', '/api/account', { password: dr.user.password, confirm: 'SUPPRIMER' })).status).toBe(204);
    for (const t of ['cabinet_projects', 'cabinet_project_steps', 'cabinet_project_items', 'cabinet_project_events']) expect((await db.execute(sql`select 1 from ${sql.identifier(t)}`)).rows).toEqual([]);
    expect((await demandes()).map((l) => l.cabinetProjectId)).toEqual([null]);
  });

  it('mesure : création, étape, rattachement, sans donnée personnelle ; rien si rien ne change', async () => {
    const vues = vi.spyOn(collect, 'trackServerEventInScope');
    const dr = await account('dr@example.ma');
    const p = await creer(dr, { kind: 'equipment', name: 'Cabinet Bennani' });
    for (const mark of ['done', 'done', null] as const) await put(dr, `${URL}/${p.id}/steps/finance`, { mark });
    await put(dr, `${URL}/${p.id}/steps/finance`, { note: 'Bennani' });
    await dr.post('/api/finance/requests', finance({ cabinetProjectId: p.id }));
    const projet = vues.mock.calls.filter(([n]) => n.startsWith('projet_'));
    vues.mockRestore();
    expect(projet).toEqual([
      ['projet_cree', { type: 'equipment', etapes: 'preparation,finance,equip,formalities' }],
      ['projet_etape', { etape: 'finance', marque: 'done' }],
      ['projet_etape', { etape: 'finance', marque: 'rouverte' }],
      ['projet_demande_rattachee', { etape: 'finance' }],
    ]);
    const { sanitizeProps } = await import('../src/modules/stats/stats.catalog.js');
    for (const [nom, props] of projet) expect(sanitizeProps(nom, props)).toEqual(props);
  });

  it('écran Statistiques : créés, étapes commencées une fois, étapes abandonnées après 60 jours sans mouvement', async () => {
    const dr = await account('dr@example.ma');
    const local = await makeListing((await account('vendeur@example.ma')).id);
    const actif = await creer(dr, { items: [{ kind: 'listing', refId: local.id }] });
    await dr.post(`/api/immo/listings/${local.id}/contact`, { message: 'Bonjour, ce local est-il libre ?', cabinetProjectId: actif.id });
    const vieux = await creer(dr, { kind: 'equipment', steps: [{ step: 'finance', mark: 'done' }] });
    await dr.post('/api/leads', { rubric: 'equip', type: 'demande_rappel', cabinetProjectId: vieux.id });
    const vieillir = async (jours: number) => {
      await db.execute(sql`update cabinet_projects set updated_at = now() - make_interval(days => ${jours}::int) where id = ${vieux.id}`);
      await db.execute(sql`update leads set updated_at = now() - make_interval(days => ${jours}::int) where cabinet_project_id = ${vieux.id}`);
    };
    const [de, a] = [new Date(Date.now() - DAY), new Date(Date.now() + DAY)];
    const etapes = (liste: { etape: string; nombre: number }[]) => Object.fromEntries(liste.filter((e) => e.nombre).map((e) => [e.etape, e.nombre]));
    await vieillir(59);
    expect((await projectStats(db, de, a)).abandon).toMatchObject({ jours: 60, projets: 0 });
    // Une note des mois plus tard ne redate pas le début de l'étape
    await db.execute(sql`update cabinet_project_steps set updated_at = now() + interval '90 days'`);
    await vieillir(61);
    const s = await projectStats(db, de, a);
    expect([s.crees, s.parType, etapes(s.etapesCommencees)]).toEqual([2, [{ type: 'creation', nombre: 1 }, { type: 'equipment', nombre: 1 }], { local: 1, finance: 1, equip: 1 }]);
    expect([s.abandon.projets, etapes(s.abandon.etapes)]).toEqual([1, { equip: 1 }]);
    // L'équipe fait avancer la demande : le projet bouge
    await db.update(leads).set({ updatedAt: new Date() });
    expect((await projectStats(db, de, a)).abandon.projets).toBe(0);
    expect((await projectStats(db, new Date(0), de)).crees).toBe(0);
    const equipe = await staffAgent('karim@wisal.ma', 'sales');
    const jour = (d: Date) => d.toISOString().slice(0, 10);
    const r = await equipe.get(`/api/admin/stats/funnels?from=${jour(de)}&to=${jour(a)}`);
    expect(r.body.projets).toMatchObject({ crees: 2, abandon: { jours: 60 } });
  });
});
