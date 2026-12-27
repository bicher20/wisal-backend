import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { cmsPages, contentEntries, leadEvents, leads, notifications, outbox, partners, projectForwards, projectRequests, proProfiles, users } from '../src/db/schema.js';
import { refreshContentCache, textOf } from '../src/modules/content/content.service.js';
import { reopenRequest } from '../src/modules/designbuild/designbuild.lien.js';
import { PREMISES_STATUS, SIZE_RULES } from '../src/modules/designbuild/designbuild.constants.js';
import { buildDetailsSchema, designDetailsSchema } from '../src/modules/designbuild/designbuild.schema.js';
import { LEAD_STEPS } from '../src/modules/leads/leads.constants.js';
import { journeyOf, type JourneyFacts } from '../src/modules/leads/leads.parcours.js';
import { callbackBy, durationText, hoursText, promiseVars } from '../src/modules/leads/leads.promesse.js';
import { assignLead, changeStage } from '../src/modules/leads/leads.service.js';
import { loanDuration } from '../src/modules/leads/leads.suivi.js';
import { SETTINGS } from '../src/modules/settings/settings.service.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { acceptPros, agent, flushOutbox, registeredAgent, resetDb, staffAgent } from './helpers.js';
import { during } from './simultane.js';

/** Suivi unique d'une demande, délai de rappel promis, mesures facultatives sans local, gestes simultanés (27/12/2026). */
beforeEach(async () => {
  await resetDb();
  await db.delete(contentEntries);
  await refreshContentCache(db, true);
});

type Ag = Awaited<ReturnType<typeof registeredAgent>>;
type Step = { key: string; state: string; at: string | null; names: string[]; label: string; description: string };
const idOf = async (email: string) => (await db.select().from(users).where(eq(users.email, email)))[0]!.id;
const patch = (ag: Ag, url: string, body: object) => ag.a.patch(url).set('X-CSRF-Token', ag.csrf).send(body);
const put = (ag: Ag, url: string, body: object) => ag.a.put(url).set('X-CSRF-Token', ag.csrf).send(body);
const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string }) => e.code);
const HOURS = SETTINGS['leads.responseHours'].default;

