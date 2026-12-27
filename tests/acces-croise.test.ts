/**
 * Accès d'un compte à ce qui n'est pas à lui : une personne et ses contacts jouent les parcours réels (annonce, cession et dossier,
 * projet, commande, formation, bon de laboratoire, candidature, financement, messagerie, alertes, invitation), puis des comptes
 * étrangers présentent chacun de leurs identifiants à chaque route à paramètre, et dans chaque champ identifiant d'un corps.
 * Rien ne doit être lu ni modifié. Les routes viennent du contrat : une route ajoutée est essayée sans rien écrire ici.
 */
import { rm } from 'node:fs/promises';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { createOrg } from '../src/modules/admin-content/admin-accounts.service.js';
import { resetLoginCodeLimitsForTests } from '../src/shared/middlewares/rateLimit.js';
import { NDA_VERSION } from '../src/modules/transfer/transfer.nda.js';
import { account, jpeg } from './annonces.helpers.js';
import { remplir, routes, type Route } from './contrat-essais.js';
import { app, flushOutbox, resetDb, staffAgent } from './helpers.js';
import { annonceImmoPubliee } from './parcours/fixtures.js';

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
/** Mot placé dans chaque texte privé : il ne doit apparaître dans aucune réponse à un étranger. */
const SECRET = 'motprive';
type Compte = Awaited<ReturnType<typeof account>>;
type Reponse = { status: number; body: Record<string, never> & { id: string; code: string }; text: string };
const oui = async (appel: PromiseLike<unknown>, statuts = [200, 201, 202, 204]) => {
  const r = (await appel) as Reponse;
  if (!statuts.includes(r.status)) throw new Error(`Préparation : ${r.status} ${r.text.slice(0, 500)}`);
  return r.body;
};
const joindre = (c: Compte, url: string, champ = 'file', contenu: Buffer = PDF, nom = `${SECRET}.pdf`) => c.a.post(url).set('X-CSRF-Token', c.csrf).attach(champ, contenu, nom);

type Etranger = { cookie: string; csrf: string };
const etrangers: Etranger[] = [];
/** Compteurs d'une annonce publiée : ils changent quand un client la contacte. */
const COMPTEURS = sql`array['views_count', 'contacts_count', 'updated_at']`;
/** Lignes de la victime : table et identifiant → empreinte du contenu. */
let avant: Map<string, string>;
const etat = async () => {
  const { rows: tables } = await db.execute<{ t: string }>(sql`select c.table_name as t from information_schema.columns c join information_schema.tables b using (table_schema, table_name) where c.table_schema = 'public' and b.table_type = 'BASE TABLE' and c.column_name = 'id' and c.data_type = 'uuid'`);
  const out = new Map<string, string>();
  for (const { t } of tables) for (const r of (await db.execute<{ id: string; h: string }>(sql`select id, md5((to_jsonb(x) - ${COMPTEURS}::text[])::text) as h from ${sql.identifier(t)} x`)).rows) out.set(`${t} ${r.id}`, r.h);
  return out;
};
const autresCles: string[] = [];

