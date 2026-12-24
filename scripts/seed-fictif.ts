/**
 * DONNÉES FICTIVES — développement et tests de bout en bout UNIQUEMENT, jamais en production.
 *
 * Remplit les rubriques encore vides d'une base de développement pour valider les parcours (décision de Marouane du 18/12/2026) :
 * Campus (stages, premiers emplois, événements, guides), Emploi, Formation, Laboratoires, Actualités, Fournitures.
 * Tout est marqué « (fictif) » dans les titres et noms, et rattaché à des comptes `@fictif.wisal.test`,
 * pour être reconnu d'un coup d'œil et supprimé d'une commande.
 *
 *   npm run seed:fictif-dev              crée ce qui manque (relançable sans doublon)
 *   npm run seed:fictif-dev -- --supprimer   supprime toutes les données fictives
 *
 * Garde-fous : refusé si NODE_ENV n'est pas « development » ou « test », et si la base n'est pas locale.
 * Le worker doit tourner pour que les droits OpenFGA (outbox) des offres soient appliqués.
 */
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import sharp from 'sharp';
import { and, eq, inArray, like, sql } from 'drizzle-orm';
import { env } from '../src/config/env.js';
import { db, pool } from '../src/db/client.js';
import {
  academyCourses,
  academySessions,
  campusEvents,
  cmsPages,
  labProfiles,
  listings,
  memberships,
  organizations,
  taxonomyTerms,
  supplyProductImages,
  supplyProducts,
  supplyShippingCities,
  supplyVariants,
  users,
} from '../src/db/schema.js';
import { hashPassword } from '../src/modules/auth/password.js';
import { createJobSchema } from '../src/modules/career/career.schema.js';
import { cleanHtml } from '../src/modules/cms/cms.schema.js';
import { createPage, setPublication } from '../src/modules/cms/cms.service.js';
import { createListing } from '../src/modules/listings/listings.service.js';
import { processImage } from '../src/modules/uploads/images.js';
import { storage } from '../src/shared/storage/storage.js';
import { generateReferralCode, generateToken } from '../src/shared/utils/crypto.js';

// ------------------------------------------------------------------ garde-fous
const host = new URL(env.DATABASE_URL).hostname;
if (env.NODE_ENV !== 'development' && env.NODE_ENV !== 'test') {
  process.stderr.write(`Refusé : données fictives interdites hors développement (NODE_ENV=${env.NODE_ENV}).\n`);
  process.exit(1);
}
if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)) {
  process.stderr.write(`Refusé : la base « ${host} » n'est pas locale. Les données fictives ne vont que dans une base de développement.\n`);
  process.exit(1);
}

const DOMAIN = 'fictif.wisal.test';
const TAG = '(fictif)';
const NOTE = '<p><em>Données fictives de démonstration : cette offre n’existe pas.</em></p>';
const ok = (s: string) => process.stdout.write(`✔ ${s}\n`);
const day = (n: number) => new Date(Date.now() + n * 86_400_000);
const ymd = (d: Date) => d.toISOString().slice(0, 10);