describe('suite d’une demande, calculée', () => {
  const d = (h: number) => new Date(Date.UTC(2027, 1, 1, h));
  const base: JourneyFacts = { createdAt: d(8), firstContactAt: null, closedAt: null, callbackBy: d(10), teamActs: [], pending: [], consents: [], sent: [], forwards: [], offerAt: null, request: null };
  const etat = (f: Partial<JourneyFacts>) => {
    const j = journeyOf({ ...base, ...f });
    return [j.step, j.steps.map((s) => `${s.key}:${s.state}`).join(' ')];
  };
  const pro = { name: 'Atelier A', organizationId: 'a', at: d(9), declined: false, quotedAt: null, chosen: false };
  const accord = { name: 'Atelier A', organizationId: 'a', grantedAt: d(11), withdrawnAt: null };

  it('chaque étape faite vient d’un évènement ; le reste est « à venir »', () => {
    expect(etat({})).toEqual(['received', 'received:done in_progress:next consent_requested:next transferred:next answered:next closed:next']);
    expect(etat({ firstContactAt: d(9) })[0]).toBe('in_progress');
    expect(etat({ teamActs: [d(9)], pending: [{ name: 'Banque', at: d(9) }] })).toEqual(['consent_requested', 'received:done in_progress:done consent_requested:waiting transferred:next answered:next closed:next']);
    // Accord donné, rien d'envoyé : pas « transmise »
    expect(etat({ teamActs: [d(9)], consents: [accord] })[0]).toBe('in_progress');
    expect(etat({ sent: [{ name: 'Banque', at: d(12) }], consents: [accord] })[0]).toBe('transferred');
  });

  it('professionnel : transmis au plus tard de la présentation et de l’accord ; accord retiré avant : jamais transmis', () => {
    const j = journeyOf({ ...base, forwards: [pro], consents: [accord] });
    expect(j.steps.find((s) => s.key === 'transferred')).toMatchObject({ state: 'done', at: d(11), names: ['Atelier A'] });
    expect(journeyOf({ ...base, forwards: [pro] })).toMatchObject({ step: 'received', presentedTo: ['Atelier A'] });
    expect(journeyOf({ ...base, forwards: [{ ...pro, at: d(13) }], consents: [{ ...accord, withdrawnAt: d(12) }] }).step).not.toBe('transferred');
    // Retiré après : ce qui est parti est parti
    expect(journeyOf({ ...base, forwards: [pro], consents: [{ ...accord, withdrawnAt: d(12) }] }).step).toBe('transferred');
    expect(journeyOf({ ...base, forwards: [{ ...pro, organizationId: 'b' }], consents: [accord] }).step).not.toBe('transferred');
  });

  it('close : seulement ce qui a eu lieu, et par qui ; plus d’accord en attente ni de rappel promis', () => {
    expect(etat({ closedAt: d(15), pending: [{ name: 'Banque', at: d(9) }] })).toEqual(['closed', 'received:done closed:done']);
    const j = journeyOf({ ...base, request: { outcome: 'cancelled', at: d(15), byClient: true } });
    expect(j).toMatchObject({ step: 'cancelled', cancelledBy: 'client', callbackBy: null });
    expect(j.steps.at(-1)).toEqual({ key: 'cancelled', state: 'done', at: d(15), names: [] });
    expect(journeyOf({ ...base, request: { outcome: 'completed', at: d(15), byClient: false } })).toMatchObject({ step: 'closed', cancelledBy: null });
  });

  it('rappel promis : tant que personne n’a répondu, pas après une réponse', () => {
    expect(journeyOf(base).callbackBy).toEqual(d(10));
    expect(journeyOf({ ...base, firstContactAt: d(9) }).callbackBy).toBeNull();
    expect(journeyOf({ ...base, forwards: [{ ...pro, quotedAt: d(12) }] })).toMatchObject({ step: 'answered', callbackBy: null });
  });
});

