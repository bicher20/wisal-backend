import { eq, isNotNull, sql } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { db } from '../src/db/client.js';
import { academyCourses, academySessions, accessRequests, documents, equipCategories, leads, memberships, notifications, partners, products, projectForwards, projectQuotes, projectRequests, proProfiles, users } from '../src/db/schema.js';
import { NDA_VERSION } from '../src/modules/transfer/transfer.nda.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { TACHES, traiterTache } from '../src/worker.jobs.js';
import { account, DAY, makeListing } from './annonces.helpers.js';
import type { Route } from './contrat-essais.js';
import { contiennent, lireTout, ouvertes, type Lecture } from './lecture-complete.js';
import { flushOutbox, resetDb, staffAgent } from './helpers.js';

/**
 * Accord de mise en relation : un praticien fait toutes les demandes sans rien accepter. Chaque tiers (professionnel, partenaire lié à une
 * structure, cédant, annonceur, revendeur, organisme) lit alors toutes les routes, toutes les tâches répétées passent, et tout ce qui lui est
 * adressé est relu : ni e-mail, ni téléphone, ni message du praticien. Puis un seul est accepté : lui seul voit, et plus rien après le retrait.
 */
beforeEach(resetDb);
afterEach(() => vi.restoreAllMocks());

const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
const COORDONNEES = /praticien\.prive|6\s?55\s?44\s?33\s?22|Messageprive|Pieceprivee/i;
const NOM = /Nomdupraticien/i;
type Compte = Awaited<ReturnType<typeof account>>;