// ------------------------------------------------------------------ suppression
if (process.argv.includes('--supprimer')) {
  const fake = await db.select({ id: users.id }).from(users).where(like(users.email, `%@${DOMAIN}`));
  const ids = fake.map((u) => u.id);
  const orgIds = ids.length ? (await db.select({ id: memberships.organizationId }).from(memberships).where(inArray(memberships.userId, ids))).map((m) => m.id) : [];
  await db.transaction(async (tx) => {
    if (ids.length) {
      await tx.delete(listings).where(inArray(listings.ownerId, ids));
      const courses = await tx.select({ id: academyCourses.id }).from(academyCourses).where(inArray(academyCourses.createdById, ids));
      if (courses.length) {
        await tx.delete(academySessions).where(inArray(academySessions.courseId, courses.map((c) => c.id)));
        await tx.delete(academyCourses).where(inArray(academyCourses.id, courses.map((c) => c.id)));
      }
      await tx.delete(cmsPages).where(and(inArray(cmsPages.updatedById, ids), like(cmsPages.slug, 'fictif-%')));
    }
    await tx.delete(campusEvents).where(like(campusEvents.slug, 'fictif-%'));
    const prods = await tx.select({ id: supplyProducts.id }).from(supplyProducts).where(like(supplyProducts.slug, 'fictif-%'));
    if (prods.length) await tx.delete(supplyProducts).where(inArray(supplyProducts.id, prods.map((p) => p.id)));
    await tx.delete(taxonomyTerms).where(and(eq(taxonomyTerms.scheme, 'supply.category'), like(taxonomyTerms.slug, 'fictif-%')));
    if (orgIds.length) {
      await tx.delete(memberships).where(inArray(memberships.organizationId, orgIds));
      await tx.delete(organizations).where(inArray(organizations.id, orgIds));
    }
    if (ids.length) await tx.delete(users).where(inArray(users.id, ids));
  });
  ok(`données fictives supprimées (${ids.length} comptes ${DOMAIN})`);
  await pool.end();
  process.exit(0);
}

// ------------------------------------------------------------------ comptes et structures fictifs
const password = await hashPassword(generateToken(24)); // aucun mot de passe connu : comptes non utilisables pour se connecter
async function account(local: string, firstName: string, lastName: string, accountType: 'practitioner' | 'lab' | 'training_org' | 'candidate', org?: { type: 'cabinet' | 'lab' | 'training_org'; name: string; city: string }) {
  const email = `${local}@${DOMAIN}`;
  let [u] = await db.select().from(users).where(eq(users.email, email));
  if (!u) {
    [u] = await db
      .insert(users)
      .values({ email, passwordHash: password, firstName, lastName, phone: '+212600000000', accountType, status: 'active', emailVerifiedAt: new Date(), referralCode: generateReferralCode(), termsAcceptedAt: new Date(), termsVersion: 'fictif' })
      .returning();
  }
  let orgId: string | null = null;
  if (org) {
    const [m] = await db.select({ id: memberships.organizationId }).from(memberships).where(eq(memberships.userId, u!.id)).limit(1);
    if (m) orgId = m.id;
    else {
      const [o] = await db.insert(organizations).values({ type: org.type, name: `${org.name} ${TAG}`, city: org.city, verificationStatus: 'approved', verifiedAt: new Date() }).returning({ id: organizations.id });
      await db.insert(memberships).values({ userId: u!.id, organizationId: o!.id, role: 'owner' });
      orgId = o!.id;
    }
  }
  return { user: u!, orgId };
}

const casa = await account('cabinet.atlas', 'Nadia', 'Benjelloun', 'practitioner', { type: 'cabinet', name: 'Cabinet dentaire Atlas', city: 'Casablanca' });
const rabat = await account('centre.orangers', 'Youssef', 'El Idrissi', 'practitioner', { type: 'cabinet', name: 'Centre dentaire Les Orangers', city: 'Rabat' });
const marrakech = await account('cabinet.palmeraie', 'Leïla', 'Amrani', 'practitioner', { type: 'cabinet', name: 'Cabinet de la Palmeraie', city: 'Marrakech' });
const redaction = await account('redaction', 'Rédaction', 'Fictive', 'candidate');