describe('délai de rappel : un seul réglage', () => {
  const t = (key: string, vars?: Record<string, string | number>) => textOf(key, vars);
  it('phrase tirée du réglage : durée, jours réunis, jours fériés', () => {
    expect([durationText(120), durationText(90), durationText(45)]).toEqual(['2 h', '1 h 30', '45 min']);
    expect(promiseVars(HOURS, t)).toEqual({ rappel: 'sous 2 h (7 j/7 de 9 h à 19 h, hors jours fériés)', rappel_court: 'sous 2 h' });
    expect(hoursText({ days: { '1': [9, 18], '2': [9, 18], '3': [9, 18], '4': [9, 18], '5': [9, 18], '6': [9, 13] }, holidays: [] }, t)).toBe('du lundi au vendredi de 9 h à 18 h, samedi de 9 h à 13 h');
    expect(hoursText({ days: { '1': [9.5, 12], '4': [9.5, 12] }, holidays: [] }, t)).toBe('lundi, jeudi de 9 h 30 à 12 h');
  });

  it('date limite comptée dans les horaires : le soir passe au lendemain', () => {
    const local = (d: Date) => new Intl.DateTimeFormat('fr-FR', { timeZone: HOURS.timeZone, dateStyle: 'short', timeStyle: 'short' }).format(d);
    // Calcul au fuseau du Maroc, quel que soit son décalage
    const a = (ymd: string, h: number) => {
      const guess = new Date(`${ymd}T${String(h).padStart(2, '0')}:00:00Z`);
      const shown = Number(new Intl.DateTimeFormat('en-GB', { timeZone: HOURS.timeZone, hour: '2-digit', hourCycle: 'h23' }).format(guess));
      return new Date(guess.getTime() - (shown - h) * 3600_000);
    };
    expect(local(callbackBy(a('2027-02-01', 10), HOURS))).toBe('01/02/2027 12:00');
    expect(local(callbackBy(a('2027-02-01', 18), HOURS))).toBe('02/02/2027 10:00');
    expect(local(callbackBy(a('2027-02-01', 22), HOURS))).toBe('02/02/2027 11:00');
    // Jour férié sauté (1er mai)
    expect(local(callbackBy(a('2027-04-30', 20), HOURS))).toBe('02/05/2027 11:00');
  });

  it('un changement du réglage change tous les textes, les pages et la date donnée ; un texte réécrit par l’équipe reste', async () => {
    const boss = await staffAgent('boss@wisal.ma', 'super_admin');
    const lire = async () => (await (await agent()).get('/api/content/dictionary')).body.texts as Record<string, string>;
    const avant = await lire();
    expect(Object.entries(avant).filter(([, v]) => /ouvrée|2 heures/.test(v) && !/24/.test(v))).toEqual([]);
    expect(Object.entries(avant).filter(([, v]) => v.includes('{rappel'))).toEqual([]);
    expect(avant['espace.demandes.chaque_demande_est_suivie_par_un']).toBe('Chaque demande est suivie par un conseiller Wisal, qui vous rappelle sous 2 h (7 j/7 de 9 h à 19 h, hors jours fériés).');
    await put(boss, '/api/admin/dictionary/entries/site.immo.l_equipe_wisal_a_recu_votre_demande', { value: { fr: 'Bien reçu, à tout de suite.' } }).expect(200);
    await db.insert(cmsPages).values({ type: 'page', slug: 'essai-rappel', title: 'Essai', status: 'published', publishedAt: new Date(), blocks: [{ type: 'cta', title: 'Réponse {rappel_court}', items: [{ text: 'Rappel {rappel}.' }] }] } as typeof cmsPages.$inferInsert);

    await put(boss, '/api/admin/settings/leads.responseHours', { value: { ...HOURS, days: { '1': [9, 18], '2': [9, 18], '3': [9, 18], '4': [9, 18], '5': [9, 18] }, holidays: [], targetMinutes: 240 } }).expect(200);
    const apres = await lire();
    const phrase = 'sous 4 h (du lundi au vendredi de 9 h à 18 h)';
    for (const cle of ['espace.demandes.chaque_demande_est_suivie_par_un', 'site.financement.gratuit_et_sans_engagement_un_conseiller', 'form.projet.ensuite_rappel', 'site.equipement.un_conseiller_wisal_vous_recontacte_sous']) expect(apres[cle], cle).toContain(phrase);
    expect(apres['site.immo.l_equipe_wisal_a_recu_votre_demande']).toBe('Bien reçu, à tout de suite.');
    expect((await (await agent()).get('/api/cms/pages/page/essai-rappel')).body.blocks).toEqual([{ type: 'cta', title: 'Réponse sous 4 h', items: [{ text: `Rappel ${phrase}.` }] }]);
    // L'équipe voit la variable, pas la phrase calculée : elle peut la garder dans son texte
    expect((await boss.get('/api/admin/dictionary/entries/espace.demandes.chaque_demande_est_suivie_par_un')).body).toMatchObject({ value: { fr: expect.stringContaining('{rappel}') }, help: expect.stringContaining('Paramètres') });
  });

  it('même date limite à l’envoi, dans l’e-mail, l’espace et la fiche ; plus rien après la première réponse', async () => {
    const karim = await staffAgent('karim@wisal.ma', 'sales');
    const dr = await registeredAgent();
    const r = (await dr.post('/api/leads', { rubric: 'immo', type: 'demande_rappel', message: 'Un local.' }).expect(201)).body;
    const url = `/api/admin/crm/leads/${r.id}`;
    const vue = (await dr.get(`/api/leads/mine/${r.id}`)).body;
    expect(new Date(r.callbackBy).getTime()).toBeGreaterThan(Date.now());
    expect([vue.journey.callbackBy, (await dr.get('/api/leads/mine')).body.items[0].callbackBy, (await karim.get(url)).body.journey.callbackBy]).toEqual([r.callbackBy, r.callbackBy, r.callbackBy]);
    await flushOutbox();
    expect(devOutbox.find((m) => m.tag === 'lead_ack')!.text).toMatch(/vous rappelle avant le \S+ \d+ \S+ à \d{2}:\d{2}/);
    await karim.post(`${url}/activities`, { type: 'call', body: 'Vu ensemble.' }).expect(201);
    expect((await dr.get(`/api/leads/mine/${r.id}`)).body.journey).toMatchObject({ step: 'in_progress', callbackBy: null });
  });

  it('piège à robots : la réponse a la même forme qu’un vrai envoi', async () => {
    const corps = { rubric: 'design', city: 'Rabat', details: { timeline: 'later', premises: 'searching' }, name: 'Yasmine Alaoui', email: 'y@example.ma', phone: '0612345678' };
    const vrai = await (await agent()).post('/api/projects', corps).expect(201);
    const robot = await (await agent()).post('/api/projects', { ...corps, email: 'r@example.ma', website: 'http://spam' }).expect(202);
    expect(Object.keys(robot.body).sort()).toEqual(Object.keys(vrai.body).sort());
  });
});