async function scene() {
  const ventes = await staffAgent('karim@wisal.ma', 'super_admin');
  const tiers: Record<string, Compte> = {
    professionnel: await account('archi@example.ma', { organizationName: 'Atelier Concept' }),
    second: await account('btp@example.ma', { organizationName: 'Studio Deux' }),
    banque: await account('banque@example.ma', { accountType: 'supplier', organizationName: 'Banque Atlas' }),
    cedant: await account('cedant@example.ma', { organizationName: 'Cabinet Cédant' }),
    annonceur: await account('annonceur@example.ma', { accountType: 'owner', organizationName: undefined }),
    revendeur: await account('revendeur@example.ma', { organizationName: 'Cabinet Revendeur' }),
    organisme: await account('organisme@example.ma', { accountType: 'training_org', organizationName: 'Implanto Academy' }),
  };
  const orgDe = async (c: Compte) => (await db.select({ id: memberships.organizationId }).from(memberships).where(eq(memberships.userId, c.id)))[0]!.id;
  const fiches = [];
  for (const [c, slug] of [[tiers.professionnel!, 'atelier'], [tiers.second!, 'studio']] as const) fiches.push((await db.insert(proProfiles).values({ organizationId: await orgDe(c), slug, rubrics: ['design'], headline: 'Cabinets dentaires', services: ['space_planning'], cities: ['Casablanca'], status: 'published', publishedAt: new Date() } as typeof proProfiles.$inferInsert).returning())[0]!);
  await db.insert(partners).values({ name: 'Banque Atlas', organizationId: await orgDe(tiers.banque!), rubrics: ['finance', 'transfer', 'immo', 'equip'] });
  const cession = await makeListing(tiers.cedant!.id, { rubric: 'transfer', title: 'Cabinet à céder', details: { chairs: 2 } });
  const local = await makeListing(tiers.annonceur!.id, { title: 'Local à louer' });
  const [cat] = await db.select({ id: equipCategories.id }).from(equipCategories).limit(1);
  const [fauteuil] = await db.insert(products).values({ categoryId: cat!.id, slug: 'fauteuil', name: 'Fauteuil', status: 'published', priceMode: 'shown', basePrice: 9000, sellerType: 'practitioner', sellerId: tiers.revendeur!.id } as typeof products.$inferInsert).returning();
  const [cours] = await db.insert(academyCourses).values({ slug: 'cours', title: 'Cours', summary: 'Résumé', description: 'Description', theme: 'implantologie', format: 'in_person', organizationId: await orgDe(tiers.organisme!), createdById: tiers.organisme!.id, status: 'published', publishedAt: new Date() } as typeof academyCourses.$inferInsert).returning();
  const [session] = await db.insert(academySessions).values({ courseId: cours!.id, startsAt: new Date(Date.now() + 6 * DAY), endsAt: new Date(Date.now() + 7 * DAY), city: 'Rabat', capacity: 5, price: 0 } as typeof academySessions.$inferInsert).returning();
  const { enqueueTuples, PLATFORM, orgRef, userRef } = await import('../src/modules/authz/authz.service.js');
  await enqueueTuples(db, { writes: [...[[cession.id, tiers.cedant!.id], [local.id, tiers.annonceur!.id]].flatMap(([l, u]) => [{ user: PLATFORM, relation: 'platform', object: `listing:${l}` }, { user: userRef(u!), relation: 'owner', object: `listing:${l}` }]), { user: `listing:${cession.id}`, relation: 'deal', object: `data_room:${cession.id}` }, { user: PLATFORM, relation: 'platform', object: `course:${cours!.id}` }, { user: orgRef(await orgDe(tiers.organisme!)), relation: 'organization', object: `course:${cours!.id}` }] });
  await flushOutbox();

  // Le praticien demande tout, sans accepter personne
  const dr = await account('praticien.prive@example.ma', { firstName: 'Amal', lastName: 'Nomdupraticien', phone: '06 55 44 33 22', organizationName: 'Cabinet du demandeur' });
  devOutbox.length = 0;
  const oui = async (p: PromiseLike<{ status: number; text: string; body: unknown }>) => { const r = await p; expect(r.status, r.text).toBeLessThan(300); return r.body as { id: string }; };
  const message = 'Messageprive : appelez-moi le matin.';
  const projet = await oui(dr.post('/api/projects', { rubric: 'design', city: 'Casablanca', message, details: { surfaceM2: 110, chairs: 2, timeline: 'within_3_months', premises: 'found_elsewhere', services: ['space_planning'] }, wishedProfileIds: [fiches[0]!.id] }));
  await oui(dr.a.post(`/api/projects/mine/${projet.id}/documents`).set('X-CSRF-Token', dr.csrf).attach('file', pdf, 'Pieceprivee.pdf'));
  await oui(dr.post('/api/finance/requests', { object: 'equipment', amount: 200_000, situation: 'installed', message }));
  await oui(dr.post(`/api/immo/listings/${local.id}/contact`, { message }));
  await oui(dr.post(`/api/immo/listings/${cession.id}/contact`, { message }));
  await oui(dr.post(`/api/transfer/listings/${cession.id}/finance`, {}));
  const acces = await oui(dr.post(`/api/transfer/listings/${cession.id}/access`, { message, acceptNda: true, ndaVersion: NDA_VERSION }));
  await oui(dr.post('/api/equip/requests', { action: 'quote', productIds: [fauteuil!.id], message }));
  await oui(dr.post(`/api/academy/sessions/${session!.id}/register`, { message }));
  await oui(ventes.post(`/api/admin/transfer/access-requests/${acces.id}`, { decision: 'prequalify' }));
  await oui(ventes.post(`/api/admin/designbuild/projects/${projet.id}/forward`, { profileIds: fiches.map((f) => f.id) }));
  await flushOutbox();
  return { ventes, tiers, dr, projet, fiches, cession, session: session!, cours: cours!, acces, local };
}

/** Toutes les tâches du worker, demandes vieillies de dix jours pour que les relances partent. */
async function toutesLesTaches() {
  await db.execute(sql`update leads set created_at = now() - interval '10 days', sla_due_at = now() - interval '9 days'`);
  await db.execute(sql`update project_forwards set created_at = now() - interval '10 days'`);
  await db.execute(sql`update access_requests set created_at = now() - interval '10 days'`);
  // Sauf le nettoyage de la base et les battements : rien n'y est envoyé
  for (const nom of Object.keys(TACHES).filter((t) => !/vacuum|geo/.test(t))) await traiterTache(db, nom, {});
}

