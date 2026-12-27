import { and, asc, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { auditLogs, cabinetProjects, leadConsents, leadEvents, leads, leadStages, notifications, projectEvents, projectForwards, projectRequests, proProfiles, staffNotifications, users } from '../src/db/schema.js';
import { cancelMyProject, chooseQuote, recordChoice, setProjectStatus, submitQuote } from '../src/modules/designbuild/designbuild.service.js';
import { changeStage, createLead, recontactLead } from '../src/modules/leads/leads.service.js';
import { runDueFollowUps } from '../src/modules/leads/leads.suivi.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { traiterTache } from '../src/worker.jobs.js';
import { acceptPros, agent, flushOutbox, partnerShare, registeredAgent, resetDb, staffAgent } from './helpers.js';
import { during } from './simultane.js';

/** Suivi des demandes : une seule vérité entre la demande d'aménagement et le CRM, choix d'un devis, rappels, statut public (27/12/2026). */
beforeEach(resetDb);

type Ag = Awaited<ReturnType<typeof registeredAgent>>;
const idOf = async (email: string) => (await db.select().from(users).where(eq(users.email, email)))[0]!.id;
const patch = (ag: Ag, url: string, body: object) => ag.a.patch(url).set('X-CSRF-Token', ag.csrf).send(body);
const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');

async function pro(email: string, name: string) {
  const p = await registeredAgent({ email });
  const r = await p.post('/api/pros/me/profiles', { organizationName: name, rubrics: ['design'], headline: 'Spécialiste des cabinets dentaires', services: ['space_planning'], cities: ['Casablanca'] });
  await db.update(proProfiles).set({ status: 'published', publishedAt: new Date() }).where(eq(proProfiles.id, r.body.id));
  await flushOutbox();
  return { ...p, id: r.body.id as string, uid: await idOf(email) };
}

/** Demande transmise à deux professionnels, confiée à Karim (sauf `owner: false`). */
async function scene(owner = true, compte = true) {
  const a = await pro('a@example.ma', 'Atelier A');
  const b = await pro('b@example.ma', 'Atelier B');
  const karim = await staffAgent('karim@wisal.ma', 'sales');
  const dr = await registeredAgent({ email: 'dr@example.ma' });
  const drId = await idOf('dr@example.ma');
  const corps = { rubric: 'design', city: 'Casablanca', message: 'Deux fauteuils.', details: { surfaceM2: 110, chairs: 2, timeline: 'within_3_months', premises: 'found_elsewhere', services: ['space_planning'] } };
  // Sans compte : l'identifiant rendu au visiteur est lu en base
  await (compte ? dr.post('/api/projects', corps) : (await agent()).post('/api/projects', { ...corps, name: 'Yasmine Alaoui', email: 'visiteuse@example.ma', phone: '0612345678' })).expect(201);
  const id = (await db.select().from(projectRequests))[0]!.id;
  if (compte) await dr.a.post(`/api/projects/mine/${id}/documents`).set('X-CSRF-Token', dr.csrf).attach('file', pdf, 'plan.pdf').expect(201);
  if (owner) await db.update(leads).set({ assigneeId: karim.id });
  await karim.post(`/api/admin/designbuild/projects/${id}/forward`, { profileIds: [a.id, b.id] }).expect(201);
  const forward = async (p: { id: string }) => (await db.select().from(projectForwards).where(eq(projectForwards.profileId, p.id)))[0]!.id;
  const [fa, fb] = [await forward(a), await forward(b)];
  const leadId = (await db.select().from(leads))[0]!.id;
  const quote = (p: Ag, f: string, amountMad = 280000) => p.post(`/api/pros/me/requests/${f}/quote`, { message: 'Devis complet, plans et suivi.', amountMad, delayWeeks: 10 });
  const etat = async () => {
    const [r] = await db.select({ projet: projectRequests.status, etape: leadStages.key, clos: leads.closedAt }).from(projectRequests).innerJoin(leads, eq(leads.id, projectRequests.leadId)).innerJoin(leadStages, eq(leadStages.id, leads.stageId));
    return [r!.projet, r!.etape, Boolean(r!.clos)];
  };
  const stage = (s: string, over = {}) => karim.post(`/api/admin/crm/leads/${leadId}/stage`, { stage: s, ...over });
  const status = (s: string, over = {}) => karim.post(`/api/admin/designbuild/projects/${id}/status`, { status: s, ...over });
  const avis = async (userId: string, type: string) => db.select().from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.type, type)));
  const fiche = async (ag: Ag = karim) => (await ag.get(`/api/admin/crm/leads/${leadId}`).expect(200)).body;
  return { a, b, fa, fb, karim, dr, drId, id, leadId, quote, etat, stage, status, avis, fiche };
}