describe('table unique des étapes', () => {
  it('libellés changés par l’équipe avant l’ajout de nouvelles étapes : gardés, les nouvelles prennent leur place', async () => {
    const vieux = { received: 'Bien arrivée', in_progress: 'En cours', answered: 'Offre envoyée', transferred: 'Transmise au partenaire', closed: 'Finie' };
    await db.insert(contentEntries).values({ key: 'statut.demande', value: { items: Object.entries(vieux).map(([value, fr]) => ({ value, label: { fr } })) } });
    await refreshContentCache(db, true);
    const liste = (await (await agent()).get('/api/content/dictionary')).body.lists['statut.demande'] as { value: string; label: string }[];
    expect(liste.map((i) => i.value)).toEqual(['received', 'in_progress', 'consent_requested', 'answered', 'transferred', 'closed', 'cancelled']);
    expect(liste.find((i) => i.value === 'received')!.label).toBe('Bien arrivée');
    expect(liste.find((i) => i.value === 'cancelled')!.label).toBe(LEAD_STEPS.cancelled[0]);
    const dr = await registeredAgent();
    await dr.post('/api/leads', { rubric: 'immo', type: 'demande_rappel', message: 'Un local.' }).expect(201);
    expect((await dr.get('/api/leads/mine')).body.items[0]).toMatchObject({ step: 'received', stepLabel: 'Bien arrivée', status: 'received' });
  });
});

async function pro(email: string, name: string) {
  const p = await registeredAgent({ email });
  const r = await p.post('/api/pros/me/profiles', { organizationName: name, rubrics: ['design'], headline: 'Spécialiste des cabinets dentaires', services: ['space_planning'], cities: ['Casablanca'] });
  await db.update(proProfiles).set({ status: 'published', publishedAt: new Date() }).where(eq(proProfiles.id, r.body.id));
  await flushOutbox();
  return { ...p, id: r.body.id as string, uid: await idOf(email) };
}

/** Demande d'aménagement sans local, présentée à un professionnel. */
async function scene() {
  const a = await pro('a@example.ma', 'Atelier A');
  const karim = await staffAgent('karim@wisal.ma', 'sales');
  const dr = await registeredAgent({ email: 'dr@example.ma' });
  await dr.post('/api/projects', { rubric: 'design', city: 'Casablanca', message: 'Un premier cabinet.', details: { timeline: 'later', premises: 'searching' } }).expect(201);
  const [request] = await db.select().from(projectRequests);
  const [lead] = await db.select().from(leads);
  const present = () => karim.post(`/api/admin/designbuild/projects/${request!.id}/forward`, { profileIds: [a.id] });
  const suite = async () => {
    const client = (await dr.get(`/api/projects/mine/${request!.id}`)).body.journey;
    // Le client et l'équipe lisent la même chose, mot pour mot
    expect((await karim.get(`/api/admin/crm/leads/${lead!.id}`)).body.journey).toEqual(client);
    expect((await dr.get(`/api/leads/mine/${lead!.id}`)).body.journey).toEqual(client);
    expect((await dr.get('/api/projects/mine')).body.items[0].step).toBe(client.step);
    return client as { step: string; steps: Step[]; presentedTo: string[]; retained: string | null; cancelledBy: string | null };
  };
  return { a, karim, dr, id: request!.id, leadId: lead!.id, present, suite };
}