it('sans accord nommé, aucun tiers ne reçoit les coordonnées ; accepté, un seul ; retiré, plus personne', { timeout: 600_000 }, async () => {
  const dehors: string[] = [];
  const vraiFetch = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation((entree, init) => {
    dehors.push(`${entree instanceof Request ? entree.url : String(entree)} ${typeof init?.body === 'string' ? init.body : ''}`);
    return vraiFetch(entree, init);
  });
  const s = await scene();
  await toutesLesTaches();

  const [demandes, envois, projets] = [await db.select().from(leads), await db.select().from(projectForwards), await db.select().from(projectRequests)];
  const pieces = await db.select().from(documents);
  const ids = [...demandes.map((d) => d.id), ...envois.map((f) => f.id), ...projets.map((p) => p.id), ...pieces.map((d) => d.id), s.acces.id, s.cession.id, s.local.id, s.session.id, s.cours.id, s.dr.id, s.fiches[0]!.id];
  const connues = new Map<string, Set<string>>();
  /** Lecture complète la première fois, et toujours pour les professionnels, à qui un accord peut ouvrir une adresse ; sinon, ce qui répond. */
  const lire = async () => {
    const vues = new Map<string, Lecture[]>();
    for (const [nom, c] of Object.entries(s.tiers)) {
      const lues = await lireTout(c, { ids, slugs: [s.cession.slug, s.local.slug, 'cours', 'atelier', 'fauteuil'], filtre: (r: Route) => !r.chemin.startsWith('/api/admin'), seules: ['professionnel', 'second'].includes(nom) ? undefined : connues.get(nom) });
      connues.set(nom, ouvertes(lues));
      vues.set(nom, lues);
    }
    return vues;
  };
  const vues = (lues: Map<string, Lecture[]>, motif: RegExp) => Object.fromEntries([...lues].map(([nom, l]) => [nom, contiennent(l, motif)] as const).filter(([, r]) => r.length));
  /** E-mails et notifications adressés à quelqu'un d'autre que le praticien et l'équipe. */
  const envoyes = async (motif: RegExp) => {
    const adresses = Object.values(s.tiers).map((c) => c.user.email as string);
    const recus = await db.select({ email: users.email, n: notifications }).from(notifications).innerJoin(users, eq(users.id, notifications.userId));
    return [
      ...devOutbox.filter((m) => adresses.includes(m.to) && motif.test(`${m.subject} ${m.html} ${m.text}`)).map((m) => `${m.to} ${m.tag}`),
      ...recus.filter((r) => adresses.includes(r.email) && motif.test(JSON.stringify(r.n))).map((r) => `${r.email} ${r.n.type}`),
    ];
  };

  expect(envois.map((f) => f.contactShared)).toEqual([false, false]);
  // Les tiers ont bien été prévenus de quelque chose : l'essai ne passe pas à vide
  for (const nom of ['professionnel', 'second', 'cedant', 'annonceur', 'organisme']) expect(await db.select().from(notifications).where(eq(notifications.userId, s.tiers[nom]!.id)), nom).not.toEqual([]);
  const sansAccord = await lire();
  expect(vues(sansAccord, COORDONNEES)).toEqual({});
  expect(await envoyes(COORDONNEES)).toEqual([]);
  // Le nom : l'organisme de la formation seulement, comme la page d'inscription l'annonce
  expect(Object.keys(vues(sansAccord, NOM))).toEqual(['organisme']);
  expect((await envoyes(NOM)).filter((x) => !x.startsWith('organisme@'))).toEqual([]);

  // Devis reçu, puis un seul professionnel accepté
  const [f1] = await db.select().from(projectForwards).where(eq(projectForwards.profileId, s.fiches[0]!.id));
  await db.insert(projectQuotes).values({ forwardId: f1!.id, amountMad: 450_000, message: 'Devis complet.', createdById: s.tiers.professionnel!.id });
  const mien = (await s.dr.get(`/api/projects/mine/${s.projet.id}`)).body as { professionals: { forwardId: string; consent: { version: string } }[] };
  const url = `/api/projects/mine/${s.projet.id}/professionals/${f1!.id}/consent`;
  await s.dr.post(url, { consentVersion: mien.professionals.find((p) => p.forwardId === f1!.id)!.consent.version }).expect(204);
  await toutesLesTaches();
  expect(vues(await lire(), COORDONNEES)).toEqual({ professionnel: ['/api/pros/me/requests/{id}'] });
  expect(await envoyes(COORDONNEES)).toEqual([]);

  await s.dr.a.delete(url).set('X-CSRF-Token', s.dr.csrf).expect(204);
  await toutesLesTaches();
  expect(vues(await lire(), COORDONNEES)).toEqual({});
  expect(await envoyes(COORDONNEES)).toEqual([]);

  // Aucun appel sortant (mesure d'audience, site, moteurs) ne porte le nom ni les coordonnées 
  expect(dehors.filter((d) => COORDONNEES.test(d) || NOM.test(d))).toEqual([]);
  expect(await db.select().from(accessRequests).where(isNotNull(accessRequests.shareConsentAt))).toEqual([]);
});