// ------------------------------------------------------------------ Emploi + Campus (stages et premiers emplois)
type Job = { by: typeof casa; transaction: string; category: string; title: string; city: string; district?: string; level: string; schedule: string; price?: number; salaryMax?: number; period?: string; start?: number; end?: number; text: string };
const JOBS: Job[] = [
  { by: casa, transaction: 'internship', category: 'dentist', title: 'Stage de fin d’études en omnipratique', city: 'Casablanca', district: 'Maârif', level: 'student', schedule: 'full_time', start: 20, end: 110, text: 'Cabinet de trois fauteuils qui accueille un(e) étudiant(e) de sixième année pour un stage encadré : consultations, soins conservateurs, assistance en chirurgie et tenue du dossier patient. Tutorat quotidien par le praticien titulaire.' },
  { by: rabat, transaction: 'internship', category: 'dental_assistant', title: 'Stage d’assistant(e) dentaire en centre pluridisciplinaire', city: 'Rabat', district: 'Agdal', level: 'student', schedule: 'full_time', start: 15, end: 75, text: 'Stage pratique de deux mois pour élève assistant(e) : préparation des plateaux, stérilisation, accueil des patients et assistance au fauteuil, au sein d’un centre de cinq praticiens.' },
  { by: marrakech, transaction: 'internship', category: 'prosthetist', title: 'Stage de prothésiste au cabinet (laboratoire intégré)', city: 'Marrakech', level: 'student', schedule: 'part_time', start: 30, end: 120, text: 'Stage en laboratoire intégré au cabinet : coulée des modèles, montage de dents, finitions résine et initiation à la CFAO. Trois jours par semaine, encadré par le prothésiste du cabinet.' },
  { by: casa, transaction: 'internship', category: 'secretary', title: 'Stage d’accueil et de secrétariat médical', city: 'Casablanca', district: 'Gauthier', level: 'student', schedule: 'part_time', start: 10, end: 70, text: 'Stage d’accueil : prise de rendez-vous, gestion de l’agenda, relances patients et préparation des dossiers de prise en charge. Idéal pour une formation de secrétariat médical.' },
  { by: rabat, transaction: 'cdi', category: 'dentist', title: 'Chirurgien-dentiste débutant(e) en CDI', city: 'Rabat', district: 'Hay Riad', level: 'junior', schedule: 'full_time', price: 12000, salaryMax: 16000, text: 'Centre dentaire qui recrute un(e) jeune diplômé(e) en omnipratique, avec accompagnement par un praticien senior pendant les six premiers mois, plateau technique récent et formation continue prise en charge.' },
  { by: marrakech, transaction: 'cdd', category: 'dental_assistant', title: 'Assistant(e) dentaire débutant(e), CDD de six mois', city: 'Marrakech', level: 'junior', schedule: 'full_time', price: 4000, salaryMax: 4800, start: 21, text: 'Premier poste d’assistant(e) dentaire : assistance au fauteuil, stérilisation et accueil. Formation interne aux protocoles du cabinet dès l’arrivée.' },
  { by: casa, transaction: 'collaboration', category: 'dentist', title: 'Collaboration libérale pour jeune praticien(ne)', city: 'Casablanca', district: 'Racine', level: 'junior', schedule: 'part_time', price: 30, period: 'percent', text: 'Collaboration libérale trois jours par semaine dans un cabinet à forte patientèle, rétrocession sur honoraires, agenda déjà rempli et secrétariat partagé.' },
  { by: rabat, transaction: 'shift', category: 'secretary', title: 'Secrétaire médicale débutante, temps partiel', city: 'Rabat', level: 'junior', schedule: 'part_time', price: 3000, salaryMax: 3500, text: 'Poste à temps partiel (après-midi) pour l’accueil des patients, la facturation et le suivi des rendez-vous. Première expérience bienvenue, formation au logiciel du cabinet assurée.' },
  { by: casa, transaction: 'cdi', category: 'orthodontist', title: 'Orthodontiste confirmé(e) pour un nouveau fauteuil', city: 'Casablanca', district: 'Anfa', level: 'experienced', schedule: 'full_time', price: 25000, salaryMax: 35000, text: 'Ouverture d’un fauteuil dédié à l’orthodontie : traitements multi-attaches et aligneurs, scanner intra-oral sur place, patientèle adressée par les omnipraticiens du cabinet.' },
  { by: marrakech, transaction: 'replacement', category: 'dentist', title: 'Remplacement d’été en omnipratique (juillet-août)', city: 'Marrakech', level: 'experienced', schedule: 'full_time', price: 1500, period: 'day', start: 190, end: 250, text: 'Remplacement de deux mois pendant les congés du titulaire, avec assistante présente et agenda planifié. Logement possible à proximité du cabinet.' },
];

