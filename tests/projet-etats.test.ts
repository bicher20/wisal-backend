import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { cabinetProjectEvents, cabinetProjects, cabinetProjectSteps, leadEvents, leads, listings, memberships, proProfiles, projectForwards, projectQuotes, supplyOrders } from '../src/db/schema.js';
import { CONTENT_INDEX } from '../src/modules/content/content.registry.js';
import { projectForStaff } from '../src/modules/projets/projets.service.js';
import { account, makeListing } from './annonces.helpers.js';
import { agent, joinOrg, resetDb, staffAgent } from './helpers.js';

/** Projet de cabinet : ce que dit la personne, le budget, les démarches, les visites (27/12/2026). */
beforeEach(resetDb);
afterAll(() => rm('./storage-test', { recursive: true, force: true }));

type Compte = Awaited<ReturnType<typeof account>>;
const URL = '/api/cabinet-projects';
const put = (c: Compte, url: string, body: object = {}) => c.a.put(url).set('X-CSRF-Token', c.csrf).send(body);
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- réponses lues champ par champ
const etape = (body: any, key: string) => body.steps.find((s: { key: string }) => s.key === key);
const creer = async (c: Compte, over: object = {}) => {
  const r = await c.post(URL, { kind: 'creation', city: 'Marrakech', chairs: 2, ...over });
  expect(r.status, r.text).toBe(201);
  return r.body;
};
const lire = async (c: Compte, id: string) => (await c.get(`${URL}/${id}`)).body;
const orgDe = async (id: string) => (await db.select({ id: memberships.organizationId }).from(memberships).where(eq(memberships.userId, id)))[0]!.id;
const amenagement = (over: object = {}) => ({ rubric: 'design', city: 'Marrakech', details: { surfaceM2: 90, chairs: 2, timeline: 'within_3_months', premises: 'found_elsewhere', services: [] }, ...over });
async function devis(requestId: string, pro: Compte, amountMad: number | null) {
  const [profil] = await db.insert(proProfiles).values({ organizationId: await orgDe(pro.id), slug: `atelier-${randomUUID()}`, rubrics: ['design'], headline: 'Cabinets clés en main', status: 'published', cities: ['Marrakech'] } as typeof proProfiles.$inferInsert).returning();
  const [f] = await db.insert(projectForwards).values({ requestId, profileId: profil!.id, forwardedById: pro.id, status: 'quoted' }).returning();
  await db.insert(projectQuotes).values({ forwardId: f!.id, amountMad, message: 'Devis complet.', createdById: pro.id });
  return f!.id;
}