describe('le client et l’équipe voient la même vérité', () => {
  it('du dépôt à la réponse : présentée sans coordonnées, accord attendu, transmise à un nom, réponse, clôture', async () => {
    const s = await scene();
    expect((await s.suite()).step).toBe('received');
    await s.present().expect(201);
    let j = await s.suite();
    expect(j).toMatchObject({ step: 'consent_requested', presentedTo: ['Atelier A'] });
    expect(j.steps.find((x) => x.key === 'consent_requested')).toMatchObject({ state: 'waiting', names: ['Atelier A'], label: 'Accord demandé' });
    expect((await s.dr.get(`/api/projects/mine/${s.id}`)).body.timeline.at(-1).note).toBe('Votre projet a été présenté à un professionnel. Il ne voit vos coordonnées qu’avec votre accord.');
    await acceptPros(s.id);
    j = await s.suite();
    expect(j.steps.find((x) => x.key === 'transferred')).toMatchObject({ state: 'done', names: ['Atelier A'] });
    const [f] = await db.select().from(projectForwards);
    await s.a.post(`/api/pros/me/requests/${f!.id}/quote`, { message: 'Devis complet, plans et suivi.', amountMad: 280000 }).expect(201);
    expect((await s.suite()).step).toBe('answered');
    await s.dr.post(`/api/projects/mine/${s.id}/choose`, { forwardId: f!.id }).expect(200);
    expect((await s.suite()).retained).toBe('Atelier A');
    await s.karim.post(`/api/admin/crm/leads/${s.leadId}/stage`, { stage: 'won' }).expect(200);
    j = await s.suite();
    expect([j.step, j.steps.at(-1)!.label, j.steps.every((x) => x.state === 'done')]).toEqual(['closed', 'Clôturée', true]);
  });

  it('partenaire désactivé après la demande d’accord : plus rien n’est attendu du client', async () => {
    const s = await scene();
    await s.present().expect(201);
    await db.update(partners).set({ active: false });
    expect((await s.suite()).step).toBe('in_progress');
  });

  it('annulée par le client ; note interne et attribution ne sont pas une prise en charge', async () => {
    const s = await scene();
    await s.karim.post(`/api/admin/crm/leads/${s.leadId}/activities`, { type: 'note', body: 'À relire.' }).expect(201);
    await s.karim.post(`/api/admin/crm/leads/${s.leadId}/assign`, { assigneeId: s.karim.id }).expect(200);
    expect((await s.suite()).step).toBe('received');
    await s.dr.post(`/api/projects/mine/${s.id}/cancel`, {}).expect(204);
    expect(await s.suite()).toMatchObject({ step: 'cancelled', cancelledBy: 'client' });
  });
});