let jobsCreated = 0;
for (const j of JOBS) {
  const title = `${j.title} ${TAG}`;
  const [exists] = await db.select({ id: listings.id }).from(listings).where(and(eq(listings.title, title), eq(listings.rubric, 'career')));
  if (exists) continue;
  const input = createJobSchema.parse({
    transaction: j.transaction,
    category: j.category,
    title,
    description: `${j.text}\n\nDonnées fictives de démonstration : cette offre n’existe pas.`,
    city: j.city,
    ...(j.district ? { district: j.district } : {}),
    ...(j.price !== undefined ? { price: j.price } : {}),
    details: {
      experienceLevel: j.level,
      schedule: j.schedule,
      salaryPeriod: j.period ?? 'month',
      ...(j.salaryMax !== undefined ? { salaryMax: j.salaryMax } : {}),
      ...(j.start !== undefined ? { startDate: ymd(day(j.start)) } : {}),
      ...(j.end !== undefined ? { endDate: ymd(day(j.end)) } : {}),
      languages: ['fr', 'ar'],
    },
  });
  const l = await createListing(db, 'career', j.by.user.id, input as never);
  await db.update(listings).set({ status: 'published', publishedAt: new Date(), expiresAt: day(60) }).where(eq(listings.id, l.id));
  jobsCreated++;
}
ok(`Emploi et Campus : ${jobsCreated} offre(s) créée(s) (dont stages et premiers emplois), ${JOBS.length - jobsCreated} déjà présente(s)`);

// ------------------------------------------------------------------ Campus : événements
const EVENTS = [
  { slug: 'fictif-forum-installation-casablanca', title: 'Forum de l’installation des jeunes dentistes', kind: 'fair', city: 'Casablanca', venue: 'Centre de conférences (fictif)', in: 25, hours: 8, organizer: 'Association fictive des jeunes dentistes', text: 'Une journée pour rencontrer banques, fournisseurs et cabinets qui recrutent, avec des ateliers sur le choix du local et le financement de l’équipement.' },
  { slug: 'fictif-portes-ouvertes-centre-rabat', title: 'Journée portes ouvertes d’un centre dentaire', kind: 'open_day', city: 'Rabat', venue: 'Centre dentaire Les Orangers (fictif)', in: 12, hours: 5, organizer: 'Centre dentaire Les Orangers (fictif)', text: 'Visite des salles de soins et du laboratoire, présentation des postes de stage et d’assistant(e) ouverts, échanges avec l’équipe.' },
  { slug: 'fictif-journee-scientifique-endodontie', title: 'Journée scientifique : endodontie au quotidien', kind: 'congress', city: 'Marrakech', venue: 'Salle des congrès (fictif)', in: 40, hours: 7, organizer: 'Société savante fictive', text: 'Conférences et cas cliniques sur la mise en forme canalaire et l’obturation, avec une session réservée aux étudiants.' },
  { slug: 'fictif-atelier-cv-entretien', title: 'Atelier CV et entretien pour assistant(e)s dentaires', kind: 'workshop', city: 'Casablanca', venue: 'En ligne', in: 8, hours: 2, organizer: 'Wisal (démonstration)', text: 'Deux heures pour préparer un CV clair et un entretien d’embauche en cabinet : questions fréquentes, mise en situation et conseils de recruteurs.' },
];
let eventsCreated = 0;
for (const e of EVENTS) {
  const [exists] = await db.select({ id: campusEvents.id }).from(campusEvents).where(eq(campusEvents.slug, e.slug));
  if (exists) continue;
  const startsAt = day(e.in);
  startsAt.setUTCHours(9, 0, 0, 0);
  await db.insert(campusEvents).values({ slug: e.slug, title: `${e.title} ${TAG}`, kind: e.kind, description: `${e.text} Données fictives de démonstration.`, city: e.city, venue: e.venue, startsAt, endsAt: new Date(startsAt.getTime() + e.hours * 3600_000), organizer: e.organizer, status: 'published', createdById: redaction.user.id });
  eventsCreated++;
}
ok(`Campus : ${eventsCreated} événement(s) créé(s), ${EVENTS.length - eventsCreated} déjà présent(s)`);