describe('étape en cours, bloquée', () => {
  it('raison de blocage : gardée, effacée dès que l’étape avance ; historique et date de chaque changement', async () => {
    const dr = await account('dr@example.ma');
    const p = await creer(dr);
    const url = `${URL}/${p.id}/steps/build`;
    expect(etape(p, 'build')).toMatchObject({ state: 'todo', updatedAt: null });
    expect((await put(dr, url, { mark: 'in_progress' })).status).toBe(200);
    const bloquee = (await put(dr, url, { mark: 'blocked', blockMotive: 'budget', blockReason: 'Devis trop élevés', plannedMad: 300_000 })).body;
    expect(etape(bloquee, 'build')).toMatchObject({ state: 'blocked', mark: 'blocked', blockMotive: 'budget', blockReason: 'Devis trop élevés', plannedMad: 300_000, updatedAt: expect.any(String) });
    expect(bloquee.nextAction).toMatchObject({ key: 'debloquer_budget', step: 'build' });
    // Une note ne touche ni la marque ni sa raison
    expect(etape((await put(dr, url, { note: 'Rappeler lundi' })).body, 'build')).toMatchObject({ blockReason: 'Devis trop élevés' });
    const reprise = (await put(dr, url, { mark: 'in_progress' })).body;
    expect(etape(reprise, 'build')).toMatchObject({ state: 'active', blockMotive: null, blockReason: null, note: 'Rappeler lundi' });
    const cles = reprise.timeline.map((t: { key: string }) => t.key);
    expect(cles).toEqual(expect.arrayContaining(['etape_en_cours', 'etape_bloquee', 'etape_montant']));
    expect(cles.filter((k: string) => !CONTENT_INDEX.has(`projet.historique.${k}`))).toEqual([]);
    // La raison ne reste nulle part
    expect(JSON.stringify([await db.select().from(cabinetProjectEvents), await db.select().from(cabinetProjectSteps)])).not.toContain('trop élevés');

    for (const [corps, statut] of [[{ blockReason: 'Sans blocage' }, 400], [{ mark: 'done', blockMotive: 'budget' }, 400], [{ mark: 'blocked', blockMotive: 'inconnu' }, 400], [{ mark: 'blocked', blockReason: 'x'.repeat(201) }, 400], [{ mark: 'refused' }, 400], [{ plannedMad: -1 }, 400]] as const) expect((await put(dr, url, corps)).status, JSON.stringify(corps)).toBe(statut);
  });

  it('réponse reçue après « réglé » : elle passe devant ; la personne tranche de nouveau, son choix tient', async () => {
    const dr = await account('dr@example.ma');
    const p = await creer(dr);
    const brief = (await dr.post('/api/projects', amenagement({ cabinetProjectId: p.id }))).body.id;
    const regler = () => put(dr, `${URL}/${p.id}/steps/design`, { mark: 'done' });
    expect(etape((await regler()).body, 'design').state).toBe('done');
    await devis(brief, await account('archi@example.ma'), 100_000);
    const lu = await lire(dr, p.id);
    expect(etape(lu, 'design')).toMatchObject({ state: 'answered', mark: 'done', outdated: true });
    expect(lu.nextAction).toMatchObject({ key: 'comparer_devis', reason: 'comparer_devis_un', since: expect.any(String) });
    const tranche = etape((await regler()).body, 'design');
    expect(tranche).toMatchObject({ state: 'done', mark: 'done' });
    expect(tranche).not.toHaveProperty('outdated');
  });

  it('offre de l’équipe sans devis : une action, sa date, et une ligne dans l’historique', async () => {
    const dr = await account('dr@example.ma');
    const equipe = await staffAgent('karim@wisal.ma', 'sales');
    const p = await creer(dr);
    await dr.post('/api/finance/requests', { object: 'equipment', amount: 200_000, situation: 'installed', cabinetProjectId: p.id });
    const [l] = await db.select().from(leads);
    expect((await lire(dr, p.id)).nextAction).toMatchObject({ key: 'deposer_pieces', prepare: expect.arrayContaining(['Pièce d’identité']) });
    await db.execute(sql`update leads set stage_id = (select id from lead_stages where key = 'offer') where id = ${l!.id}`);
    await db.insert(leadEvents).values({ leadId: l!.id, type: 'stage_changed', actorId: equipe.id, meta: { stage: 'offer' } });
    const d = await lire(dr, p.id);
    expect(d.nextAction).toMatchObject({ key: 'lire_reponse', step: 'finance', href: `/espace/demandes/${l!.id}`, since: expect.any(String) });
    expect(d.timeline.map((t: { key: string }) => t.key)).toContain('offre_recue');
    expect(etape(d, 'finance').requiredDocuments).toMatchObject([{ leadId: l!.id, sent: 0, toComplete: true, items: expect.arrayContaining(['Pièce d’identité']) }]);
  });

  it('équipe Wisal : la raison seulement si une demande est liée ; la personne le sait. Un membre n’en voit rien', async () => {
    const dr = await account('dr@example.ma', { organizationName: 'Cabinet Atlas' });
    const membre = await account('salma@example.ma', { accountType: 'candidate', organizationName: undefined });
    const org = await orgDe(dr.id);
    await joinOrg(org, 'salma@example.ma', 'member');
    const p = await creer(dr);
    await put(dr, `${URL}/${p.id}/share`, { organizationId: org });
    await put(dr, `${URL}/${p.id}/steps/build`, { mark: 'blocked', blockMotive: 'decision', blockReason: 'Associé hésitant', plannedMad: 654_321 });
    await put(dr, `${URL}/${p.id}/steps/equip`, { mark: 'in_progress' });
    await put(dr, `${URL}/${p.id}/steps/formalities`, { mark: 'done' });
    expect((await lire(dr, p.id)).teamSees).toBe(false);
    expect(JSON.stringify(await projectForStaff(db, p.id))).not.toContain('hésitant');

    await dr.post('/api/projects', amenagement({ cabinetProjectId: p.id }));
    expect((await lire(dr, p.id)).teamSees).toBe(true);
    const equipe = await staffAgent('karim@wisal.ma', 'sales');
    const [l] = await db.select().from(leads);
    const fiche = (await equipe.get(`/api/admin/crm/leads/${l!.id}`)).body;
    expect(etape(fiche.cabinetProject, 'build')).toEqual({ key: 'build', state: 'blocked', blockMotive: 'decision', blockReason: 'Associé hésitant' });
    expect(JSON.stringify(fiche.cabinetProject)).not.toContain('654321');

    const vu = await lire(membre, p.id);
    expect([etape(vu, 'build').state, etape(vu, 'equip').state, etape(vu, 'build').mark]).toEqual(['todo', 'todo', null]);
    expect(etape(vu, 'formalities')).toMatchObject({ state: 'todo', hidden: true, mark: null });
    expect(vu).toMatchObject({ budget: null, formalities: null, sinceLastVisit: null, teamSees: false, waiting: null });
    expect(JSON.stringify([vu, (await membre.get(URL)).body])).not.toMatch(/blocked|hésitant|654321|blockReason|plannedMad/);
  });
});

