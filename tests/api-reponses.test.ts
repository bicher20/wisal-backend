/**
 * Réponses vérifiées du contrat d'API : les parcours essentiels sont joués par les vraies routes, et chaque réponse est
 * comparée à son schéma (scripts/contrat/reponses.ts), que le contrat publie. Un champ retiré d'une réponse échoue ici ; un
 * schéma changé pour suivre échoue au contrôle des ruptures. Tout schéma déclaré doit avoir été joué au moins une fois.
 *
 * Un champ renvoyé sans être déclaré échoue aussi, sauf s'il est dans api-reponses.non-declares.json (champs déjà renvoyés le
 * 24/12/2026, à ne pas étendre sans y penser). Un nom sensible (mot de passe, jeton, adresse IP…) est refusé même s'il y est.
 *   API_REPONSES_ECRIRE=1 : réécrit cette liste d'après les réponses, à relire avant de la garder.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { eq } from 'drizzle-orm';
import { REPONSES } from '../scripts/contrat/reponses.js';
import { db } from '../src/db/client.js';
import { leads } from '../src/db/schema.js';
import { NDA_VERSION } from '../src/modules/transfer/transfer.nda.js';
import { account, jpeg } from './annonces.helpers.js';
import { agent, flushOutbox, lastOtpFor, registeredAgent, resetDb, staffAgent, validUser } from './helpers.js';
import { annonceImmo, brouillonSoumis, visiteurSansCompte } from './parcours/fixtures.js';

const jouees = new Set<string>();
const formes = Object.keys(REPONSES).map((cle) => ({ cle, forme: new RegExp(`^${cle.replace(/\{\w+\}/g, '[^/ ]+')}$`), fixes: cle.split('{').length }));

const LISTE = 'tests/api-reponses.non-declares.json';
const toleres = JSON.parse(readFileSync(LISTE, 'utf8')) as Record<string, string[]>;
const releves: Record<string, Set<string>> = {};
const SENSIBLE = /password|hash|secret|pepper|token|totp|recovery|useragent|iban|passe?port|cardnumber|^(cin|cni|rib|cvv)$/i;
const ADRESSE_IP = /^ip(Address)?$|Ip(Address)?$/;
/** Noms sensibles attendus. Les deux derniers sont un défaut connu (controles/B6.md) : l'équipe reçoit l'adresse IP du repreneur. */
const ATTENDUS = new Set(['GET /api/auth/csrf 200 csrfToken', 'POST /api/admin/transfer/access-requests/{id} 200 ndaIp', 'POST /api/admin/transfer/access-requests/{id} 200 ndaUserAgent']);

type Schema = { properties?: Record<string, Schema>; additionalProperties?: Schema | boolean; items?: Schema; anyOf?: Schema[] };
/** Tous les champs d'un contenu que le schéma ne décrit pas, un à un, à toute profondeur. */
function detail(v: unknown, ou: string): string[] {
  if (v === null || typeof v !== 'object') return [];
  if (Array.isArray(v)) return v.flatMap((x) => detail(x, `${ou}[]`));
  return Object.entries(v).flatMap(([nom, x]) => [`${ou}.${nom}`, ...detail(x, `${ou}.${nom}`)]);
}
const libre = (s: Schema) => !s.properties && !s.items && (!s.additionalProperties || Object.keys(s.additionalProperties).length === 0);
/** Champs d'une réponse absents de son schéma, contenus libres (`details`, `data`, `profile`…) compris (C5). */
export function nonDeclares(corps: unknown, schema: Schema, ou = ''): string[] {
  if (corps === null || typeof corps !== 'object') return [];
  const formes = schema.anyOf?.filter((s) => s.properties || s.items || s.additionalProperties) ?? [schema];
  if (formes.length > 1) throw new Error(`${ou} : plusieurs formes possibles, non prises en charge ici`);
  const s = formes[0] ?? {};
  const net = (champs: string[]) => [...new Set(champs.map((x) => x.replace(/^\./, '')))];
  if (libre(s)) return net(detail(corps, ou));
  if (Array.isArray(corps)) return s.items ? net(corps.flatMap((x) => nonDeclares(x, s.items!, `${ou}[]`))) : [];
  if (!s.properties) return [];
  return net(Object.entries(corps).flatMap(([nom, v]) => (s.properties![nom] ? nonDeclares(v, s.properties![nom], `${ou}.${nom}`) : [`${ou}.${nom}`, ...detail(v, `${ou}.${nom}`)])));
}
export function sensibles(corps: unknown): string[] {
  if (corps === null || typeof corps !== 'object') return [];
  if (Array.isArray(corps)) return [...new Set(corps.flatMap(sensibles))];
  return Object.entries(corps).flatMap(([nom, v]) => [...(SENSIBLE.test(nom) || ADRESSE_IP.test(nom) ? [nom] : []), ...sensibles(v)]);
}