// ------------------------------------------------------------------ Campus : guides (CMS) et Actualités
const GUIDES = [
  { slug: 'fictif-reussir-son-premier-stage-en-cabinet', title: 'Réussir son premier stage en cabinet dentaire', excerpt: 'Préparer son arrivée, trouver sa place au fauteuil et repartir avec une recommandation.', html: '<p>Un stage réussi se prépare avant le premier jour : renseignez-vous sur le cabinet, ses horaires et les actes pratiqués.</p><h2>Les premiers jours</h2><ul><li>Observer avant d’agir.</li><li>Noter les protocoles d’hygiène du cabinet.</li><li>Demander un point hebdomadaire avec le tuteur.</li></ul>' },
  { slug: 'fictif-preparer-son-installation-apres-le-diplome', title: 'Préparer son installation après le diplôme', excerpt: 'Collaboration, reprise ou création : les questions à se poser avant de se lancer.', html: '<p>Trois chemins s’offrent au jeune diplômé : collaborer, reprendre un cabinet ou en créer un.</p><h2>Les étapes</h2><ul><li>Évaluer son budget et sa capacité d’emprunt.</li><li>Choisir la ville et le quartier.</li><li>Comparer local nu et cabinet équipé.</li></ul>' },
];
let guidesCreated = 0;
for (const g of GUIDES) {
  const [exists] = await db.select({ id: cmsPages.id }).from(cmsPages).where(and(eq(cmsPages.type, 'guide'), eq(cmsPages.slug, g.slug)));
  if (exists) continue;
  const page = await createPage(db, { type: 'guide', slug: g.slug, title: `${g.title} ${TAG}`, excerpt: g.excerpt, rubric: 'campus', city: null, blocks: [{ type: 'rich_text', html: cleanHtml(g.html + NOTE) }], seo: { noindex: true } } as never, redaction.user.id);
  await setPublication(db, page.id, 'publish', undefined, redaction.user.id);
  guidesCreated++;
}
ok(`Campus : ${guidesCreated} guide(s) créé(s), ${GUIDES.length - guidesCreated} déjà présent(s)`);
// Actualités : articles de démonstration du dépôt (idempotents). Node direct : npx n'est pas exécutable ainsi sous Windows
ok(execFileSync(process.execPath, ['--import', 'tsx', 'scripts/seed-media.ts'], { encoding: 'utf8', env: process.env }).trim().split('\n').pop() ?? 'Actualités');