describe('budget', () => {
  it('quatre natures séparées ; rien n’additionne deux natures ; devis retenu et commande : confirmés', async () => {
    const dr = await account('dr@example.ma');
    const local = await makeListing((await account('vendeur@example.ma')).id, { price: 9_000, priceUnit: 'month' });
    const p = await creer(dr, { budgetMad: 1_000_000, items: [{ kind: 'listing', refId: local.id }, { kind: 'simulation', data: { amountMad: 500_000, months: 84, purpose: 'equipment', mode: 'credit', monthlyMad: 7_200 } }] });
    await put(dr, `${URL}/${p.id}/steps/design`, { plannedMad: 80_000 });
    await put(dr, `${URL}/${p.id}/steps/build`, { plannedMad: 400_000 });
    const brief = (await dr.post('/api/projects', amenagement({ cabinetProjectId: p.id }))).body.id;
    const cher = await devis(brief, await account('a@example.ma'), 90_000);
    await devis(brief, await account('b@example.ma'), 70_000);
    const avant = (await lire(dr, p.id)).budget;
    const ligne = (b: typeof avant, step: string) => b.steps.find((s: { step: string }) => s.step === step);
    expect(avant).toMatchObject({ declaredMad: 1_000_000, plannedMad: 480_000, confirmedMad: null, partial: false });
    expect(ligne(avant, 'local').estimates).toMatchObject([{ kind: 'listing', amountMad: 9_000, unit: 'month' }]);
    expect(ligne(avant, 'finance').estimates).toMatchObject([{ kind: 'simulation', amountMad: 500_000, monthlyMad: 7_200 }]);
    expect(ligne(avant, 'design')).toMatchObject({ plannedMad: 80_000, quotes: [{ total: 2, minMad: 70_000, maxMad: 90_000 }], confirmed: [] });

    await db.execute(sql`update project_requests set chosen_forward_id = ${cher}, chosen_at = now() where id = ${brief}`);
    const [o] = await db.insert(supplyOrders).values({ code: 'SUP-1', userId: dr.id, firstName: 'A', lastName: 'B', email: 'dr@example.ma', phone: '+212600000000', address: 'Rue 1', city: 'Rabat', subtotalCents: 150_050, totalCents: 150_050, paymentMethod: 'cod', sellerName: 'Vendeur' } as typeof supplyOrders.$inferInsert).returning();
    expect((await dr.post(`${URL}/${p.id}/items`, { kind: 'order', refId: o!.id })).status).toBe(201);
    const apres = (await lire(dr, p.id)).budget;
    expect(ligne(apres, 'design')).toMatchObject({ quotes: [], confirmed: [{ source: 'quote', amountMad: 90_000 }] });
    expect(apres.confirmedMad).toBe(90_000 + 1_500.5);
    await db.update(supplyOrders).set({ status: 'cancelled', stockReleased: true });
    expect((await lire(dr, p.id)).budget.confirmedMad).toBe(90_000);
  });

  it('prix de cession confidentiel : ni montré, ni déductible (la réponse est la même quel que soit le prix)', async () => {
    const dr = await account('dr@example.ma');
    const l = await makeListing((await account('cedant@example.ma')).id, { rubric: 'transfer', title: 'Cabinet à céder', price: 8_765_493, priceUnit: 'total', details: { priceVisible: false } });
    const p = await creer(dr, { kind: 'takeover', budgetMad: 2_000_000, items: [{ kind: 'listing', refId: l.id }] });
    expect((await dr.post(`/api/transfer/listings/${l.id}/finance`, { cabinetProjectId: p.id })).status).toBe(201);
    const lu = async () => {
      const [detail, liste] = [await dr.get(`${URL}/${p.id}`), await dr.get(URL)];
      return JSON.stringify([detail.body, liste.body, await projectForStaff(db, p.id)]);
    };
    const premier = await lu();
    expect(premier).not.toMatch(/8765493|askingPrice/);
    expect(JSON.parse(premier)[0].budget.steps).toEqual([{ step: 'local', plannedMad: null, estimates: [], unpriced: 1, quotes: [], confirmed: [] }]);
    for (const price of [1, 2_000_000, 99_999_999]) {
      await db.update(listings).set({ price }).where(eq(listings.id, l.id));
      expect(await lu()).toBe(premier);
    }
    // Affiché par le cédant : une estimation, comme sur l'annonce
    await db.update(listings).set({ price: 1_200_000, details: { priceVisible: true } }).where(eq(listings.id, l.id));
    expect((await lire(dr, p.id)).budget.steps[0].estimates).toMatchObject([{ amountMad: 1_200_000 }]);
  });
});