type Reponse = { status: number; body: unknown; req?: unknown; request?: { method: string; url: string } };
/** Attend `statut`, compare le corps au schéma publié, et rend le corps tel que reçu. */
async function vu<T = Record<string, never>>(appel: PromiseLike<unknown>, statut = 200): Promise<T> {
  const r = (await appel) as Reponse;
  const requete = r.request!;
  const appelee = `${requete.method} ${new URL(requete.url).pathname}`;
  expect(r.status, `${appelee} : ${JSON.stringify(r.body)}`).toBe(statut);
  const cle = formes.filter((f) => f.forme.test(appelee)).sort((a, b) => a.fixes - b.fixes)[0]?.cle;
  const schema = cle ? REPONSES[cle]?.[statut] : undefined;
  if (!schema) throw new Error(`Pas de schéma de réponse ${statut} pour ${appelee}`);
  const lu = schema.safeParse(r.body);
  expect(lu.success ? [] : lu.error.issues.map((i) => `${cle} ${i.path.join('.')} : ${i.message}`)).toEqual([]);
  const reponse = `${cle} ${statut}`;
  expect(sensibles(r.body).filter((nom) => !ATTENDUS.has(`${reponse} ${nom}`)), `${reponse} : nom sensible dans la réponse`).toEqual([]);
  const enPlus = nonDeclares(r.body, z.toJSONSchema(schema, { io: 'output', unrepresentable: 'any' }) as Schema);
  for (const champ of enPlus) (releves[reponse] ??= new Set()).add(champ);
  if (!process.env.API_REPONSES_ECRIRE) expect(enPlus.filter((c) => !toleres[reponse]?.includes(c)), `${reponse} : champs renvoyés sans être déclarés (scripts/contrat/reponses.ts)`).toEqual([]);
  jouees.add(reponse);
  return r.body as T;
}
type Id = { id: string };
type Liste = { items: Id[] };

let ventes: Awaited<ReturnType<typeof staffAgent>>;
let moderation: Awaited<ReturnType<typeof staffAgent>>;
beforeAll(async () => {
  await resetDb();
  ventes = await staffAgent('ventes@wisal.ma', 'sales');
  moderation = await staffAgent('moderation@wisal.ma', 'moderator');
});
afterAll(() => rm('./storage-test', { recursive: true, force: true }));