describe('surface et fauteuils sans local (UX-030)', () => {
  const corps = { timeline: 'later', services: [], trades: ['painting'] };
  const erreurs = (schema: typeof designDetailsSchema | typeof buildDetailsSchema, v: object) => {
    const r = schema.safeParse(v);
    return r.success ? [] : r.error.issues.map((i) => i.path.join('.')).sort();
  };
  it('facultatifs pendant la recherche, demandés dès que le local est choisi', () => {
    const { trades: _t, ...design } = corps;
    const { services: _s, ...build } = corps;
    for (const premises of Object.keys(PREMISES_STATUS)) {
      const libre = (SIZE_RULES.unknownPremises as readonly string[]).includes(premises);
      expect(erreurs(designDetailsSchema, { ...design, premises }), premises).toEqual(libre ? [] : ['chairs', 'surfaceM2']);
      expect(erreurs(buildDetailsSchema, { ...build, premises }), premises).toEqual(libre ? [] : ['surfaceM2']);
    }
    // Une valeur donnée est toujours vérifiée
    expect(erreurs(designDetailsSchema, { ...design, premises: 'searching', surfaceM2: 3, chairs: 0 })).toEqual(['chairs', 'surfaceM2']);
  });

  it('la règle est donnée au site ; une demande sans mesures se lit partout', async () => {
    expect((await (await agent()).get('/api/pros/meta')).body.sizeRules).toEqual({ unknownPremises: ['searching'], required: { design: ['surfaceM2', 'chairs'], build: ['surfaceM2'] } });
    const s = await scene();
    await s.present().expect(201);
    const [f] = await db.select().from(projectForwards);
    expect((await s.a.get(`/api/pros/me/requests/${f!.id}`).expect(200)).body.details).toEqual({ timeline: 'later', premises: 'searching', services: [], needsRadiology: false });
    await s.a.get('/api/pros/me/requests').expect(200);
    await s.karim.get(`/api/admin/designbuild/projects/${s.id}`).expect(200);
    await s.karim.get('/api/admin/crm/leads').expect(200);
    const refus = await s.dr.post('/api/projects', { rubric: 'design', city: 'Rabat', details: { timeline: 'later', premises: 'found_elsewhere' } }).expect(400);
    expect(refus.body.details.map((i: { path: string[] }) => i.path.at(-1)).sort()).toEqual(['chairs', 'surfaceM2']);
  });
});

it('durée d’un financement : en années, les mois en complément', () => {
  expect([6, 12, 18, 84].map(loanDuration)).toEqual(['6 mois', '1 an (12 mois)', '1 an 6 mois (18 mois)', '7 ans (84 mois)']);
});