describe('démarches et autorisations', () => {
  const point = (over: object = {}) => ({ title: 'Point fictif d’essai', description: '', authority: 'Organisme fictif', url: 'https://organisme.example/page', verifiedAt: '2026-12-20', kinds: ['creation'], published: true, ...over });
  it('non publiée par défaut ; publiée, seulement les points validés et du bon type ; refus si incomplet', async () => {
    const dr = await account('dr@example.ma');
    const [p, autre] = [await creer(dr), await creer(dr, { kind: 'equipment' })];
    expect(p.formalities).toEqual({ published: false, items: [] });
    expect(etape(autre, 'formalities').state).toBe('todo');
    expect(p.steps.map((s: { key: string }) => s.key).indexOf('formalities')).toBe(4);
    // Suivable sans liste
    expect(etape((await put(dr, `${URL}/${p.id}/steps/formalities`, { mark: 'in_progress', dueDate: '2027-02-01', note: 'Rendez-vous pris' })).body, 'formalities')).toMatchObject({ state: 'active', dueDate: '2027-02-01' });

    const equipe = await staffAgent('admin@wisal.ma', 'super_admin');
    const regler = (value: object) => equipe.a.put('/api/admin/settings/projects.formalities').set('X-CSRF-Token', equipe.csrf).send({ value });
    // Brouillon enregistré : rien n'est montré
    expect((await regler({ published: false, reviewedBy: '', items: [point()] })).status).toBe(200);
    expect((await lire(dr, p.id)).formalities).toEqual({ published: false, items: [] });
    for (const refus of [{ published: true, reviewedBy: '', items: [point()] }, { published: true, reviewedBy: 'Relecteur', items: [point({ published: false })] }, { published: false, reviewedBy: '', items: [point({ url: '' })] }, { published: false, reviewedBy: '', items: [point({ verifiedAt: '' })] }, { published: false, reviewedBy: '', items: [point({ url: 'http://organisme.example' })] }]) expect((await regler(refus)).status, JSON.stringify(refus)).toBe(400);
    expect((await regler({ published: true, reviewedBy: 'Relecteur fictif', items: [point(), point({ title: 'Encore à relire', published: false }), point({ title: 'Reprise seulement', kinds: ['takeover'] })] })).status).toBe(200);
    const d = await lire(dr, p.id);
    expect(d.formalities).toEqual({ published: true, items: [{ title: 'Point fictif d’essai', description: '', authority: 'Organisme fictif', url: 'https://organisme.example/page', verifiedAt: '2026-12-20' }] });
    expect(JSON.stringify(d)).not.toMatch(/Relecteur|Encore à relire|Reprise seulement/);
    // Projet enregistré avant : l'étape y est aussi, sans ligne en base
    expect((await lire(dr, autre.id)).formalities).toEqual({ published: true, items: [] });
  });
});