describe('réponses des parcours essentiels', () => {
  it('compte : inscription, code, profil, connexion par mot de passe puis par code, déconnexion', async () => {
    const u = validUser({ email: 'dr.contrat@example.ma' });
    const a = await agent();
    await vu((await agent()).get('/api/auth/csrf'));
    await vu(a.post('/api/auth/register', u), 202);
    await vu(a.post('/api/auth/verify-email', { email: u.email, code: lastOtpFor(u.email) }));
    await vu(a.get('/api/auth/me'));
    await vu(a.get('/api/notifications'));
    expect((await a.post('/api/auth/logout')).status).toBeLessThan(300);
    const b = await agent();
    await vu(b.post('/api/auth/login', { email: u.email, password: u.password }), 202);
    await vu(b.post('/api/auth/login/verify', { code: lastOtpFor(u.email) }));
    const c = await agent();
    await vu(c.post('/api/auth/login/code', { email: u.email }), 202);
    await vu(c.post('/api/auth/login/code/verify', { email: u.email, code: lastOtpFor(u.email) }));
  });

  it('annonce : publication, modération, recherche, demande de contact, CRM', async () => {
    const owner = await registeredAgent({ accountType: 'owner', organizationName: undefined, email: 'proprietaire@example.ma' });
    await vu(owner.post('/api/immo/my-listings', annonceImmo()), 201);
    const annonce = await brouillonSoumis(owner);
    await vu(owner.get('/api/immo/my-listings'));
    await vu(moderation.get('/api/admin/moderation/listings?status=pending_review'));
    await vu(moderation.post(`/api/admin/moderation/listings/${annonce.id}/decision`, { decision: 'approve' }));

    const visiteur = await agent();
    await vu(visiteur.get('/api/immo/listings?city=Casablanca'));
    await vu(visiteur.get(`/api/immo/listings/${annonce.slug}`));
    const message = 'Bonjour, ce plateau est-il encore disponible ?';
    await vu(visiteur.post(`/api/immo/listings/${annonce.id}/contact`, { ...visiteurSansCompte(), message }), 201);
    const praticien = await registeredAgent({ email: 'dr.demandeur@example.ma' });
    await vu(praticien.post(`/api/immo/listings/${annonce.id}/contact`, { message }), 201);
    await vu(praticien.post('/api/leads', { rubric: 'transfer', type: 'cession_cabinet', city: 'Marrakech', message: 'Je souhaite céder mon cabinet.', data: { fauteuils: 2 } }), 201);
    const mine = await vu<Liste>(praticien.get('/api/leads/mine'));
    await vu(praticien.get(`/api/leads/mine/${mine.items[0]!.id}`));

    const crm = await vu<Liste>(ventes.get('/api/admin/crm/leads'));
    expect(crm.items.length).toBeGreaterThanOrEqual(3);
    const lead = crm.items[0]!.id;
    await vu(ventes.post(`/api/admin/crm/leads/${lead}/activities`, { type: 'call', body: 'Rappel du demandeur.' }), 201);
    await vu(ventes.post(`/api/admin/crm/leads/${lead}/stage`, { stage: 'contacted' }));
    await vu(ventes.post(`/api/admin/crm/leads/${lead}/assign`, { assigneeId: ventes.id }));
    const patch = (url: string, corps: object) => vu(ventes.a.patch(`/api/admin/crm/leads/${lead}/${url}`).set('X-CSRF-Token', ventes.csrf).send(corps));
    await patch('follow-up', { at: new Date(Date.now() + 86_400_000).toISOString(), note: 'Rappeler.' });
    await patch('priority', { priority: 1 });
    for (const l of crm.items) await vu(ventes.get(`/api/admin/crm/leads/${l.id}`));
  });

  it('cession : demande d’accès, pré-qualification, accord, dossier, fermeture', async () => {
    const cedant = await account('cedant@example.ma');
    const cree = await vu<Id>(cedant.post('/api/transfer/my-listings', { transaction: 'full_sale', category: 'general', title: 'Cabinet d’omnipratique à céder', description: 'Cabinet installé depuis 18 ans, deux fauteuils, assistante formée, bail commercial récent.', city: 'Rabat', price: 900000, details: { revenueRange: '1m_2m', profitRange: 'lt_500k', chairs: 2, staffCount: 2, yearsActive: 18, premises: 'lease', activePatientsRange: '500_1500', equipmentSummary: 'Deux fauteuils récents.', reason: 'relocation', timeline: 'lt_6_months', accompanimentMonths: 3 } }), 201);
    expect((await cedant.photo(`/api/transfer/my-listings/${cree.id}/photos`)).status).toBe(201);
    expect((await cedant.post(`/api/transfer/my-listings/${cree.id}/submit`)).status).toBe(200);
    expect((await moderation.post(`/api/admin/moderation/listings/${cree.id}/decision`, { decision: 'approve' })).status).toBe(200);
    const repreneur = await account('repreneur@example.ma', { accountType: 'buyer', organizationName: undefined });
    const liste = await vu<{ items: { slug: string }[] }>(repreneur.get('/api/transfer/listings'));
    await vu(repreneur.get(`/api/transfer/listings/${liste.items[0]!.slug}`));
    const demande = await vu<Id>(repreneur.post(`/api/transfer/listings/${cree.id}/access`, { message: 'Chirurgien-dentiste, projet d’installation à Rabat.', acceptNda: true, ndaVersion: NDA_VERSION }), 201);
    await vu(ventes.get('/api/admin/transfer/access-requests'));
    await vu(ventes.post(`/api/admin/transfer/access-requests/${demande.id}`, { decision: 'prequalify' }));
    await vu(cedant.get('/api/transfer/my-access-requests'));
    await vu(cedant.post(`/api/transfer/my-listings/${cree.id}/access-requests/${demande.id}`, { decision: 'approve' }));
    await flushOutbox();
    await vu(repreneur.get('/api/transfer/my-requests'));
    await vu(repreneur.get(`/api/transfer/listings/${cree.id}/documents`));
    await vu(cedant.post(`/api/transfer/my-listings/${cree.id}/access-requests/${demande.id}`, { decision: 'revoke' }));
  });

  it('projet d’aménagement : demande, transmission, lecture par le professionnel', async () => {
    const pro = await registeredAgent({ email: 'archi@example.ma' });
    const fiche = await pro.post('/api/pros/me/profiles', { organizationName: 'Atelier Dentaire Concept', rubrics: ['design'], headline: 'Spécialiste des cabinets dentaires', description: 'Conception de cabinets dentaires conformes et ergonomiques.', services: ['space_planning'], cities: ['Casablanca'], priceUnit: 'per_m2' });
    expect(fiche.status).toBe(201);
    expect((await pro.a.post(`/api/pros/me/profiles/${fiche.body.id}/photos`).set('X-CSRF-Token', pro.csrf).attach('photos', await jpeg(), 'p.jpg')).status).toBe(201);
    expect((await pro.post(`/api/pros/me/profiles/${fiche.body.id}/submit`)).status).toBe(200);
    expect((await moderation.post(`/api/admin/designbuild/profiles/${fiche.body.id}/moderate`, { decision: 'approve' })).status).toBe(200);
    const praticien = await registeredAgent({ email: 'dr.projet@example.ma' });
    const corps = { rubric: 'design', city: 'Casablanca', message: 'Cabinet de deux fauteuils à aménager.', details: { surfaceM2: 110, chairs: 2, budgetMad: 600000, timeline: 'within_3_months', premises: 'found_elsewhere', services: ['space_planning'] } };
    const projet = await vu<Id>(praticien.post('/api/projects', corps), 201);
    await vu(praticien.get('/api/projects/mine'));
    expect((await ventes.post(`/api/admin/designbuild/projects/${projet.id}/forward`, { profileIds: [fiche.body.id] })).status).toBe(201);
    await vu(praticien.get(`/api/projects/mine/${projet.id}`));
    const recues = await vu<{ items: { forwardId: string }[] }>(pro.get('/api/pros/me/requests'));
    await vu(pro.get(`/api/pros/me/requests/${recues.items[0]!.forwardId}`));
    expect((await pro.post(`/api/pros/me/requests/${recues.items[0]!.forwardId}/quote`, { message: 'Devis complet, plans et suivi.', amountMad: 280000 })).status).toBe(201);
    await vu(praticien.post(`/api/projects/mine/${projet.id}/choose`, { forwardId: recues.items[0]!.forwardId }));
    const dossiers = await vu<{ items: Id[] }>(ventes.get('/api/admin/crm/leads?rubric=design'));
    // Même demande, sans compte : l'équipe enregistre le choix
    await db.update(leads).set({ requesterId: null, guestName: 'Yasmine', guestEmail: 'y@example.ma', guestPhone: '+212612345678' }).where(eq(leads.id, dossiers.items[0]!.id));
    await vu(ventes.post(`/api/admin/crm/leads/${dossiers.items[0]!.id}/project-choice`, { forwardId: recues.items[0]!.forwardId, note: 'Dit au téléphone.' }));
    await vu(ventes.post(`/api/admin/crm/leads/${dossiers.items[0]!.id}/project-reopen`));
    await vu(ventes.get(`/api/admin/crm/leads/${dossiers.items[0]!.id}`));
  });

  it('fournitures : panier, commande payée à la livraison, suivi, annulation', async () => {
    const cat = await ventes.post('/api/admin/supply/categories', { name: 'Gants du contrat' });
    expect(cat.status).toBe(201);
    expect((await ventes.post('/api/admin/supply/products', { name: 'Gants nitrile du contrat', description: '<p>Boîte de 100 gants.</p>', categoryId: cat.body.id, status: 'active', variants: [{ sku: 'CONTRAT-M', label: 'Taille M', priceCents: 8000, stock: 50 }] })).status).toBe(201);
    const ag = await registeredAgent({ email: 'dr.achat@example.ma' });
    const produits = await vu<{ items: { slug: string }[] }>(ag.get('/api/supply/products?q=contrat'));
    const produit = await vu<{ variants: Id[] }>(ag.get(`/api/supply/products/${produits.items[0]!.slug}`));
    await vu(ag.post('/api/supply/cart/items', { variantId: produit.variants[0]!.id, qty: 2 }));
    await vu(ag.get('/api/supply/cart'));
    const commande = await vu<{ order: { code: string } }>(ag.post('/api/supply/checkout', { firstName: 'Amal', lastName: 'Bennani', email: 'dr.achat@example.ma', phone: '06 61 23 45 67', address: '12 rue des Orangers', city: 'Casablanca', paymentMethod: 'cod', acceptTerms: true }), 201);
    await vu(ag.get('/api/supply/orders'));
    await vu(ag.get(`/api/supply/orders/${commande.order.code}`));
    await vu(ventes.get('/api/admin/supply/orders'));
    await vu(ag.post(`/api/supply/orders/${commande.order.code}/cancel`));
  });

  it('formation : fiche, inscription gratuite, liste, annulation', async () => {
    const org = await registeredAgent({ email: 'contact@implanto-academy.ma', accountType: 'training_org', organizationName: 'Implanto Academy' });
    await flushOutbox();
    const organisme = (await org.get('/api/academy/manage/organizations')).body.items[0].id as string;
    const cours = await org.post('/api/academy/manage/courses', { title: 'Chirurgie guidée en implantologie', summary: 'Planifier et poser des implants avec un guide chirurgical, du scanner à la pose.', description: 'Une journée pratique pour maîtriser la chirurgie guidée : planification numérique, guide, protocole et cas cliniques.', objectives: ['Planifier un cas simple'], theme: 'implantologie', audiences: ['dentist'], format: 'in_person', durationHours: 7, organizationId: organisme });
    expect(cours.status).toBe(201);
    const jour = (n: number) => new Date(Date.now() + n * 24 * 3600_000).toISOString();
    const session = await org.post(`/api/academy/manage/courses/${cours.body.id}/sessions`, { startsAt: jour(10), endsAt: jour(10.3), city: 'Casablanca', venue: 'Salle fictive', capacity: 5, price: 0 });
    expect(session.status).toBe(201);
    expect((await org.post(`/api/academy/manage/courses/${cours.body.id}/submit`)).status).toBe(200);
    expect((await moderation.post(`/api/admin/academy/courses/${cours.body.id}/decision`, { decision: 'approve' })).status).toBe(200);
    const participant = await registeredAgent({ email: 'dr.participant@example.ma' });
    const liste = await vu<{ items: { slug: string }[] }>(participant.get('/api/academy/courses'));
    await vu(participant.get(`/api/academy/courses/${liste.items[0]!.slug}`));
    const inscription = await vu<Id>(participant.post(`/api/academy/sessions/${session.body.id}/register`, { message: 'Je viens avec mon assistante.' }), 201);
    await vu(participant.get('/api/academy/my-registrations'));
    await vu(org.get(`/api/academy/manage/sessions/${session.body.id}/registrations`));
    await vu(participant.post(`/api/academy/registrations/${inscription.id}/cancel`));
  });

  it('bon de laboratoire : envoi, lecture par les deux côtés, acceptation', async () => {
    const labo = await registeredAgent({ email: 'labo@example.ma', accountType: 'lab', organizationName: 'Laboratoire du contrat' });
    await flushOutbox();
    const orgId = (await labo.get('/api/lab/my-labs')).body.items[0].id as string;
    const fiche = { description: 'Laboratoire de prothèse dentaire à Casablanca : céramique, zircone et prothèse amovible.', workTypes: ['couronne'], materials: ['zircone'], citiesServed: ['Casablanca'], turnaroundDays: 7, acceptsDigital: true, phone: '05 22 00 00 00', website: null, published: true };
    expect((await labo.a.put(`/api/lab/my-labs/${orgId}/profile`).set('X-CSRF-Token', labo.csrf).send(fiche)).status).toBe(200);
    expect((await moderation.post(`/api/admin/organizations/${orgId}/decision`, { decision: 'approve' })).status).toBe(200);
    const dentiste = await registeredAgent({ email: 'dr.labo@example.ma' });
    await vu(dentiste.get('/api/lab/labs'));
    const bon = await vu<Id>(dentiste.post('/api/lab/orders', { labOrganizationId: orgId, patientRef: 'AB-0142', workType: 'couronne', teeth: [16], material: 'zircone', shadeSystem: 'vita_classical', shade: 'A2', notes: 'Contact proximal serré.' }), 201);
    await flushOutbox(); // droits du laboratoire sur le bon
    await vu(dentiste.get('/api/lab/orders'));
    await vu(dentiste.get(`/api/lab/orders/${bon.id}`));
    await vu(labo.post(`/api/lab/orders/${bon.id}/status`, { status: 'received' }));
    await vu(labo.get(`/api/lab/orders/${bon.id}`));
  });

  it('emploi : offre, candidature avec CV, lecture par le recruteur', async () => {
    const recruteur = await registeredAgent({ email: 'dr.recruteur@example.ma' });
    const offre = await vu<{ id: string; slug: string }>(recruteur.post('/api/career/my-jobs', { transaction: 'cdi', category: 'dental_assistant', title: 'Assistante dentaire confirmée', description: 'Cabinet à Maârif : accueil, aide au fauteuil, stérilisation, gestion des rendez-vous. Expérience souhaitée.', city: 'Casablanca', price: 5000, details: { experienceLevel: 'experienced', schedule: 'full_time', salaryMax: 7000 } }), 201);
    expect((await recruteur.post(`/api/career/my-jobs/${offre.id}/submit`)).status).toBe(200);
    expect((await moderation.post(`/api/admin/moderation/listings/${offre.id}/decision`, { decision: 'approve' })).status).toBe(200);
    const candidat = await registeredAgent({ email: 'salma@example.ma', accountType: 'candidate', organizationName: undefined });
    await vu(candidat.get('/api/career/jobs'));
    // Profil rempli : ses champs sont ceux que le recruteur reçoit avec la candidature
    expect((await candidat.a.put('/api/career/profile').set('X-CSRF-Token', candidat.csrf).send({ headline: 'Assistante dentaire, cinq ans', profession: 'dental_assistant', experienceLevel: 'experienced', yearsExperience: 5, city: 'Casablanca', summary: 'Résumé fictif.', skills: ['Stérilisation'], languages: ['fr'], experiences: [{ title: 'Assistante', employer: 'Cabinet Exemple', from: '2021-01' }] })).status).toBe(200);
    await vu(candidat.get(`/api/career/jobs/${offre.slug}`));
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
    const candidature = await vu<Id>(candidat.a.post(`/api/career/jobs/${offre.id}/apply`).set('X-CSRF-Token', candidat.csrf).field('coverLetter', 'Disponible immédiatement.').attach('cv', pdf, 'cv.pdf'), 201);
    await vu(candidat.get('/api/career/applications'));
    await vu(recruteur.get(`/api/career/my-jobs/${offre.id}/applications`));
    await vu(recruteur.get(`/api/career/received/${candidature.id}`));
    await vu(recruteur.get(`/api/career/received/${candidature.id}/cv-link`));
  });

  it('un champ ajouté sans être déclaré, ou au nom sensible, est refusé', () => {
    const schema = z.toJSONSchema(z.object({ items: z.array(z.object({ id: z.string(), auteur: z.object({ nom: z.string() }).nullable(), data: z.record(z.string(), z.unknown()) })) })) as Schema;
    const item = { id: '1', auteur: { nom: 'A' }, data: { libre: 1 } };
    // Contenu libre (`data`) et champ non déclaré : leurs propres champs sont listés un à un (C5)
    expect(nonDeclares({ items: [item, { ...item, auteur: null }] }, schema)).toEqual(['items[].data.libre']);
    expect(nonDeclares({ items: [{ ...item, x: { iban: 1, l: [{ y: 2 }] }, auteur: { nom: 'A', email: 'b' } }], total: 1 }, schema)).toEqual(['items[].auteur.email', 'items[].data.libre', 'items[].x', 'items[].x.iban', 'items[].x.l', 'items[].x.l[].y', 'total']);
    expect(sensibles({ items: [{ data: { passwordHash: 'x' } }], ndaIp: '::1', zip: '1' })).toEqual(['passwordHash', 'ndaIp']);
  });

  it('chaque schéma déclaré a été joué', () => {
    const declares = Object.entries(REPONSES).flatMap(([cle, r]) => Object.keys(r).map((statut) => `${cle} ${statut}`));
    expect(declares.filter((d) => !jouees.has(d))).toEqual([]);
    if (process.env.API_REPONSES_ECRIRE) writeFileSync(LISTE, `${JSON.stringify(Object.fromEntries(Object.keys(releves).sort().map((k) => [k, [...releves[k]!].sort()])), null, 1)}\n`);
  });
});