beforeAll(async () => {
  await resetDb();
  const ventes = await staffAgent('ventes@wisal.ma', 'super_admin');
  const { annonce } = await annonceImmoPubliee();
  const amal = await account('amal@example.ma', { firstName: 'Amal' });
  const repreneur = await account('repreneur@example.ma', { accountType: 'buyer', organizationName: undefined });
  const candidat = await account('salma@example.ma', { accountType: 'candidate', organizationName: undefined });
  const labo = await account('labo@example.ma', { accountType: 'lab', organizationName: 'Laboratoire Atlas' });
  const pro = await account('archi@example.ma');
  const organisme = await account('academie@example.ma', { accountType: 'training_org', organizationName: 'Implanto Academy' });
  await flushOutbox();
  // Annonce : contact, favori, brouillon ; alerte ; messagerie
  await oui(amal.post(`/api/immo/listings/${annonce.id}/contact`, { message: `Bonjour, ${SECRET} disponible ?` }));
  await oui(amal.post(`/api/immo/listings/${annonce.id}/favorite`));
  await oui(amal.post('/api/alerts', { rubric: 'immo', name: SECRET, filters: { city: 'Casablanca' }, frequency: 'daily' }));
  const fil = await oui(amal.post('/api/chat', { subject: 'Ma demande', body: `Texte ${SECRET}` }));
  await oui(ventes.post(`/api/admin/chat/${fil.id}/messages`, { body: `Réponse ${SECRET}` }));
  // Cession : accès accordé, pièce, puis seconde cession en brouillon
  const cession = { transaction: 'full_sale', category: 'general', title: 'Cabinet d’omnipratique à céder', description: 'Cabinet installé depuis 18 ans, deux fauteuils, assistante formée, bail commercial récent.', city: 'Rabat', price: 900000, details: { revenueRange: '1m_2m', profitRange: 'lt_500k', chairs: 2, staffCount: 2, yearsActive: 18, premises: 'lease', activePatientsRange: '500_1500', equipmentSummary: 'Deux fauteuils récents.', reason: 'relocation', timeline: 'lt_6_months', accompanimentMonths: 3 } };
  const vente = await oui(amal.post('/api/transfer/my-listings', cession));
  await oui(amal.photo(`/api/transfer/my-listings/${vente.id}/photos`));
  const piece = await oui(amal.a.post(`/api/transfer/my-listings/${vente.id}/documents`).set('X-CSRF-Token', amal.csrf).field('category', 'financials').attach('file', PDF, `${SECRET}.pdf`));
  void piece;
  await oui(amal.post(`/api/transfer/my-listings/${vente.id}/submit`));
  await oui(ventes.post(`/api/admin/moderation/listings/${vente.id}/decision`, { decision: 'approve' }));
  const acces = await oui(repreneur.post(`/api/transfer/listings/${vente.id}/access`, { message: `Projet ${SECRET} d’installation à Rabat.`, acceptNda: true, ndaVersion: NDA_VERSION }));
  await oui(ventes.post(`/api/admin/transfer/access-requests/${acces.id}`, { decision: 'prequalify' }));
  await oui(amal.post(`/api/transfer/my-listings/${vente.id}/access-requests/${acces.id}`, { decision: 'approve' }));
  await oui(amal.post('/api/transfer/my-listings', { ...cession, title: `Seconde cession ${SECRET}` }));
  // Projet : professionnel, transmission, pièce, devis
  const fiche = await oui(pro.post('/api/pros/me/profiles', { organizationName: 'Atelier Dentaire Concept', rubrics: ['design'], headline: 'Spécialiste des cabinets dentaires', description: 'Conception de cabinets dentaires conformes et ergonomiques.', services: ['space_planning'], cities: ['Casablanca'], priceUnit: 'per_m2' }));
  await oui(joindre(pro, `/api/pros/me/profiles/${fiche.id}/photos`, 'photos', await jpeg(), 'p.jpg'));
  await oui(pro.post(`/api/pros/me/profiles/${fiche.id}/submit`));
  await oui(ventes.post(`/api/admin/designbuild/profiles/${fiche.id}/moderate`, { decision: 'approve' }));
  const projet = await oui(amal.post('/api/projects', { rubric: 'design', city: 'Casablanca', message: `Cabinet ${SECRET} à aménager.`, details: { surfaceM2: 110, chairs: 2, budgetMad: 600000, timeline: 'within_3_months', premises: 'found_elsewhere', services: ['space_planning'] } }));
  await oui(joindre(amal, `/api/projects/mine/${projet.id}/documents`));
  await oui(ventes.post(`/api/admin/designbuild/projects/${projet.id}/forward`, { profileIds: [fiche.id] }));
  const recu = (await oui(pro.get('/api/pros/me/requests'))) as unknown as { items: { forwardId: string }[] };
  await oui(pro.a.post(`/api/pros/me/requests/${recu.items[0]!.forwardId}/quote`).set('X-CSRF-Token', pro.csrf).field('amountMad', '500000').field('message', `Devis ${SECRET}`).attach('file', PDF, 'devis.pdf'), [200, 201, 400]);
  // Commande et devis de fournitures
  const produit = (await oui(ventes.post('/api/admin/supply/products', { name: 'Gants nitrile', status: 'active', variants: [{ sku: 'G-M', label: 'M', priceCents: 8000, stock: 50 }] }))) as unknown as { variants?: { id: string }[]; id: string };
  const variante = (await db.execute<{ id: string }>(sql`select id from supply_variants where product_id = ${produit.id}`)).rows[0]!.id;
  await oui(amal.post('/api/supply/cart/items', { variantId: variante, qty: 2 }));
  await oui(amal.post('/api/supply/quotes', {}));
  const commande = (await oui(amal.post('/api/supply/checkout', { firstName: 'Amal', lastName: 'Bennani', email: 'amal@example.ma', phone: '06 61 23 45 67', address: `12 rue ${SECRET}`, city: 'Casablanca', paymentMethod: 'cod', acceptTerms: true }))) as unknown as { order: { code: string } };
  autresCles.push(commande.order.code);
  // Formation
  const orga = ((await oui(organisme.get('/api/academy/manage/organizations'))) as unknown as { items: { id: string }[] }).items[0]!.id;
  const cours = await oui(organisme.post('/api/academy/manage/courses', { title: 'Chirurgie guidée en implantologie', summary: 'Planifier et poser des implants avec un guide chirurgical, du scanner à la pose.', description: 'Une journée pratique pour maîtriser la chirurgie guidée : planification numérique, guide, protocole et cas cliniques.', objectives: ['Planifier un cas simple'], theme: 'implantologie', audiences: ['dentist'], format: 'in_person', durationHours: 7, organizationId: orga }));
  const jour = (n: number) => new Date(Date.now() + n * 24 * 3600_000).toISOString();
  const seance = await oui(organisme.post(`/api/academy/manage/courses/${cours.id}/sessions`, { startsAt: jour(10), endsAt: jour(10.3), city: 'Casablanca', venue: 'Salle fictive', capacity: 5, price: 0 }));
  await oui(organisme.post(`/api/academy/manage/courses/${cours.id}/submit`));
  await oui(ventes.post(`/api/admin/academy/courses/${cours.id}/decision`, { decision: 'approve' }));
  await oui(amal.post(`/api/academy/sessions/${seance.id}/register`, { message: SECRET }));
  // Laboratoire : bon, message, pièce
  const laboId = ((await oui(labo.get('/api/lab/my-labs'))) as unknown as { items: { id: string }[] }).items[0]!.id;
  await oui(labo.a.put(`/api/lab/my-labs/${laboId}/profile`).set('X-CSRF-Token', labo.csrf).send({ description: 'Laboratoire de prothèse dentaire à Casablanca : céramique, zircone et prothèse amovible.', workTypes: ['couronne'], materials: ['zircone'], citiesServed: ['Casablanca'], turnaroundDays: 7, acceptsDigital: true, phone: '05 22 00 00 00', website: null, published: true }));
  await oui(ventes.post(`/api/admin/organizations/${laboId}/decision`, { decision: 'approve' }));
  const bon = await oui(amal.post('/api/lab/orders', { labOrganizationId: laboId, patientRef: 'AB-0142', workType: 'couronne', teeth: [16], material: 'zircone', shadeSystem: 'vita_classical', shade: 'A2', notes: `Contact ${SECRET}.` }));
  await flushOutbox();
  await oui(amal.post(`/api/lab/orders/${bon.id}/messages`, { body: `Livraison ${SECRET}` }));
  await oui(joindre(amal, `/api/lab/orders/${bon.id}/files`), [200, 201]);
  // Emploi : offre, candidature avec CV
  const offre = await oui(amal.post('/api/career/my-jobs', { transaction: 'cdi', category: 'dental_assistant', title: 'Assistante dentaire confirmée', description: 'Cabinet à Maârif : accueil, aide au fauteuil, stérilisation, gestion des rendez-vous. Expérience souhaitée.', city: 'Casablanca', price: 5000, details: { experienceLevel: 'experienced', schedule: 'full_time', salaryMax: 7000 } }));
  await oui(amal.post(`/api/career/my-jobs/${offre.id}/submit`));
  await oui(ventes.post(`/api/admin/moderation/listings/${offre.id}/decision`, { decision: 'approve' }));
  await oui(candidat.a.post(`/api/career/jobs/${offre.id}/apply`).set('X-CSRF-Token', candidat.csrf).field('coverLetter', `Lettre ${SECRET}`).attach('cv', PDF, 'cv.pdf'));
  // Financement et pièce ; revente ; invitation
  const credit = await oui(amal.post('/api/finance/requests', { object: 'equipment', amount: 200_000, situation: 'installed' }));
  await oui(joindre(amal, `/api/finance/requests/${credit.id}/documents`));
  const cabinet = (await db.execute<{ id: string }>(sql`select organization_id as id from memberships where user_id = ${amal.id}`)).rows[0]!.id;
  await oui(amal.post(`/api/account/organizations/${cabinet}/members`, { email: 'invite@example.ma', role: 'member' }));
  // Projet de cabinet : étape annotée, élément, demande rattachée, partagé avec sa structure
  const dossier = await oui(amal.post('/api/cabinet-projects', { kind: 'creation', name: `Projet ${SECRET}`, city: 'Rabat', items: [{ kind: 'listing', refId: annonce.id }] }));
  await oui(amal.a.put(`/api/cabinet-projects/${dossier.id}/steps/local`).set('X-CSRF-Token', amal.csrf).send({ note: SECRET }));
  await oui(amal.a.put(`/api/cabinet-projects/${dossier.id}/leads/${credit.id}`).set('X-CSRF-Token', amal.csrf).send({}));
  await oui(amal.a.put(`/api/cabinet-projects/${dossier.id}/share`).set('X-CSRF-Token', amal.csrf).send({ organizationId: cabinet }));
  await flushOutbox();
  avant = await etat();
  // L'étranger tient aussi un laboratoire et un organisme de formation : les gardes par type de structure ne cachent pas un oubli
  const omar = await account('omar@etranger.ma', { firstName: 'Omar', organizationName: 'Cabinet Rival' });
  const labRival = await account('labo@etranger.ma', { firstName: 'Omar', accountType: 'lab', organizationName: 'Labo Rival' });
  for (const [type, name] of [['lab', 'Labo Omar'], ['training_org', 'Organisme Omar']] as const) await createOrg(db, { ownerId: omar.id, type, name } as never, ventes.id);
  for (const e of [omar, labRival]) etrangers.push({ cookie: e.a.jar.getCookies({ domain: '127.0.0.1', path: '/api/auth', secure: false, script: false }).toValueString(), csrf: e.csrf });
  await flushOutbox();
}, 180_000);
afterAll(() => rm('./storage-test', { recursive: true, force: true }));