// ------------------------------------------------------------------ Formation
const org = await account('organisme.formation', 'Samir', 'Chraibi', 'training_org', { type: 'training_org', name: 'Institut de formation dentaire', city: 'Casablanca' });
const COURSES = [
  { slug: 'fictif-implantologie-premiers-pas', title: 'Implantologie : premiers pas au cabinet', theme: 'implantologie', format: 'in_person', audiences: ['dentist'], level: 'beginner', hours: 14, city: 'Casablanca', price: 4500, in: 30 },
  { slug: 'fictif-assistanat-sterilisation', title: 'Assistant(e) dentaire : stérilisation et traçabilité', theme: 'hygiene', format: 'in_person', audiences: ['assistant', 'student'], level: 'all', hours: 7, city: 'Rabat', price: 900, in: 18 },
  { slug: 'fictif-aligneurs-en-ligne', title: 'Aligneurs : poser l’indication et suivre le traitement', theme: 'orthodontie', format: 'live_online', audiences: ['dentist'], level: 'intermediate', hours: 6, city: null, price: 0, in: 22 },
  { slug: 'fictif-urgences-au-cabinet', title: 'Urgences médicales au cabinet dentaire', theme: 'urgences', format: 'in_person', audiences: ['dentist', 'assistant'], level: 'all', hours: 7, city: 'Marrakech', price: 1200, in: 45 },
];
let coursesCreated = 0;
for (const c of COURSES) {
  const [exists] = await db.select({ id: academyCourses.id }).from(academyCourses).where(eq(academyCourses.slug, c.slug));
  if (exists) continue;
  const [course] = await db
    .insert(academyCourses)
    .values({
      slug: c.slug,
      organizationId: org.orgId,
      createdById: org.user.id,
      title: `${c.title} ${TAG}`,
      summary: 'Formation fictive de démonstration pour valider le parcours d’inscription.',
      // Texte brut en paragraphes (rendu du site et formulaire de l'organisme, parcours-03)
      description: 'Programme de démonstration : théorie le matin, cas pratiques l’après-midi.\n\nDonnées fictives de démonstration : cette offre n’existe pas.',
      objectives: ['Connaître les indications', 'Appliquer le protocole au cabinet'],
      theme: c.theme,
      audiences: c.audiences,
      level: c.level,
      format: c.format as 'in_person' | 'live_online',
      durationHours: c.hours,
      trainers: 'Formateur fictif',
      status: 'published',
      submittedAt: new Date(),
      publishedAt: new Date(),
    })
    .returning({ id: academyCourses.id });
  const startsAt = day(c.in);
  startsAt.setUTCHours(8, 30, 0, 0);
  await db.insert(academySessions).values({ courseId: course!.id, startsAt, endsAt: new Date(startsAt.getTime() + Math.min(c.hours, 8) * 3600_000), city: c.city, venue: c.city ? 'Salle de formation (fictif)' : null, onlineUrl: c.city ? null : 'https://exemple.invalid/classe', capacity: 20, price: c.price, registrationDeadline: day(c.in - 2) } as never);
  coursesCreated++;
}
ok(`Formation : ${coursesCreated} formation(s) créée(s), ${COURSES.length - coursesCreated} déjà présente(s)`);

// ------------------------------------------------------------------ Laboratoires
const LABS = [
  { local: 'labo.zircone', name: 'Laboratoire Zircone Plus', city: 'Casablanca', works: ['couronne', 'bridge', 'couronne_implant', 'facette'], materials: ['zircone', 'zircone_multicouche', 'disilicate_lithium'], cities: ['Casablanca', 'Mohammedia', 'Rabat'], days: 5 },
  { local: 'labo.atlas', name: 'Laboratoire Atlas Prothèse', city: 'Rabat', works: ['complete', 'partielle_metallique', 'partielle_flexible', 'reparation'], materials: ['cobalt_chrome', 'resine_acrylique', 'nylon_flexible'], cities: ['Rabat', 'Salé', 'Kénitra'], days: 7 },
  { local: 'labo.numerique', name: 'Atelier numérique dentaire', city: 'Marrakech', works: ['gouttieres_alignement', 'guide_chirurgical', 'modele_imprime', 'gouttiere_occlusale'], materials: ['resine_imprimee', 'pmma'], cities: ['Marrakech', 'Agadir'], days: 4 },
];
let labsCreated = 0;
for (const l of LABS) {
  const a = await account(l.local, 'Prothésiste', 'Fictif', 'lab', { type: 'lab', name: l.name, city: l.city });
  const [exists] = await db.select({ id: labProfiles.organizationId }).from(labProfiles).where(eq(labProfiles.organizationId, a.orgId!));
  if (exists) continue;
  await db.insert(labProfiles).values({ organizationId: a.orgId!, slug: `fictif-${l.local.replace('.', '-')}`, description: `Laboratoire fictif de démonstration (${l.city}) : travaux livrés en ${l.days} jours ouvrés, retours et ajustements inclus.`, workTypes: l.works, materials: l.materials, citiesServed: l.cities, turnaroundDays: l.days, acceptsDigital: true, published: true } as never);
  labsCreated++;
}
ok(`Laboratoires : ${labsCreated} laboratoire(s) créé(s), ${LABS.length - labsCreated} déjà présent(s)`);