describe('depuis la dernière visite', () => {
  it('seulement ce que les autres ont fait ; une lecture n’écrit rien ; seul le propriétaire compte', async () => {
    const dr = await account('dr@example.ma');
    const p = await creer(dr);
    const visite = (c: Compte) => c.post(`${URL}/${p.id}/visits`);
    const ligne = async () => (await db.select().from(cabinetProjects))[0]!;
    await lire(dr, p.id);
    expect((await ligne()).lastVisitAt).toBeNull();
    expect((await lire(dr, p.id)).sinceLastVisit).toBeNull();
    const avant = (await ligne()).updatedAt;
    expect((await visite(dr)).status).toBe(204);
    expect((await ligne()).updatedAt).toEqual(avant);
    expect((await lire(dr, p.id)).sinceLastVisit).toBeNull();

    // Une heure plus tard : un devis reçu, et un geste de la personne
    await db.execute(sql`update cabinet_projects set last_visit_at = now() - interval '1 hour'`);
    const brief = (await dr.post('/api/projects', amenagement({ cabinetProjectId: p.id }))).body.id;
    await put(dr, `${URL}/${p.id}/steps/local`, { mark: 'done' });
    await db.execute(sql`insert into project_events (request_id, type, actor_id) values (${brief}, 'quote_received', ${randomUUID()})`);
    const nouvelles = async () => (await lire(dr, p.id)).sinceLastVisit;
    const vues = await nouvelles();
    expect(vues).toMatchObject({ total: 1, items: [{ key: 'devis_recu', step: 'design' }] });
    expect(vues.items[0]).not.toHaveProperty('mine');
    // Page affichée, puis relue pendant la même visite : le bloc ne disparaît pas
    await Promise.all([visite(dr), visite(dr)]);
    expect((await nouvelles()).total).toBe(1);
    // Visite suivante : plus rien de neuf
    await db.execute(sql`update cabinet_projects set last_visit_at = now() - interval '31 minutes'`);
    await db.execute(sql`update project_events set created_at = now() - interval '45 minutes'`);
    expect(await nouvelles()).toMatchObject({ total: 0, items: [] });

    expect((await visite(await account('autre@example.ma'))).status).toBe(404);
    expect((await (await agent()).post(`${URL}/${p.id}/visits`)).status).toBeGreaterThanOrEqual(401);
  });
});

it('définition des étapes : publique, la même que celle du moteur', async () => {
  const r = await (await agent()).get(`${URL}/model`);
  expect(r.status).toBe(200);
  expect(r.body.kinds.map((k: { kind: string }) => k.kind)).toEqual(['creation', 'takeover', 'extension', 'equipment']);
  const dr = await account('dr@example.ma');
  for (const { kind, steps } of r.body.kinds) expect((await creer(dr, { kind })).steps.filter((s: { mark: string | null }) => s.mark !== 'skipped').map((s: { key: string }) => s.key)).toEqual(steps);
});