let n = 0;
/** Des milliers d'appels par le même compte, compté par compte : la limite globale n'est pas l'objet de cet essai (rate-limit*.test.ts). */
const sansLimite = async () => void (n % 200 === 0 && (await resetLoginCodeLimitsForTests()));
const ip = () => `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n++ & 255}`;
/** Réussit sans défaut avec l'identifiant d'un autre : gestes d'un client sur une fiche publiée, et réponses vides (« aucune candidature »). */
const PERMIS = [
  'GET /api/academy/courses/{id}/contact-notice',
  'POST /api/career/jobs/{id}/apply',
  'GET /api/career/jobs/{id}/my-application',
  'POST /api/immo/listings/{id}/contact',
  'POST /api/immo/listings/{id}/favorite',
  'DELETE /api/immo/listings/{id}/favorite',
  'POST /api/immo/listings/{id}/report',
  // Marque ses propres notifications : l'identifiant d'un autre est ignoré (contrôlé par l'état de la base)
  'POST /api/notifications/read',
  'POST /api/supply/cart/items',
  'POST /api/supply/wishlist/{productId}',
  'DELETE /api/supply/wishlist/{productId}',
  // Mandat de vente accompagné : demande à Wisal sur une cession publiée
  'POST /api/transfer/listings/{id}/finance',
];
const image = jpeg();