it('un accord ne vaut que pour une demande et un partenaire : ni la demande suivante, ni un envoi groupé', async () => {
  const ventes = await staffAgent('karim@wisal.ma', 'super_admin');
  const banques = await db.insert(partners).values([{ name: 'Banque Atlas', rubrics: ['finance'] }, { name: 'Leasing du Rif', rubrics: ['finance'] }]).returning();
  const dr = await account('dr.amal@example.ma');
  const offres = (await dr.get('/api/consents/partners?rubric=finance')).body.partners as { id: string; version: string }[];
  const demande = async (corps: object) => (await dr.post('/api/leads', { rubric: 'finance', type: 'demande_financement', city: 'Casablanca', data: {}, ...corps }).expect(201)).body.id as string;
  const une = await demande({ message: 'Première', partnerConsents: offres.filter((o) => o.id === banques[0]!.id).map((o) => ({ partnerId: o.id, consentVersion: o.version })) });
  const deux = await demande({ message: 'Seconde', type: 'autre_demande' });
  const transmettre = async (lead: string, corps: object) => { const r = await ventes.post(`/api/admin/crm/leads/${lead}/activities`, { type: 'transferred_to_partner', body: 'Dossier envoyé', ...corps }); return r.status === 201 ? 201 : (r.body.code as string); };
  const [atlas, rif] = banques.map((b) => b.id);
  expect(await transmettre(une, { partnerId: atlas })).toBe(201);
  expect(await transmettre(une, { partnerId: rif })).toBe('NO_PARTNER_CONSENT');
  expect(await transmettre(deux, { partnerId: atlas })).toBe('NO_PARTNER_CONSENT');
  expect(await transmettre(deux, {})).toBe('NO_PARTNER_CONSENT');
  // Plusieurs partenaires d'un coup : la route n'en accepte pas
  expect(await transmettre(une, { partnerIds: [atlas, rif] })).toBe('VALIDATION_ERROR');
  expect(await transmettre(une, { partnerId: [atlas, rif] })).toBe('VALIDATION_ERROR');
  // Retiré : plus aucune transmission à celui-ci non plus
  await dr.a.delete(`/api/leads/mine/${une}/consents/${atlas}`).set('X-CSRF-Token', dr.csrf).expect(204);
  expect(await transmettre(une, { partnerId: atlas })).toBe('NO_PARTNER_CONSENT');
});