describe('deux personnes sur le même dossier', () => {
  async function dossier() {
    const karim = await staffAgent('karim@wisal.ma', 'sales');
    const nadia = await staffAgent('nadia@wisal.ma', 'sales');
    const dr = await registeredAgent();
    const { id } = (await dr.post('/api/leads', { rubric: 'immo', type: 'demande_rappel', message: 'Un local.' }).expect(201)).body;
    const url = `/api/admin/crm/leads/${id}`;
    const etat = async () => (await db.select().from(leads).where(eq(leads.id, id)))[0]!;
    const evenements = async (type: 'assigned' | 'stage_changed' | 'note') => db.select().from(leadEvents).where(and(eq(leadEvents.leadId, id), eq(leadEvents.type, type)));
    return { karim, nadia, dr, id: id as string, url, etat, evenements };
  }

  it('attribution au même instant : une seule passe, l’autre personne l’apprend ; un seul avis, un seul droit', async () => {
    const d = await dossier();
    const prendre = (qui: string, par: string) => assignLead(db, { leadId: d.id, assigneeId: qui, seenAssigneeId: null, actorId: par });
    const r = await Promise.all([code(prendre(d.nadia.id, d.karim.id)), code(prendre(d.karim.id, d.nadia.id))]);
    expect(r.sort()).toEqual(['ASSIGNEE_CHANGED', 'ok']);
    const { assigneeId } = await d.etat();
    expect(await d.evenements('assigned')).toHaveLength(1);
    expect((await db.select().from(notifications).where(eq(notifications.type, 'lead.assigned'))).map((n) => n.userId)).toEqual([assigneeId]);
    expect((await db.select().from(outbox)).filter((o) => JSON.stringify(o).includes('"assignee"'))).toHaveLength(1);
    // Écran à jour, ou ancien admin qui n'envoie pas ce qu'il a vu : accepté
    await d.karim.post(`${d.url}/assign`, { assigneeId: null, seenAssigneeId: assigneeId }).expect(200);
    await d.karim.post(`${d.url}/assign`, { assigneeId: d.nadia.id }).expect(200);
    expect((await d.karim.post(`${d.url}/assign`, { assigneeId: d.karim.id, seenAssigneeId: null }).expect(409)).body.code).toBe('ASSIGNEE_CHANGED');
  });

  it('même attribution envoyée deux fois au même instant : un seul avis', async () => {
    const d = await dossier();
    const une = () => assignLead(db, { leadId: d.id, assigneeId: d.nadia.id, seenAssigneeId: null, actorId: d.karim.id });
    expect(await Promise.all([code(une()), code(une())])).toEqual(['ok', 'ok']);
    expect(await d.evenements('assigned')).toHaveLength(1);
    expect(await db.select().from(notifications).where(eq(notifications.type, 'lead.assigned'))).toHaveLength(1);
  });

  it('rappel changé par quelqu’un d’autre : refusé et nommé, le premier reste ; le retirer aussi', async () => {
    const d = await dossier();
    const at = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
    const [un, deux] = [at(24), at(48)];
    const r = await Promise.all([patch(d.karim, `${d.url}/follow-up`, { at: un, seenAt: null }), patch(d.nadia, `${d.url}/follow-up`, { at: deux, seenAt: null })]);
    expect(r.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(r.find((x) => x.status === 409)!.body.code).toBe('FOLLOW_UP_CHANGED');
    const garde = (await d.etat()).followUpAt!.toISOString();
    expect(garde).toBe(r[0].status === 200 ? un : deux);
    expect((await patch(d.karim, `${d.url}/follow-up`, { at: null, seenAt: at(1) })).status).toBe(409);
    await patch(d.karim, `${d.url}/follow-up`, { at: null, seenAt: garde }).expect(200);
  });

  it('demande retirée à la personne pendant qu’elle déplace la carte : refusé', async () => {
    const d = await dossier();
    const junior = await staffAgent('junior@wisal.ma', 'staff');
    await d.karim.post(`${d.url}/assign`, { assigneeId: junior.id }).expect(200);
    const geste = () => code(changeStage(db, { leadId: d.id, stage: 'contacted', actorId: junior.id, assignedOnly: true }));
    expect(await during((tx) => tx.update(leads).set({ assigneeId: d.nadia.id }).where(eq(leads.id, d.id)), geste)).toBe('FORBIDDEN');
    expect(await d.evenements('stage_changed')).toHaveLength(0);
  });

  it('double clôture : un seul passage, une seule ligne', async () => {
    const d = await dossier();
    const clore = () => code(changeStage(db, { leadId: d.id, stage: 'lost', seenStage: 'new', lostReason: 'other', actorId: d.karim.id }));
    expect(await Promise.all([clore(), clore()])).toEqual(['ok', 'ok']);
    expect(await d.evenements('stage_changed')).toHaveLength(1);
    const autre = code(changeStage(db, { leadId: d.id, stage: 'won', seenStage: 'new', actorId: d.nadia.id }));
    expect(await autre).toBe('STAGE_CHANGED');
  });

  it('double réouverture d’une demande d’aménagement : le client et le professionnel sont prévenus une fois', async () => {
    const s = await scene();
    await s.present().expect(201);
    await s.karim.post(`/api/admin/crm/leads/${s.leadId}/stage`, { stage: 'lost', lostReason: 'other' }).expect(200);
    // Fiche relancée pour l'équipe, demande du client encore close
    await db.update(leads).set({ closedAt: null, stageId: (await db.query.leadStages.findFirst({ where: (t, { eq: e }) => e(t.key, 'contacted') }))!.id });
    const rouvrir = () => code(reopenRequest(db, { leadId: s.leadId, actorId: s.karim.id }));
    expect(await Promise.all([rouvrir(), rouvrir()])).toEqual(['ok', 'ok']);
    const drId = await idOf('dr@example.ma');
    const avis = await db.select().from(notifications);
    expect(avis.filter((n) => n.userId === drId && n.title === 'Votre demande est rouverte')).toHaveLength(1);
    expect(avis.filter((n) => n.userId === s.a.uid && n.type === 'project.reopened')).toHaveLength(1);
    expect((await db.select().from(leadEvents)).filter((e) => (e.meta as { kind?: string } | null)?.kind === 'project_reopened')).toHaveLength(1);
  });
});