async function essayer(e: Etranger, r: Route, valeurs: string[], id: string) {
  await sansLimite();
  let i = 0;
  const url = r.chemin.replace(/\{\w+\}/g, () => encodeURIComponent(valeurs[Math.min(i++, valeurs.length - 1)]!));
  const q = request(app)[r.methode](url).set('Cookie', e.cookie).set('X-CSRF-Token', e.csrf).set('X-Forwarded-For', ip());
  if (r.methode === 'get') return q;
  if (r.fichier) {
    const champ = Object.entries(r.corps?.properties ?? {}).find(([, p]) => JSON.stringify(p).includes('binary'))?.[0] ?? 'file';
    return champ === 'photos' ? q.attach(champ, await image, 'p.jpg') : q.attach(champ, PDF, 'x.pdf');
  }
  return q.send((r.corps ? remplir(r.corps, { tout: true, uuid: id }) : {}) as object);
}

it('aucun compte étranger ne lit ni ne change les données d’un autre', async () => {
  const cles = [...avant.keys()].map((k) => k.split(' ') as [string, string]);
  const tables = [...new Set(cles.map(([t]) => t))].filter((t) => !/taxonomy|setting|lead_stages|lost_reasons|audit|email|consent_texts|staff|session|trusted|otp|recovery/.test(t));
  const de = (t: string, n: number) => cles.filter(([x]) => x === t).map(([, id]) => id).slice(0, n);
  expect(tables).toEqual(expect.arrayContaining(['access_requests', 'cabinet_projects', 'cabinet_project_items', 'conversations', 'documents', 'job_applications', 'lab_orders', 'leads', 'listings', 'project_forwards', 'project_requests', 'saved_searches', 'supply_orders', 'supply_quotes', 'academy_registrations', 'organization_invitations']));
  // Toutes les annonces et pièces ; ailleurs deux lignes suffisent
  const simples = [...tables.flatMap((t) => de(t, ['listings', 'documents', 'leads', 'organizations'].includes(t) ? 99 : 2)), ...autresCles].map((x) => [x]);
  const paires = ['listings', 'leads', 'lab_orders', 'organizations', 'project_requests', 'project_forwards', 'pro_profiles'].flatMap((p) => de(p, 99).flatMap((x) => ['documents', 'listing_photos', 'organization_invitations', 'access_requests', 'project_forwards', 'users', 'partners', 'pro_photos'].flatMap((t) => de(t, 99)).map((y) => [x, y])));
  const vus = { ouverts: new Set<string>(), fuites: new Set<string>(), pannes: new Set<string>(), freines: new Set<string>() };
  const cibles = routes.filter((r) => r.acces !== 'equipe' && r.chemin.startsWith('/api/') && !r.chemin.startsWith('/api/auth/') && r.cle !== 'DELETE /api/account' && (r.chemins.length || JSON.stringify(remplir(r.corps ?? {}, { tout: true, uuid: 'UUID' })).includes('UUID')));
  for (const [rang, e] of etrangers.entries())
    for (const r of cibles.filter((x) => rang === 0 || x.chemin.startsWith('/api/lab/')))
      for (const v of r.chemins.length > 1 ? paires : simples) {
        const res = await essayer(e, r, v, v.at(-1)!);
        // 503 : géocodeur absent en essai
        if (res.status === 500) vus.pannes.add(`${r.cle} ${res.text.slice(0, 200)}`);
        if (res.status === 429) vus.freines.add(r.cle);
        if (res.status < 400 && !PERMIS.includes(r.cle)) vus.ouverts.add(`${r.cle} <- ${cles.find(([, id]) => id === v[0])?.[0]} : ${res.status}`);
        if (new RegExp(`${SECRET}|(amal|salma|repreneur|invite|labo|archi)@example|661234567|661 23 45 67`).test(res.text)) vus.fuites.add(`${r.cle} : ${res.text.slice(0, 300)}`);
      }
  const apres = await etat();
  const changes = [...avant].filter(([k, h]) => apres.get(k) !== h).map(([k]) => k.split(' ')[0]!);
  expect({ ...Object.fromEntries(Object.entries(vus).map(([k, x]) => [k, [...x]])), changes: [...new Set(changes)] }).toEqual({ ouverts: [], fuites: [], pannes: [], freines: [], changes: [] });
}, 300_000);