describe('choix d’un devis', () => {
  it('retenu : en cours, professionnel et responsable prévenus, coordonnées toujours fermées ; le praticien peut changer d’avis', async () => {
    const s = await scene();
    const choose = (forwardId: string, ag: Ag = s.dr) => ag.post(`/api/projects/mine/${s.id}/choose`, { forwardId });
    expect((await choose(s.fa)).body.code).toBe('NO_QUOTE');
    await s.quote(s.a, s.fa).expect(201);
    await s.quote(s.b, s.fb, 300000).expect(201);
    expect((await choose(s.fa, s.b)).status).toBe(404);

    const r = await choose(s.fa).expect(200);
    expect(r.body.status).toBe('in_progress');
    expect(r.body.quotes.map((q: { forwardId: string; chosen: boolean }) => [q.forwardId, q.chosen])).toEqual([[s.fa, true], [s.fb, false]]);
    expect(r.body.quotes[0]).not.toHaveProperty('declineReason');
    expect(r.body.timeline.at(-1).note).toBe('Proposition retenue : Atelier A.');
    expect((await s.a.get(`/api/pros/me/requests/${s.fa}`)).body.contact).toBeNull();
    expect(await s.avis(s.a.uid, 'project.quote_chosen')).toHaveLength(1);
    expect((await s.avis(s.karim.id, 'project.quote_chosen'))[0]!.body).toBe('Le praticien retient Atelier A (280 000 MAD).');

    // Même choix envoyé deux fois : rien de plus
    await choose(s.fa).expect(200);
    expect(await s.avis(s.a.uid, 'project.quote_chosen')).toHaveLength(1);
    await choose(s.fb).expect(200);
    expect(await s.avis(s.a.uid, 'project.quote_unchosen')).toHaveLength(1);
    expect(await s.avis(s.b.uid, 'project.quote_chosen')).toHaveLength(1);

    await s.status('completed').expect(204);
    expect((await choose(s.fa)).body.code).toBe('CLOSED');
  });

  it('fiche suspendue : ce professionnel ne peut plus être retenu', async () => {
    const s = await scene();
    await s.quote(s.a, s.fa).expect(201);
    await db.update(proProfiles).set({ status: 'suspended' }).where(eq(proProfiles.id, s.a.id));
    await expect(chooseQuote(db, s.drId, s.id, s.fa)).rejects.toMatchObject({ code: 'PRO_UNAVAILABLE' });
  });
});