// ------------------------------------------------------------------ Fournitures (seulement si le catalogue est vide : jamais de mélange avec un vrai catalogue)
const [{ n: supplyCount }] = (await db.select({ n: sql<number>`count(*)::int` }).from(supplyProducts)) as [{ n: number }];
if (supplyCount > 0) ok('Fournitures : catalogue déjà présent, rien ajouté');
else {
  // Catégories Fournitures : termes de la taxonomie (schéma « supply.category », #50)
  const cat = async (name: string, slug: string) => (await db.insert(taxonomyTerms).values({ scheme: 'supply.category', code: slug.replace(/-/g, '_'), slug, labelFr: name }).returning())[0]!;
  const hyg = await cat('Hygiène et protection', 'fictif-hygiene');
  const resto = await cat('Restauration', 'fictif-restauration');
  const ITEMS = [
    { slug: 'fictif-gants-nitrile', name: 'Gants nitrile non poudrés, boîte de 100', cat: hyg.id, price: 6500, stock: 200 },
    { slug: 'fictif-masques-iir', name: 'Masques chirurgicaux type IIR, boîte de 50', cat: hyg.id, price: 4500, stock: 120 },
    { slug: 'fictif-composite-a2', name: 'Composite universel teinte A2, seringue 4 g', cat: resto.id, price: 32000, stock: 40 },
    { slug: 'fictif-adhesif-universel', name: 'Adhésif universel, flacon 5 ml', cat: resto.id, price: 41000, stock: 0 },
  ];
  for (const [i, it] of ITEMS.entries()) {
    const [p] = await db.insert(supplyProducts).values({ slug: it.slug, name: `${it.name} ${TAG}`, brand: 'Marque fictive', categoryId: it.cat, description: cleanHtml(`<p>Produit fictif de démonstration.</p>`), status: 'active', featured: i === 0 } as never).returning({ id: supplyProducts.id });
    await db.insert(supplyVariants).values({ productId: p!.id, sku: `FICTIF-${i + 1}`, label: 'Unité', priceCents: it.price, stock: it.stock, position: 0 } as never);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900"><rect width="900" height="900" fill="#ECE7DF"/><rect x="250" y="220" width="400" height="460" rx="24" fill="#C2410C" opacity="0.85"/><rect x="300" y="300" width="300" height="80" rx="10" fill="#fff"/></svg>`;
    const img = await processImage(await sharp(Buffer.from(svg)).png().toBuffer());
    const key = `supply/${p!.id}/${randomUUID()}`;
    await storage.put('public', `${key}-lg.webp`, img.large, 'image/webp');
    await storage.put('public', `${key}-sm.webp`, img.small, 'image/webp');
    await db.insert(supplyProductImages).values({ productId: p!.id, storageKey: key, width: img.width, height: img.height, position: 0 });
  }
  const [{ n: cities }] = (await db.select({ n: sql<number>`count(*)::int` }).from(supplyShippingCities)) as [{ n: number }];
  if (cities === 0) await db.insert(supplyShippingCities).values([{ city: 'Casablanca', feeCents: 3000 }, { city: 'Rabat', feeCents: 4000 }, { city: 'Marrakech', feeCents: 5000 }] as never);
  ok(`Fournitures : ${ITEMS.length} produits fictifs créés`);
}

process.stdout.write(`Données fictives prêtes (comptes @${DOMAIN}). Pour tout supprimer : npm run seed:fictif-dev -- --supprimer\n`);
await pool.end();
// Redis (files de tâches importées par les services) garde le processus ouvert : sortie explicite
process.exit(0);