describe('choix d’un client sans compte, enregistré par l’équipe', () => {
  it('mêmes effets que son propre choix, au nom du membre de l’équipe ; coordonnées fermées, aucun accord', async () => {
    const s = await scene(true, false);
    const url = `/api/admin/crm/leads/${s.leadId}/project-choice`;
    const nadia = await staffAgent('nadia@wisal.ma', 'sales');
    const noter = (forwardId: string, over = {}, ag: Ag = nadia) => ag.post(url, { forwardId, note: 'Dit au téléphone ce matin.', ...over });
    expect((await noter(s.fa)).body.code).toBe('NO_QUOTE');
    await s.quote(s.a, s.fa).expect(201);
    await s.quote(s.b, s.fb).expect(201);
    expect((await noter(s.fa, { note: ' ' })).status).toBe(400);
    expect((await noter(s.fa, { note: undefined })).status).toBe(400);
    expect((await noter(s.fa, {}, await staffAgent('junior@wisal.ma', 'staff'))).status).toBe(403);
    expect((await noter(s.fa, {}, s.dr)).status).toBe(403);

    const r = await noter(s.fa).expect(200);
    expect(r.body).toMatchObject({ status: 'in_progress', quotes: [{ forwardId: s.fa, chosen: true }, { forwardId: s.fb, chosen: false }] });
    expect(await s.etat()).toEqual(['in_progress', 'offer', false]);
    await noter(s.fa).expect(200);
    expect(await s.avis(s.a.uid, 'project.quote_chosen')).toHaveLength(1);
    expect(await s.avis(s.karim.id, 'project.quote_chosen')).toHaveLength(1);
    const choix = (await s.fiche()).events.filter((e: { meta: { kind?: string } | null }) => e.meta?.kind === 'quote_chosen');
    expect(choix).toEqual([expect.objectContaining({ actorId: nadia.id, actorKind: 'team', body: 'Choix du praticien enregistré par l’équipe : Atelier A, 280 000 MAD.\nDit au téléphone ce matin.' })]);
    expect((await db.select().from(auditLogs).where(eq(auditLogs.action, 'project.choice_recorded'))).map((a) => [a.actorId, a.targetId])).toEqual([[nadia.id, s.id]]);
    expect((await s.a.get(`/api/pros/me/requests/${s.fa}`)).body.contact).toBeNull();
    expect(await db.select().from(leadConsents)).toEqual([]);

    // Le client change d'avis : l'ancien choix est prévenu ; enregistré par le responsable, il ne se prévient pas lui-même
    await noter(s.fb, {}, s.karim).expect(200);
    expect(await s.avis(s.a.uid, 'project.quote_unchosen')).toHaveLength(1);
    expect(await s.avis(s.karim.id, 'project.quote_chosen')).toHaveLength(1);
    await s.stage('lost', { lostReason: 'other' }).expect(200);
    expect((await noter(s.fa)).body.code).toBe('CLOSED');
  });

  it('client avec un compte actif : refusé, même s’il s’inscrit pendant l’enregistrement', async () => {
    const s = await scene();
    await s.quote(s.a, s.fa).expect(201);
    const note = { leadId: s.leadId, forwardId: s.fa, note: 'Dit au téléphone.', actorId: s.karim.id };
    await expect(recordChoice(db, note)).rejects.toMatchObject({ code: 'CLIENT_HAS_ACCOUNT' });
    await db.update(leads).set({ requesterId: null, guestName: 'Y', guestEmail: 'dr@example.ma', guestPhone: '+212612345678' });
    expect(await during((tx) => tx.update(leads).set({ requesterId: s.drId }), () => recordChoice(db, note).then(() => 'ok', (e: { code?: string }) => e.code))).toBe('CLIENT_HAS_ACCOUNT');
    expect((await db.select().from(projectRequests))[0]!.chosenForwardId).toBeNull();
  });

  it('clôture en même temps : le choix est refusé ; demande sans projet : introuvable', async () => {
    const s = await scene(true, false);
    await s.quote(s.a, s.fa).expect(201);
    const note = { leadId: s.leadId, forwardId: s.fa, note: 'Dit au téléphone.', actorId: s.karim.id };
    expect(await during((tx) => changeStage(tx as never, { leadId: s.leadId, stage: 'lost', lostReason: 'budget', actorId: s.karim.id }), () => recordChoice(db, note).then(() => 'ok', (e: { code?: string }) => e.code))).toBe('CLOSED');
    expect(await s.etat()).toEqual(['cancelled', 'lost', true]);
    const l = await createLead(db, { name: 'V', email: 'v@example.ma', phone: '+212611223344' }, { rubric: 'immo', type: 'contact_annonce', message: 'x', data: {}, source: {}, partnerConsent: false } as never);
    await expect(recordChoice(db, { ...note, leadId: l.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('une seule vérité entre la demande et le CRM', () => {
  it('premier devis : étape « Devis / offre », sans jamais faire reculer une demande plus avancée', async () => {
    const s = await scene();
    await s.quote(s.a, s.fa).expect(201);
    expect(await s.etat()).toEqual(['quoted', 'offer', false]);
    await s.karim.post('/api/admin/crm/config/stages', { key: 'signature', label: 'Signature', position: 60 }).expect(200);
    await s.stage('signature').expect(200);
    await s.quote(s.b, s.fb).expect(201);
    expect(await s.etat()).toEqual(['quoted', 'signature', false]);
  });

  it('close depuis la demande : le CRM suit, avec un motif obligatoire que le praticien ne voit pas', async () => {
    const s = await scene();
    expect((await s.status('cancelled')).body.code).toBe('LOST_REASON_REQUIRED');
    expect((await s.status('cancelled', { lostReason: 'inconnu' })).body.code).toBe('UNKNOWN_LOST_REASON');
    expect(await s.etat()).toEqual(['forwarded', 'new', false]);
    await s.status('cancelled', { lostReason: 'not_serious' }).expect(204);
    expect(await s.etat()).toEqual(['cancelled', 'lost', true]);
    expect((await s.fiche()).events.at(-1)).toMatchObject({ type: 'stage_changed', actorKind: 'team', meta: { stage: 'lost', lostReason: 'not_serious' } });
    expect((await s.karim.get(`/api/admin/designbuild/projects/${s.id}`)).body.lostReason).toEqual({ key: 'not_serious', label: 'Pas sérieux' });
    expect(JSON.stringify((await s.dr.get(`/api/projects/mine/${s.id}`)).body)).not.toMatch(/not_serious|Pas sérieux/);
  });

  it('close depuis le CRM : la demande suit, praticien et professionnels prévenus ; rouverte, elle reprend où elle en était', async () => {
    const s = await scene();
    await s.quote(s.a, s.fa).expect(201);
    await s.stage('lost', { lostReason: 'budget', note: 'Trop cher pour lui' }).expect(200);
    expect(await s.etat()).toEqual(['cancelled', 'lost', true]);
    expect(await s.avis(s.a.uid, 'project.cancelled')).toHaveLength(1);
    const mine = (await s.dr.get(`/api/projects/mine/${s.id}`)).body;
    expect(mine.timeline.at(-1)).toMatchObject({ type: 'cancelled', note: 'Demande clôturée par l’équipe Wisal.' });
    expect(JSON.stringify(mine)).not.toContain('Trop cher');

    expect((await s.stage('won')).body.code).toBe('ALREADY_CLOSED');
    await s.stage('qualified').expect(200);
    expect(await s.etat()).toEqual(['quoted', 'qualified', false]);
    await s.stage('won').expect(200);
    expect(await s.etat()).toEqual(['completed', 'won', true]);
  });

  /** Ce que voit chaque professionnel : [coordonnées, message, nombre de pièces]. */
  const vues = (s: Awaited<ReturnType<typeof scene>>) => Promise.all(([[s.a, s.fa], [s.b, s.fb]] as const).map(async ([p, f]) => {
    const { contact, message, documents } = (await p.get(`/api/pros/me/requests/${f}`).expect(200)).body;
    return [contact?.email ?? null, message, documents.length];
  }));
  const OUVERT = ['dr@example.ma', 'Deux fauteuils.', 1];
  const FERME = [null, null, 0];
  const dans91Jours = () => new Date(Date.now() + 91 * 86_400_000);

  it('relance automatique : fiche rouverte pour l’équipe seule ; « Rouvrir » : prévenus, coordonnées au seul professionnel retenu', async () => {
    const s = await scene();
    const rouvrir = (ag: Ag = s.karim) => ag.post(`/api/admin/crm/leads/${s.leadId}/project-reopen`);
    await s.quote(s.a, s.fa).expect(201);
    await s.dr.post(`/api/projects/mine/${s.id}/choose`, { forwardId: s.fa }).expect(200);
    await acceptPros(s.id);
    expect(await vues(s)).toEqual([OUVERT, OUVERT]);
    await s.stage('lost', { lostReason: 'budget' }).expect(200);
    expect(await vues(s)).toEqual([FERME, FERME]);
    const avant = (await db.select().from(notifications)).filter((n) => n.userId !== s.karim.id).length;

    expect(await recontactLead(db, s.leadId, dans91Jours())).toBe(true);
    expect(await s.etat()).toEqual(['cancelled', 'contacted', false]);
    expect(await vues(s)).toEqual([FERME, FERME]);
    expect((await db.select().from(notifications)).filter((n) => n.userId !== s.karim.id)).toHaveLength(avant);
    expect((await s.dr.get('/api/leads/mine')).body.items[0].status).toBe('closed');
    expect((await s.dr.get(`/api/leads/mine/${s.leadId}`)).body.status).toBe('closed');
    const fiche = await s.fiche();
    expect([fiche.clientRequestClosed, fiche.projectRequest.status]).toEqual([true, 'cancelled']);
    expect(fiche.events.find((e: { type: string }) => e.type === 'recontact_due').body).toContain('toujours close');
    expect((await s.avis(s.karim.id, 'lead.recontact'))[0]!.body).toContain('toujours close');
    // Carte déplacée entre deux étapes ouvertes : pas une réouverture
    await s.stage('qualified').expect(200);
    expect(await s.etat()).toEqual(['cancelled', 'qualified', false]);
    // Close : aucun accord nouveau
    const pros = async () => (await s.dr.get(`/api/projects/mine/${s.id}`)).body.professionals as { forwardId: string; consentAt: string | null; consent: { version: string } }[];
    const accepter = async (f: string) => s.dr.post(`/api/projects/mine/${s.id}/professionals/${f}/consent`, { consentVersion: (await pros()).find((x) => x.forwardId === f)!.consent.version });
    expect((await accepter(s.fb)).body.code).toBe('LEAD_CLOSED');

    expect((await rouvrir(s.dr)).status).toBe(403);
    // Deux clics : une seule réouverture
    expect((await Promise.all([rouvrir(), rouvrir()])).map((r) => r.status)).toEqual([200, 200]);
    expect(await s.etat()).toEqual(['in_progress', 'qualified', false]);
    expect((await s.fiche()).clientRequestClosed).toBe(false);
    expect((await s.avis(s.drId, 'project.status')).filter((n) => n.title === 'Votre demande est rouverte')).toHaveLength(1);
    for (const p of [s.a, s.b]) expect(await s.avis(p.uid, 'project.reopened')).toHaveLength(1);
    expect(await vues(s)).toEqual([OUVERT, FERME]);
    expect((await pros()).map((x) => [x.forwardId, Boolean(x.consentAt)])).toEqual([[s.fa, true], [s.fb, false]]);
    // L'équipe n'est pas chargée de prévenir d'un retrait que le praticien n'a pas fait
    expect(await db.select().from(staffNotifications).where(sql`${staffNotifications.payload}->>'kind' = 'consent_withdrawn'`)).toEqual([]);
    await accepter(s.fb).then((r) => expect(r.status).toBe(204));
    expect(await vues(s)).toEqual([OUVERT, OUVERT]);
  });

  it('carte sortie de « Perdu » à la main, aucun professionnel retenu : demande rouverte, coordonnées fermées à tous', async () => {
    const s = await scene();
    await acceptPros(s.id);
    await s.stage('lost', { lostReason: 'budget' }).expect(200);
    await s.stage('qualified').expect(200);
    expect(await s.etat()).toEqual(['forwarded', 'qualified', false]);
    expect(await vues(s)).toEqual([FERME, FERME]);
    expect((await db.select().from(projectForwards)).map((f) => f.contactShared)).toEqual([false, false]);
    expect(await s.avis(s.a.uid, 'project.reopened')).toHaveLength(1);
  });

  it('retenu mais jamais accepté : la réouverture n’ouvre rien ; relancée puis perdue de nouveau : toujours close', async () => {
    const s = await scene();
    await s.quote(s.a, s.fa).expect(201);
    await s.dr.post(`/api/projects/mine/${s.id}/choose`, { forwardId: s.fa }).expect(200);
    await s.stage('lost', { lostReason: 'budget' }).expect(200);
    await recontactLead(db, s.leadId, dans91Jours());
    expect((await s.stage('won')).body.code).toBe('ALREADY_CLOSED');
    await s.stage('lost', { lostReason: 'budget' }).expect(200);
    expect(await s.etat()).toEqual(['cancelled', 'lost', true]);
    await recontactLead(db, s.leadId, dans91Jours());
    await s.karim.post(`/api/admin/crm/leads/${s.leadId}/project-reopen`).expect(200);
    expect(await vues(s)).toEqual([FERME, FERME]);
  });

  it('annulée par le praticien : perdue dans le CRM, sans relance, et personne ne la rouvre à sa place', async () => {
    const s = await scene();
    await patch(s.karim, `/api/admin/crm/leads/${s.leadId}/follow-up`, { at: new Date(Date.now() + 3600_000).toISOString() }).expect(200);
    await s.dr.post(`/api/projects/mine/${s.id}/cancel`).expect(204);
    expect(await s.etat()).toEqual(['cancelled', 'lost', true]);
    expect((await db.select().from(leads))[0]).toMatchObject({ recontactAt: null, followUpAt: null });
    expect((await s.fiche()).events.at(-1)).toMatchObject({ actorKind: 'client', body: 'Le praticien a annulé sa demande.' });
    expect((await s.stage('contacted')).body.code).toBe('CLIENT_CANCELLED');
    // Motif corrigé par l'équipe vers un motif « à relancer » : l'échéance s'efface sans rien rouvrir
    await s.stage('lost', { lostReason: 'budget' }).expect(200);
    expect(await recontactLead(db, s.leadId, new Date(Date.now() + 91 * 86_400_000))).toBe(false);
    expect((await db.select().from(leads))[0]!.recontactAt).toBeNull();
    expect(await s.etat()).toEqual(['cancelled', 'lost', true]);
  });
});

describe('gestes simultanés', () => {
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string }) => e.code);

  it('deux clôtures en même temps, une de chaque côté : la première compte, la seconde est refusée', async () => {
    const s = await scene();
    expect(await during(
      (tx) => changeStage(tx as never, { leadId: s.leadId, stage: 'lost', lostReason: 'budget', actorId: s.karim.id }),
      () => code(setProjectStatus(db, s.karim.id, s.id, 'completed')),
    )).toBe('CLOSED');
    expect(await s.etat()).toEqual(['cancelled', 'lost', true]);
  });

  it('dans l’autre ordre aussi', async () => {
    const s = await scene();
    expect(await during(
      (tx) => setProjectStatus(tx as never, s.karim.id, s.id, 'completed'),
      () => code(changeStage(db, { leadId: s.leadId, stage: 'lost', lostReason: 'budget', actorId: s.karim.id })),
    )).toBe('ALREADY_CLOSED');
    expect(await s.etat()).toEqual(['completed', 'won', true]);
  });

  it('devis pendant une annulation : refusé, la demande reste perdue', async () => {
    const s = await scene();
    expect(await during((tx) => cancelMyProject(tx as never, s.drId, s.id), () => code(submitQuote(db, s.a.uid, s.fa, { message: 'Devis complet.' })))).toBe('CLOSED');
    expect(await s.etat()).toEqual(['cancelled', 'lost', true]);
  });

  it('dix fois de suite, clôture CRM, clôture de la demande, devis et choix ensemble : jamais d’interblocage ni d’états contraires', async () => {
    const s = await scene();
    await s.quote(s.a, s.fa).expect(201);
    for (let i = 0; i < 10; i++) {
      const r = await Promise.all([
        code(changeStage(db, { leadId: s.leadId, stage: 'lost', lostReason: 'budget', actorId: s.karim.id })),
        code(setProjectStatus(db, s.karim.id, s.id, 'completed')),
        code(submitQuote(db, s.b.uid, s.fb, { message: 'Devis complet.' })),
        code(chooseQuote(db, s.drId, s.id, s.fa)),
      ]);
      expect(r.every((c) => ['ok', 'CLOSED', 'ALREADY_CLOSED', 'QUOTE_EXISTS'].includes(String(c))), r.join()).toBe(true);
      expect([['cancelled', 'lost', true], ['completed', 'won', true]]).toContainEqual(await s.etat());
      await s.stage('contacted').expect(200);
    }
  });
});

describe('responsable prévenu, historique lisible', () => {
  it('devis et refus : professionnel, montant et motif, avec leur auteur', async () => {
    const s = await scene();
    await s.quote(s.a, s.fa).expect(201);
    await s.b.post(`/api/pros/me/requests/${s.fb}/decline`, { reason: 'Planning complet' }).expect(204);
    // Envoyé deux fois : une seule réponse
    await s.b.post(`/api/pros/me/requests/${s.fb}/decline`, { reason: 'Encore' }).expect(204);
    expect((await s.avis(s.karim.id, 'project.quote')).map((n) => [n.body, n.link])).toEqual([['Atelier A : 280 000 MAD.', `/crm/leads/${s.leadId}`]]);
    expect((await s.avis(s.karim.id, 'project.declined')).map((n) => n.body)).toEqual(['Atelier B ne donne pas suite. Motif : Planning complet']);
    const events = (await s.fiche()).events.filter((e: { actorKind: string }) => e.actorKind === 'professional' );
    expect(events.map((e: { actorName: string; body: string }) => [e.actorName, e.body])).toEqual(expect.arrayContaining([
      ['Atelier A', 'Devis reçu : Atelier A, 280 000 MAD, délai 10 semaine(s).'],
      ['Atelier B', 'Atelier B ne donne pas suite. Motif : Planning complet'],
    ]));
  });

  it('sans responsable : centre de notifications et destinataires réglés', async () => {
    const s = await scene(false);
    await setSetting(db, 'leads.teamEmails', ['direction@wisal.ma'], s.karim.id);
    devOutbox.length = 0;
    await s.quote(s.a, s.fa).expect(201);
    expect((await db.select().from(staffNotifications).where(sql`${staffNotifications.payload}->>'kind' = 'project.quote'`)).map((n) => n.summary)).toEqual(['Atelier A : 280 000 MAD.']);
    expect(devOutbox.filter((m) => m.tag === 'lead_update').map((m) => m.to)).toEqual(['direction@wisal.ma']);
  });

  it('fiche CRM : devis, transmissions et pièces ; sans droit CRM, ni pièce ni PDF ; projet de cabinet sans budget', async () => {
    const s = await scene();
    await s.a.a.post(`/api/pros/me/requests/${s.fa}/quote`).set('X-CSRF-Token', s.a.csrf).field('message', 'Devis complet, plans et suivi.').field('amountMad', '280000').attach('file', pdf, { filename: 'devis.pdf', contentType: 'application/pdf' }).expect(201);
    await s.b.post(`/api/pros/me/requests/${s.fb}/decline`, { reason: 'Planning complet' }).expect(204);
    await s.dr.post(`/api/projects/mine/${s.id}/choose`, { forwardId: s.fa }).expect(200);
    const [cabinet] = await db.insert(cabinetProjects).values({ ownerId: s.drId, name: 'Mon cabinet', kind: 'creation', city: 'Fès', budgetMad: 900000 }).returning();
    await db.update(leads).set({ cabinetProjectId: cabinet!.id });
    const f = await s.fiche();
    expect(f.projectRequest).toMatchObject({ id: s.id, status: 'in_progress', quotes: [{ proName: 'Atelier A', amountMad: 280000, message: 'Devis complet, plans et suivi.', chosen: true }], documents: [{ filename: 'plan.pdf' }] });
    expect(f.projectRequest.quotes[0].documentId).toBeTruthy();
    expect(f.projectRequest.forwards.map((x: { status: string; declineReason: string | null }) => [x.status, x.declineReason])).toEqual(expect.arrayContaining([['quoted', null], ['declined', 'Planning complet']]));
    expect(f.cabinetProject).toEqual({ id: cabinet!.id, name: 'Mon cabinet', kind: 'creation', city: 'Fès', steps: expect.arrayContaining([{ key: 'preparation', state: 'done' }, { key: 'design', state: 'waiting', inProgress: true }]) });

    const junior = await staffAgent('junior@wisal.ma', 'staff');
    await s.karim.post(`/api/admin/crm/leads/${s.leadId}/assign`, { assigneeId: junior.id }).expect(200);
    await flushOutbox();
    const vu = (await s.fiche(junior)).projectRequest;
    expect([vu.quotes[0].documentId, vu.quotes[0].amountMad, vu.documents]).toEqual([null, 280000, []]);
  });
});

describe('statut montré au praticien', () => {
  it('« Transmise » : seulement quand l’envoi est enregistré, pas quand la carte est déplacée', async () => {
    const karim = await staffAgent('karim@wisal.ma', 'sales');
    const dr = await registeredAgent();
    const { id } = (await dr.post('/api/leads', { rubric: 'equip', type: 'demande_devis', message: 'Un fauteuil.', ...(await partnerShare()) }).expect(201)).body;
    const statut = async () => [(await dr.get('/api/leads/mine')).body.items[0].status, (await dr.get(`/api/leads/mine/${id}`)).body.status];
    await karim.post(`/api/admin/crm/leads/${id}/stage`, { stage: 'transferred' }).expect(200);
    expect(await statut()).toEqual(['in_progress', 'in_progress']);
    await karim.post(`/api/admin/crm/leads/${id}/activities`, { type: 'transferred_to_partner', body: 'Dossier envoyé.' }).expect(201);
    expect(await statut()).toEqual(['transferred', 'transferred']);
  });

  it('professionnel sollicité sans accord : pas « Transmise » ; accord donné : oui', async () => {
    const s = await scene();
    await db.update(leads).set({ stageId: (await db.select().from(leadStages).where(eq(leadStages.key, 'transferred')))[0]!.id });
    const statut = async () => (await s.dr.get('/api/leads/mine')).body.items[0].status;
    // Présentée par l'équipe, accord attendu : prise en charge, rien de transmis
    expect(await statut()).toBe('in_progress');
    await acceptPros(s.id);
    expect(await statut()).toBe('transferred');
  });

  it('financement : les réponses du formulaire sont lisibles dans le détail', async () => {
    const dr = await registeredAgent();
    const { id } = (await dr.post('/api/finance/requests', { object: 'equipment', type: 'leasing', amount: 300000, durationMonths: 60, personalContribution: 50000, situation: 'installed' }).expect(201)).body;
    expect((await dr.get(`/api/leads/mine/${id}`)).body.data).toMatchObject({ montant: 300000, objet: 'Équipement', financement: 'Leasing (crédit-bail)', duree: '5 ans (60 mois)', situation: 'Déjà installé', personalContribution: 50000 });
  });
});

describe('rappels datés et priorité', () => {
  async function lead(rubric = 'immo') {
    return createLead(db, { name: 'Visiteur', email: `${rubric}@example.ma`, phone: '+212611223344' }, { rubric, type: 'contact_annonce', message: 'Bonjour', data: {}, source: {}, partnerConsent: false } as never);
  }
  const demain = () => new Date(Date.now() + 86_400_000).toISOString();

  it('rappel posé, filtré, annoncé une seule fois au responsable, puis reposé', async () => {
    const karim = await staffAgent('karim@wisal.ma', 'sales');
    const l = await lead();
    await lead('equip');
    await db.update(leads).set({ assigneeId: karim.id }).where(eq(leads.id, l.id));
    const url = `/api/admin/crm/leads/${l.id}/follow-up`;
    expect((await patch(karim, url, { at: '2020-01-01T10:00:00Z' })).body.code).toBe('FOLLOW_UP_PAST');
    expect((await patch(karim, url, { at: demain(), note: 'Rappeler pour le bail' }).expect(200)).body.followUpNote).toBe('Rappeler pour le bail');
    const liste = async (q: string) => (await karim.get(`/api/admin/crm/leads?${q}`).expect(200)).body.items.map((i: { id: string }) => i.id);
    expect(await liste('followUp=planned')).toEqual([l.id]);
    expect(await liste('followUp=due')).toEqual([]);
    expect(await runDueFollowUps(db)).toBe(0);

    await db.update(leads).set({ followUpAt: new Date(Date.now() - 1000) }).where(eq(leads.id, l.id));
    expect(await liste('followUp=due')).toEqual([l.id]);
    // Deux passages de la tâche en même temps, puis un troisième : un seul avis
    expect((await Promise.all([runDueFollowUps(db), traiterTache(db, 'leads-follow-up', {})])).sort()).toEqual([0, 1]);
    expect(await runDueFollowUps(db)).toBe(0);
    const avis = () => db.select().from(notifications).where(eq(notifications.type, 'lead.follow_up'));
    expect((await avis()).map((n) => [n.userId, n.body])).toEqual([[karim.id, 'Rappeler pour le bail']]);

    // Nouvelle date sans note : la note reste, l'avis repartira
    expect((await patch(karim, url, { at: demain() }).expect(200)).body.followUpNote).toBe('Rappeler pour le bail');
    expect((await db.select().from(leads).where(eq(leads.id, l.id)))[0]!.followUpNotifiedAt).toBeNull();
    expect((await patch(karim, url, { at: null }).expect(200)).body).toMatchObject({ followUpAt: null, followUpNote: null });
    const notes = await db.select().from(leadEvents).where(and(eq(leadEvents.leadId, l.id), eq(leadEvents.type, 'note'))).orderBy(asc(leadEvents.createdAt));
    expect(notes.map((n) => n.body!.split('\n')[0])).toEqual([expect.stringMatching(/^Rappel prévu le /), expect.stringMatching(/^Rappel prévu le /), 'Rappel retiré.']);
  });

  it('priorité : filtre et trace ; demande close : ni rappel ni priorité', async () => {
    const karim = await staffAgent('karim@wisal.ma', 'sales');
    const l = await lead();
    await lead('equip');
    const url = `/api/admin/crm/leads/${l.id}/priority`;
    expect((await patch(karim, url, { priority: 2 })).status).toBe(400);
    await patch(karim, url, { priority: 1 }).expect(200);
    await patch(karim, url, { priority: 1 }).expect(200);
    const r = (await karim.get('/api/admin/crm/leads?priority=1').expect(200)).body;
    expect([r.total, r.items[0].id, r.items[0].priority]).toEqual([1, l.id, 1]);
    expect((await db.select().from(leadEvents)).filter((e) => (e.meta as { kind?: string } | null)?.kind === 'priority')).toHaveLength(1);
    await karim.post(`/api/admin/crm/leads/${l.id}/stage`, { stage: 'lost', lostReason: 'other' }).expect(200);
    expect((await patch(karim, url, { priority: 0 })).body.code).toBe('LEAD_CLOSED');
    expect((await patch(karim, `/api/admin/crm/leads/${l.id}/follow-up`, { at: demain() })).body.code).toBe('LEAD_CLOSED');
    const visiteur = await agent();
    expect((await patch(visiteur as Ag, url, { priority: 0 })).status).toBe(401);
  });
});

describe('mesures du CRM', () => {
  it('premier contact : une carte déplacée ne compte pas ; exemples exclus ; taux de réponse des professionnels', async () => {
    const s = await scene();
    const stats = async () => (await s.karim.get('/api/admin/crm/stats').expect(200)).body;
    await s.stage('contacted').expect(200);
    expect(await stats()).toMatchObject({ total: 1, slaRate: null, avgFirstContactMinutes: null });
    await s.karim.post(`/api/admin/crm/leads/${s.leadId}/activities`, { type: 'call', body: 'Premier appel.' }).expect(201);
    expect((await stats()).slaRate).toBe(100);
    // Carte déplacée à temps, appel enregistré après l'échéance : hors délai
    const [avant] = await db.select().from(leads);
    await db.update(leads).set({ firstContactAt: new Date(Date.now() - 2 * 3600_000), slaDueAt: new Date(Date.now() - 3600_000) });
    expect((await stats()).slaRate).toBe(0);
    await db.update(leads).set({ firstContactAt: avant!.firstContactAt, slaDueAt: avant!.slaDueAt });
    await s.quote(s.a, s.fa).expect(201);
    expect((await stats()).partnerResponses).toMatchObject({ professionals: { sent: 2, viewed: 1, responded: 1, rate: null }, partners: { sent: 0, responded: 0 } });
    await db.update(leads).set({ isExample: true });
    expect(await stats()).toMatchObject({ total: 0, slaRate: null, firstResponse: { leads: 0 }, partnerResponses: { professionals: { sent: 0 } } });
  });

  it('partenaires : la réponse constatée est l’étape « Devis / offre » ou « Gagné » après l’envoi', async () => {
    const karim = await staffAgent('karim@wisal.ma', 'sales');
    const dr = await registeredAgent();
    const envoyer = async (message: string) => {
      const { id } = (await dr.post('/api/leads', { rubric: 'equip', type: 'demande_devis', message, ...(await partnerShare()) }).expect(201)).body;
      await karim.post(`/api/admin/crm/leads/${id}/activities`, { type: 'transferred_to_partner', body: 'Envoyé.' }).expect(201);
      return id as string;
    };
    await karim.post(`/api/admin/crm/leads/${await envoyer('Un fauteuil.')}/stage`, { stage: 'offer' }).expect(200);
    await envoyer('Un autoclave.');
    expect((await karim.get('/api/admin/crm/stats')).body.partnerResponses.partners).toEqual({ sent: 2, responded: 1, rate: null });
  });
});

it('évènements de la frise : une clôture, une ligne de chaque côté', async () => {
  const s = await scene();
  await s.status('completed', { note: 'Chantier livré.' }).expect(204);
  expect((await db.select().from(projectEvents).where(eq(projectEvents.type, 'completed'))).map((e) => e.note)).toEqual(['Chantier livré.']);
  expect((await db.select().from(leadEvents).where(eq(leadEvents.type, 'stage_changed'))).map((e) => e.body)).toEqual(['Chantier livré.']);
});
