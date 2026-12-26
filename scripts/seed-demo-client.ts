/**
 * DONNÉES D'EXEMPLE « DÉMO CLIENT » (décision de Marouane du 18/12/2026).
 *
 * Remplit chaque rubrique avec 3 à 5 exemples par catégorie (voir docs/demo-donnees-exemple.md), pour valider
 * création, modification, suppression et montrer Wisal au client avant le lancement.
 * Tout est marqué `is_example` (badge « Exemple » sur le site et dans l'admin) et rattaché à des comptes
 * @exemple.wisal.ma qui ne reçoivent jamais d'email. Les comptes d'exemple n'ont pas de mot de passe connu, sauf
 * un compte de démonstration par profil (mot de passe aléatoire + application d'authentification), écrits
 * uniquement dans un fichier local non versionné (DEMO_ACCOUNTS_FILE, droits 600).
 *
 *   npm run seed:demo                  crée ce qui manque (relançable sans doublon)
 *   npm run seed:demo -- --supprimer   supprime toutes les données d'exemple (même chose que le bouton de l'admin)
 *
 * Garde-fous : en développement / test, base locale uniquement. En production, refusé sauf instance de démonstration
 * explicitement autorisée (DEMO_DATA_ALLOWED=true) dont l'adresse n'est pas celle du site public wisal.ma.
 */
import { randomBytes, randomInt } from 'node:crypto';
import { chmodSync, existsSync, writeFileSync } from 'node:fs';
import PDFDocument from 'pdfkit';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { env } from '../src/config/env.js';
import { db, pool } from '../src/db/client.js';
import {
  academyCourses,
  academySessions,
  campusEvents,
  cmsPages,
  equipCategories,
  inspirations,
  jobApplications,
  labOrderEvents,
  labOrders,
  labProfiles,
  leadStages,
  leads,
  listingPromotions,
  listings,
  mediaCategories,
  memberships,
  organizations,
  products,
  proProfiles,
  supplyCategories,
  taxonomyTerms,
  supplyFlashSales,
  supplyProducts,
  supplyPromoCodes,
  users,
} from '../src/db/schema.js';
import { createCourseSchema, createSessionSchema } from '../src/modules/academy/academy.schema.js';
import { hashPassword } from '../src/modules/auth/password.js';
import { enqueueTuples, orgRef, PLATFORM, userRef } from '../src/modules/authz/authz.service.js';
import { writeTuples } from '../src/modules/authz/fga.js';
import { apply, upsertProfile as upsertCandidate } from '../src/modules/career/career.service.js';
import { campusEventSchema, createJobSchema, profileSchema } from '../src/modules/career/career.schema.js';
import { cleanHtml } from '../src/modules/cms/cms.schema.js';
import { createPage, setPublication, uploadMedia } from '../src/modules/cms/cms.service.js';
import { purgeExamples, totalOf } from '../src/modules/demo/demo.service.js';
import { createProfile as createProProfile, createInspiration, createProject, setInspirationImage, addProPhotos } from '../src/modules/designbuild/designbuild.service.js';
import { createProfileSchema, createProjectSchema, inspirationSchema } from '../src/modules/designbuild/designbuild.schema.js';
import { addProductPhotos, createProduct } from '../src/modules/equip/equip.service.js';
import { createProductSchema, resaleSchema } from '../src/modules/equip/equip.schema.js';
import { financeRequestSchema } from '../src/modules/finance/finance.schema.js';
import { createImmoSchema } from '../src/modules/immo/immo.schema.js';
import { addLabPhoto, createOrder } from '../src/modules/lab/lab.service.js';
import { createOrderSchema, labProfileSchema } from '../src/modules/lab/lab.schema.js';
import { createLead } from '../src/modules/leads/leads.service.js';
import { resolveStaffTags, resolveUserTags, setContentTags } from '../src/modules/tags/tags.service.js';
import { addPhotos, createListing } from '../src/modules/listings/listings.service.js';
import { setMeta } from '../src/modules/media/media.service.js';
import { createPromotion } from '../src/modules/promotions/promotions.service.js';
import * as supplyAdmin from '../src/modules/supply/supply.admin.js';
import { categoryInput, flashInput, productInput as supplyProductInput, promoInput } from '../src/modules/supply/supply.schema.js';
import { createTransferSchema } from '../src/modules/transfer/transfer.schema.js';
import { roomRef } from '../src/modules/transfer/transfer.service.js';
import { demoDataRefusal, EXAMPLE_EMAIL_DOMAIN } from '../src/shared/example-data.js';
import { closeSiteQueue } from '../src/shared/revalidate.js';
import { generateReferralCode, generateToken } from '../src/shared/utils/crypto.js';
import { encryptSecret, newTotpSecret, otpauthUri } from '../src/shared/utils/totp.js';
import * as D from './demo-client/data.js';
import { illustration } from './demo-client/images.js';

// ------------------------------------------------------------------ garde-fous
const refusal = demoDataRefusal({ NODE_ENV: env.NODE_ENV, DATABASE_URL: env.DATABASE_URL, WEB_URL: env.WEB_URL, API_PUBLIC_URL: env.API_PUBLIC_URL, DEMO_DATA_ALLOWED: process.env.DEMO_DATA_ALLOWED });
if (refusal) {
  process.stderr.write(`${refusal}\n`);
  process.exit(1);
}

const ok = (s: string) => process.stdout.write(`✔ ${s}\n`);
const DAY = 86_400_000;
const day = (n: number) => new Date(Date.now() + n * DAY);
const ymd = (d: Date) => d.toISOString().slice(0, 10);
// ------------------------------------------------------------------ tags communs (vocabulaire géré par l'équipe, GET /api/tags)
/** Compétences (facette skill) et spécialité par défaut selon le métier de l'offre ou du candidat. */
const SKILLS_BY_PROFESSION: Record<string, string[]> = {
  dental_assistant: ['aide-operatoire-a-quatre-mains', 'sterilisation-et-tracabilite'],
  secretary: ['accueil-et-prise-de-rendez-vous', 'facturation-amo-et-mutuelles', 'logiciel-de-gestion-de-cabinet'],
  dentist: ['empreinte-optique'],
  orthodontist: ['pose-daligneurs', 'empreinte-optique'],
  oral_surgeon: ['radiologie-numerique-et-cone-beam'],
  radiology_tech: ['radiologie-numerique-et-cone-beam'],
  prosthetist: ['empreinte-optique'],
  practice_manager: ['logiciel-de-gestion-de-cabinet', 'facturation-amo-et-mutuelles'],
  other: ['sterilisation-et-tracabilite'],
};
const SPECIALTY_BY_PROFESSION: Record<string, string[]> = { orthodontist: ['orthodontics'], oral_surgeon: ['surgery', 'implantology'], pediatric_dentist: ['pediatric'], prosthetist: ['prosthodontics'] };
const specialtiesFor = (profession: string, explicit?: string[]) => (explicit?.length ? explicit : (SPECIALTY_BY_PROFESSION[profession] ?? ['general']));
const specialtyKeys = (list: string[]) => list.map((k) => `career.specialty:${k}`);
/** Tags des formations selon le thème (spécialités, thèmes, compétences). */
const COURSE_TAGS: Record<string, string[]> = {
  implantologie: ['implantologie', 'radiologie-numerique-et-cone-beam'],
  hygiene: ['sterilisation-et-tracabilite', 'hygiene-et-asepsie'],
  urgences: ['urgences-au-cabinet'],
  esthetique: ['esthetique-dentaire'],
  orthodontie: ['orthodontie', 'pose-daligneurs'],
  gestion: ['gestion-du-cabinet', 'logiciel-de-gestion-de-cabinet'],
  radiologie: ['imagerie-et-radioprotection', 'radiologie-numerique-et-cone-beam'],
  pedodontie: ['pedodontie'],
  endodontie: ['endodontie'],
  parodontologie: ['parodontologie'],
  prothese: ['prothese', 'empreinte-optique'],
  chirurgie: ['chirurgie-orale'],
};
/** Usages cliniques (facette clinical_use) des catégories de fournitures. */
const SUPPLY_TAGS: Record<string, string[]> = {
  'exemple-hygiene-protection': ['protection-individuelle', 'sterilisation'],
  'exemple-restauration-collage': ['restauration-composite', 'collage'],
  'exemple-endodontie': ['traitement-canalaire'],
  'exemple-empreintes': ['empreintes'],
};

const NOTE = 'Annonce d’exemple publiée pour la démonstration de Wisal : elle ne correspond à aucune offre réelle.';
const finish = async (code = 0) => {
  await closeSiteQueue().catch(() => undefined);
  await pool.end();
  process.exit(code);
};

// ------------------------------------------------------------------ suppression
if (process.argv.includes('--supprimer')) {
  const r = await purgeExamples(db, { actorId: null });
  ok(`données d’exemple supprimées : ${totalOf(r.deleted)} élément(s), ${r.files} fichier(s)`);
  await finish();
}

// ------------------------------------------------------------------ comptes
const accountsFile = process.env.DEMO_ACCOUNTS_FILE ?? 'comptes-demo.txt';
const lockedPassword = await hashPassword(generateToken(32)); // mot de passe inconnu de tous
type Acc = { user: typeof users.$inferSelect; orgId: string | null };
const acc = new Map<string, Acc>();

/**
 * Droits OpenFGA du propriétaire d'une structure : écrits tout de suite (les services vérifient l'accès) ET mis dans
 * l'outbox, pour qu'une reconstruction du store à partir de l'outbox (OpenFGA en mémoire redémarré) les retrouve.
 */
async function grantOwner(userId: string, orgId: string) {
  const tuples = [
    { user: PLATFORM, relation: 'platform', object: orgRef(orgId) },
    { user: userRef(userId), relation: 'owner', object: orgRef(orgId) },
  ];
  await writeTuples(tuples, []);
  await enqueueTuples(db, { writes: tuples });
}

async function ensureAccount(local: string, firstName: string, lastName: string, accountType: string, org?: { type: string; name: string; city: string }): Promise<Acc> {
  const email = `${local}@${EXAMPLE_EMAIL_DOMAIN}`;
  let [u] = await db.select().from(users).where(eq(users.email, email));
  if (!u) {
    [u] = await db
      .insert(users)
      .values({ email, passwordHash: lockedPassword, firstName, lastName, phone: `+2126${String(randomInt(10_000_000, 99_999_999))}`, accountType: accountType as 'practitioner', status: 'active', emailVerifiedAt: new Date(), referralCode: generateReferralCode(), termsAcceptedAt: new Date(), termsVersion: 'exemple', isExample: true })
      .returning();
  }
  let orgId: string | null = null;
  if (org) {
    const [m] = await db.select({ id: memberships.organizationId }).from(memberships).where(eq(memberships.userId, u!.id)).limit(1);
    if (m) orgId = m.id;
    else {
      const [o] = await db.insert(organizations).values({ type: org.type as 'cabinet', name: org.name, city: org.city, verificationStatus: 'approved', verifiedAt: new Date(), isExample: true }).returning({ id: organizations.id });
      await db.insert(memberships).values({ userId: u!.id, organizationId: o!.id, role: 'owner' });
      orgId = o!.id;
    }
    await grantOwner(u!.id, orgId);
  }
  const a = { user: u!, orgId };
  acc.set(local, a);
  return a;
}

for (const a of D.EXAMPLE_ACCOUNTS) await ensureAccount(a.local, a.firstName, a.lastName, a.accountType, a.org);
for (const a of D.DEMO_ACCOUNTS) {
  const r = await ensureAccount(a.local, a.firstName, a.lastName, a.accountType, a.org);
  acc.set(a.key, r);
}
// Laboratoires et pros : un compte (et une structure) chacun
for (const l of D.LABS) if (!acc.has(l.local)) await ensureAccount(`${l.local}`, 'Prothésiste', l.name.split(' ').slice(-1)[0]!, 'lab', { type: 'lab', name: l.name, city: l.city });
const A = (k: string) => {
  const a = acc.get(k);
  if (!a) throw new Error(`Compte d’exemple inconnu : ${k}`);
  return a;
};

// Comptes de démonstration : mot de passe aléatoire + application d'authentification (aucun email n'est envoyé à ces adresses)
// Nouveaux identifiants seulement si un compte n'en a pas encore (création ou recréation après une suppression) :
// tous les identifiants sont alors régénérés et le fichier réécrit, pour qu'il ne contienne jamais de mot de passe périmé.
const fresh = !existsSync(accountsFile) || D.DEMO_ACCOUNTS.some((a) => !A(a.key).user.totpEnabledAt);
if (fresh) {
  const lines: string[] = [
    '# Comptes de démonstration Wisal (données d’exemple) — fichier local, NE PAS VERSIONNER NI PARTAGER PAR EMAIL.',
    `# Généré le ${new Date().toISOString()} par npm run seed:demo. Connexion : email + mot de passe, puis code de l’application`,
    '# d’authentification (ajouter la clé ci-dessous dans Google Authenticator, Microsoft Authenticator…).',
    '# Ces adresses ne reçoivent aucun email. Tout est supprimé par « npm run seed:demo -- --supprimer » ou le bouton de l’admin.',
    '',
  ];
  for (const a of D.DEMO_ACCOUNTS) {
    const u = A(a.key).user;
    const password = `Demo-${randomBytes(9).toString('base64url')}`;
    const secret = newTotpSecret();
    await db.update(users).set({ passwordHash: await hashPassword(password), totpSecretEnc: encryptSecret(secret), totpEnabledAt: new Date(), totpLastCounter: null }).where(eq(users.id, u.id));
    lines.push(`[${a.key}] ${a.firstName} ${a.lastName} — ${a.accountType}${a.org ? ` — ${a.org.name}` : ''}`, `  email : ${u.email}`, `  mot de passe : ${password}`, `  clé TOTP : ${secret}`, `  otpauth : ${otpauthUri(secret, u.email)}`, '');
  }
  writeFileSync(accountsFile, lines.join('\n'), { mode: 0o600 });
  chmodSync(accountsFile, 0o600);
  ok(`comptes de démonstration : ${D.DEMO_ACCOUNTS.length} identifiants écrits dans ${accountsFile} (droits 600)`);
} else ok(`comptes de démonstration : déjà présents dans ${accountsFile}`);

const coords = (city: string, i: number): [number, number] => {
  const [lat, lng] = D.CITY_COORDS[city] ?? D.CITY_COORDS.Casablanca!;
  return [lat + ((i % 5) - 2) * 0.006, lng + ((i % 3) - 1) * 0.008];
};
const exists = async (rubric: 'immo' | 'transfer' | 'career', title: string) => (await db.select({ id: listings.id }).from(listings).where(and(eq(listings.rubric, rubric), eq(listings.title, title), eq(listings.isExample, true))))[0];
async function markListing(id: string, status: 'published' | 'pending_review' | 'rejected', i: number, reason?: string) {
  await db
    .update(listings)
    .set({ isExample: true, status, publishedAt: status === 'published' ? new Date(Date.now() - i * 5 * 3600_000) : null, expiresAt: status === 'published' ? day(60) : null, rejectionReason: reason ?? null })
    .where(eq(listings.id, id));
}

// ------------------------------------------------------------------ Immo
let n = 0;
for (const [i, x] of D.IMMO.entries()) {
  if (await exists('immo', x.title)) continue;
  const [lat, lng] = coords(x.city, i);
  const input = createImmoSchema.parse({ transaction: x.t, category: x.c, title: x.title, description: `${x.text}\n\n${NOTE}`, city: x.city, district: x.district, lat, lng, locationConfirmed: true, price: x.price, priceUnit: x.unit, surfaceM2: x.m2, details: { dentalSuitable: true, ...x.d } });
  const l = await createListing(db, 'immo', A(x.by).user.id, input as never);
  if (x.status !== 'rejected') await addPhotos(db, l, [await illustration('lieu', i), await illustration('lieu', i + 1), await illustration('lieu', i + 2)]);
  await markListing(l.id, x.status ?? 'published', i, x.status === 'rejected' ? 'Ajoutez au moins trois photos et précisez les arrivées d’eau et l’électricité.' : undefined);
  n++;
}
ok(`Immo : ${n} annonce(s) créée(s) (${D.IMMO.length} au total)`);

// ------------------------------------------------------------------ Cession
n = 0;
for (const [i, x] of D.TRANSFER.entries()) {
  if (await exists('transfer', x.title)) continue;
  const input = createTransferSchema.parse({ transaction: x.t, category: x.c, title: x.title, description: `${x.text}\n\n${NOTE}`, city: x.city, ...(x.price !== undefined ? { price: x.price } : {}), details: x.d });
  const l = await createListing(db, 'transfer', A(x.by).user.id, input as never, (id) => [{ user: `listing:${id}`, relation: 'deal', object: roomRef(id) }]);
  await markListing(l.id, 'published', i);
  n++;
}
ok(`Cession : ${n} annonce(s) créée(s) (${D.TRANSFER.length} au total)`);

// ------------------------------------------------------------------ Emploi (+ stages et premiers emplois Campus)
n = 0;
for (const [i, j] of D.JOBS.entries()) {
  if (await exists('career', j.title)) continue;
  const input = createJobSchema.parse({
    transaction: j.t,
    category: j.c,
    title: j.title,
    description: `${j.text}\n\nMissions, horaires et conditions précisés lors de l’entretien. ${NOTE}`,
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
      specialties: specialtiesFor(j.c, j.specialties),
      benefits: j.benefits ?? [],
      languages: ['fr', 'ar'],
    },
  });
  const { tags: _t, ...data } = input as typeof input & { tags?: string[] };
  const l = await createListing(db, 'career', A(j.by).user.id, data as never);
  const chosen = await resolveUserTags(db, 'listing', j.tags ?? SKILLS_BY_PROFESSION[j.c] ?? []);
  await setContentTags(db, 'listing', l.id, { manual: chosen, derivedKeys: specialtyKeys(specialtiesFor(j.c, j.specialties)) });
  await markListing(l.id, 'published', i);
  n++;
}
ok(`Emploi : ${n} offre(s) créée(s) (${D.JOBS.length} au total, dont stages et premiers emplois)`);

// Candidats : profils, CV et candidatures à statuts variés
async function cvPdf(name: string, headline: string): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: 56 });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((r) => doc.on('end', () => r(Buffer.concat(chunks))));
  doc.fontSize(20).text(name).moveDown(0.5).fontSize(12).text(headline).moveDown().fontSize(10).text('CV d’exemple généré pour la démonstration de Wisal : aucune personne réelle.');
  doc.end();
  return done;
}
for (const c of D.CANDIDATES) {
  const u = A(c.who).user;
  const profession = String(c.profile.profession);
  const input = profileSchema.parse({ ...c.profile, specialties: specialtiesFor(profession, c.profile.specialties as string[] | undefined) });
  const { tags: _t, ...profile } = input as typeof input & { tags?: string[] };
  const chosen = await resolveUserTags(db, 'candidate', SKILLS_BY_PROFESSION[profession] ?? []);
  if (chosen.some((t) => t.facet === 'skill')) profile.skills = [...new Set([...profile.skills, ...chosen.filter((t) => t.facet === 'skill').map((t) => t.labelFr)])];
  const p = await upsertCandidate(db, u.id, profile as never);
  await setContentTags(db, 'candidate', p.userId, { manual: chosen, derivedKeys: specialtyKeys(profile.specialties) });
}
const jobRows = await db.select({ id: listings.id, title: listings.title, transaction: listings.transaction }).from(listings).where(and(eq(listings.rubric, 'career'), eq(listings.isExample, true), eq(listings.status, 'published')));
const jobByTitle = (t: string) => jobRows.find((r) => r.title === t)?.id;
const APPS: { who: string; job: string; status: (typeof jobApplications.$inferSelect)['status'] }[] = [
  { who: 'candidat', job: 'Assistant(e) dentaire au fauteuil en CDI', status: 'interview' },
  { who: 'candidat', job: 'Assistant(e) dentaire débutant(e), CDD de huit mois', status: 'submitted' },
  { who: 'candidat.rabat', job: 'Chirurgien-dentiste omnipraticien(ne) en CDI', status: 'shortlisted' },
  { who: 'candidat.rabat', job: 'Collaboration libérale en omnipratique, quatre jours par semaine', status: 'rejected' },
  { who: 'etudiant', job: 'Stage de fin d’études en omnipratique', status: 'viewed' },
  { who: 'candidat.fes', job: 'Stage de prothésiste au laboratoire intégré', status: 'hired' },
];
n = 0;
for (const a of APPS) {
  const jobId = jobByTitle(a.job);
  const u = A(a.who).user;
  if (!jobId) continue;
  const [already] = await db.select({ id: jobApplications.id }).from(jobApplications).where(and(eq(jobApplications.listingId, jobId), eq(jobApplications.candidateId, u.id)));
  if (already) continue;
  const r = await apply(db, u.id, jobId, { coverLetter: 'Lettre de motivation d’exemple : disponible rapidement, motivé(e) par le projet du cabinet.', file: { buffer: await cvPdf(`${u.firstName} ${u.lastName}`, a.job), originalname: 'cv-exemple.pdf' } });
  if (a.status !== 'submitted') await db.update(jobApplications).set({ status: a.status }).where(eq(jobApplications.id, r.id));
  n++;
}
ok(`Emploi : ${D.CANDIDATES.length} profil(s) candidat, ${n} candidature(s) créée(s)`);

// ------------------------------------------------------------------ Campus : événements et guides
const redaction = A('redaction').user;
n = 0;
for (const [i, e] of D.EVENTS.entries()) {
  const slug = `exemple-${e.title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 90)}`;
  const [found] = await db.select({ id: campusEvents.id }).from(campusEvents).where(eq(campusEvents.slug, slug));
  if (found) continue;
  const startsAt = day(e.in);
  startsAt.setUTCHours(8 + (i % 3), 0, 0, 0);
  const v = campusEventSchema.parse({ title: e.title, kind: e.kind, description: `${e.text} Événement d’exemple pour la démonstration de Wisal.`, city: e.city, venue: e.venue, startsAt, endsAt: new Date(startsAt.getTime() + e.hours * 3600_000), organizer: e.organizer, status: 'published' });
  await db.insert(campusEvents).values({ ...v, slug, createdById: redaction.id, isExample: true } as typeof campusEvents.$inferInsert);
  n++;
}
ok(`Campus : ${n} événement(s) créé(s) (${D.EVENTS.length} au total)`);

async function examplePage(type: 'guide' | 'article', slug: string, title: string, excerpt: string, rubric: string, html: string, cover: number, theme: string) {
  const [found] = await db.select({ id: cmsPages.id }).from(cmsPages).where(and(eq(cmsPages.type, type), eq(cmsPages.slug, slug)));
  if (found) return { id: found.id, created: false };
  const img = await uploadMedia(db, await illustration('theme', cover, theme), redaction.id);
  const page = await createPage(db, { type, slug, title, excerpt, rubric: rubric as 'media', city: null, coverKey: img.key, blocks: [{ type: 'rich_text', html: cleanHtml(`${html}<p><em>Contenu d’exemple rédigé pour la démonstration de Wisal.</em></p>`) }], seo: { noindex: true }, isExample: true } as never, redaction.id);
  await setPublication(db, page.id, 'publish', undefined, redaction.id);
  return { id: page.id, created: true };
}
n = 0;
for (const [i, g] of D.CAMPUS_GUIDES.entries()) if ((await examplePage('guide', g.slug, g.title, g.excerpt, 'campus', g.html, i, 'formation')).created) n++;
ok(`Campus : ${n} guide(s) créé(s) (${D.CAMPUS_GUIDES.length} au total)`);

// ------------------------------------------------------------------ Formation
n = 0;
for (const [i, c] of D.COURSES.entries()) {
  const slug = `exemple-${c.title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 90)}`;
  const [found] = await db.select({ id: academyCourses.id }).from(academyCourses).where(eq(academyCourses.slug, slug));
  if (found) continue;
  const org = A(c.by);
  const v = createCourseSchema.parse({
    title: c.title,
    summary: c.summary,
    // Texte brut en paragraphes (comme le formulaire de l'organisme et le rendu du site, parcours-03)
    description: `${c.summary}\n\nProgramme d’exemple : alternance d’exposés, de cas cliniques et d’échanges avec le formateur. Formation fictive pour la démonstration de Wisal.`,
    objectives: c.objectives,
    theme: c.theme,
    audiences: c.audiences,
    level: c.level,
    format: c.format,
    language: 'fr',
    durationHours: c.hours,
    trainers: 'Formateur d’exemple, chirurgien-dentiste',
    ...(c.format === 'elearning' ? { elearningPrice: c.price, elearningUrl: 'https://exemple.wisal.ma/e-learning' } : {}),
  });
  const { tags: _ct, ...courseValues } = v as typeof v & { tags?: string[] };
  const [course] = await db
    .insert(academyCourses)
    .values({ ...(courseValues as object), description: cleanHtml(v.description), slug, organizationId: org.orgId, createdById: org.user.id, status: 'published', submittedAt: new Date(), publishedAt: new Date(), isExample: true } as typeof academyCourses.$inferInsert)
    .returning({ id: academyCourses.id });
  await setContentTags(db, 'course', course!.id, { manual: await resolveUserTags(db, 'course', c.tags ?? COURSE_TAGS[c.theme] ?? []), derivedKeys: [`academy.theme:${c.theme}`] });
  if (c.format !== 'elearning') {
    for (const k of [0, 1]) {
      if (k === 1 && i % 2) continue;
      const startsAt = day((c.in ?? 20) + k * 30);
      startsAt.setUTCHours(c.format === 'live_online' ? 18 : 8, 30, 0, 0);
      const s = createSessionSchema.parse({
        startsAt,
        endsAt: new Date(startsAt.getTime() + Math.min(c.hours, 8) * 3600_000),
        ...(c.city ? { city: c.city, venue: `Salle de formation, ${c.city}` } : { onlineUrl: 'https://exemple.wisal.ma/classe-virtuelle' }),
        capacity: c.format === 'live_online' ? 60 : 16,
        price: c.price,
        registrationDeadline: new Date(startsAt.getTime() - 2 * DAY),
      });
      await db.insert(academySessions).values({ ...s, courseId: course!.id } as typeof academySessions.$inferInsert);
    }
  }
  n++;
}
ok(`Formation : ${n} formation(s) créée(s) (${D.COURSES.length} au total)`);

// ------------------------------------------------------------------ Financement (demandes = leads CRM)
const [{ c: financeCount }] = (await db.select({ c: sql<number>`count(*)::int` }).from(leads).where(and(eq(leads.rubric, 'finance'), eq(leads.isExample, true)))) as [{ c: number }];
if (financeCount >= D.FINANCE.length) ok('Financement : demandes déjà présentes');
else {
  const stages = await db.select().from(leadStages).orderBy(leadStages.position);
  for (const [i, f] of D.FINANCE.entries()) {
    const b = financeRequestSchema.parse({ object: f.object, type: f.type, amount: f.amount, durationMonths: f.months, ...(f.contribution ? { personalContribution: f.contribution } : {}), situation: f.situation, city: f.city, message: `${f.message} (demande d’exemple)`, partnerConsent: i % 3 !== 0 });
    const lead = await createLead(db, A(f.who).user.id, {
      rubric: 'finance',
      type: 'demande_financement',
      city: b.city,
      message: b.message,
      data: { object: b.object, financingType: b.type, amount: b.amount, durationMonths: b.durationMonths ?? null, personalContribution: b.personalContribution ?? null, situation: b.situation },
      source: { utmSource: 'demo' },
      partnerConsent: b.partnerConsent,
    });
    const stage = stages[i % Math.max(1, stages.length - 1)];
    await db.update(leads).set({ isExample: true, ...(stage ? { stageId: stage.id } : {}) }).where(eq(leads.id, lead.id));
  }
  ok(`Financement : ${D.FINANCE.length} demande(s) créée(s) dans le CRM`);
}

// ------------------------------------------------------------------ Équipement
const cats = new Map((await db.select({ id: equipCategories.id, slug: equipCategories.slug }).from(equipCategories)).map((c) => [c.slug, c.id]));
n = 0;
for (const [i, p] of D.EQUIP.entries()) {
  const catId = cats.get(p.cat);
  if (!catId) throw new Error(`Catégorie Équipement absente : ${p.cat} (migrations de données à jour ?)`);
  const [found] = await db.select({ id: products.id }).from(products).where(and(eq(products.name, p.name), eq(products.isExample, true)));
  if (found) continue;
  const v = createProductSchema.parse({ sku: `EX-${String(i + 1).padStart(3, '0')}`, categoryId: catId, name: p.name, brand: p.brand, model: p.model, description: `${p.text}\n\nProduit d’exemple pour la démonstration de Wisal.`, specs: p.specs, condition: p.condition, ...(p.warranty !== undefined ? { warrantyMonths: p.warranty } : {}), priceMode: p.priceMode, ...(p.price !== undefined ? { basePrice: p.price } : {}), services: p.services, featured: i % 7 === 0 });
  const prod = await createProduct(db, { ...v, status: 'published', sellerType: 'wisal', isExample: true } as never, redaction.id);
  await addProductPhotos(db, prod, [await illustration('materiel', i, p.cat), await illustration('materiel', i + 2, p.cat)]);
  n++;
}
for (const [i, r] of D.RESALES.entries()) {
  const [found] = await db.select({ id: products.id }).from(products).where(and(eq(products.name, r.name), eq(products.isExample, true)));
  if (found) continue;
  const v = resaleSchema.parse({ categoryId: cats.get(r.cat)!, name: r.name, brand: r.brand, description: `${r.text} Revente d’exemple pour la démonstration de Wisal.`, condition: r.condition, basePrice: r.price, yearOfPurchase: r.year });
  const { yearOfPurchase, ...rest } = v;
  const prod = await createProduct(db, { ...rest, specs: { ...rest.specs, 'Année d’achat': String(yearOfPurchase) }, priceMode: 'shown', sellerType: 'practitioner', sellerId: A(r.by).user.id, status: r.pending ? 'pending_review' : 'published', isExample: true } as never, A(r.by).user.id);
  await addProductPhotos(db, prod, [await illustration('materiel', 20 + i, r.cat)]);
  n++;
}
ok(`Équipement : ${n} produit(s) créé(s) (${D.EQUIP.length} au catalogue, ${D.RESALES.length} reventes)`);

// ------------------------------------------------------------------ Fournitures
n = 0;
const supplyIds: string[] = [];
for (const [ci, c] of D.SUPPLY.entries()) {
  let [cat] = await db.select().from(supplyCategories).where(eq(supplyCategories.slug, c.slug));
  if (!cat) {
    const created = await supplyAdmin.createCategory(db, categoryInput.parse({ name: c.cat, slug: c.slug, position: 100 + ci }), redaction.id);
    // Catégorie Fournitures : terme de la taxonomie depuis #50, marqué « exemple » ; relue dans la vue
    await db.update(taxonomyTerms).set({ isExample: true }).where(eq(taxonomyTerms.id, (created as { id: string }).id));
    [cat] = await db.select().from(supplyCategories).where(eq(supplyCategories.id, (created as { id: string }).id));
  }
  for (const [pi, it] of c.items.entries()) {
    const [found] = await db.select({ id: supplyProducts.id }).from(supplyProducts).where(and(eq(supplyProducts.name, it.name), eq(supplyProducts.isExample, true)));
    if (found) {
      supplyIds.push(found.id);
      continue;
    }
    const v = supplyProductInput.parse({
      name: it.name,
      brand: it.brand,
      description: `<p>${it.name}. Produit d’exemple pour la démonstration de la boutique Wisal.</p>`,
      categoryId: cat!.id,
      status: 'active',
      featured: it.featured ?? false,
      variants: it.variants.map((x, vi) => ({ sku: `EX-S${ci + 1}${pi + 1}${vi + 1}`, label: x.label, priceCents: x.price, ...(x.compareAt ? { compareAtCents: x.compareAt } : {}), stock: x.stock, ...(vi === 0 && pi === 0 ? { tiers: [{ minQty: 5, unitPriceCents: Math.round(x.price * 0.9) }] } : {}) })),
    });
    const p = (await supplyAdmin.createProduct(db, v, redaction.id)) as { id: string };
    await db.update(supplyProducts).set({ isExample: true }).where(eq(supplyProducts.id, p.id));
    await supplyAdmin.addImages(db, p.id, [await illustration('fourniture', ci * 3 + pi, it.name)], redaction.id);
    await setContentTags(db, 'product', p.id, { manual: await resolveStaffTags(db, 'product', SUPPLY_TAGS[c.slug] ?? [], 'clinical_use', redaction.id) });
    supplyIds.push(p.id);
    n++;
  }
}
for (const [i, pr] of [
  { code: 'EXEMPLE10', kind: 'percent', value: 10, minSubtotalCents: 50_000 },
  { code: 'EXEMPLE-BIENVENUE', kind: 'fixed', value: 5_000, oncePerCustomer: true },
  { code: 'EXEMPLE-ETUDIANT', kind: 'percent', value: 15, maxUses: 100 },
].entries()) {
  const [found] = await db.select({ id: supplyPromoCodes.id }).from(supplyPromoCodes).where(eq(supplyPromoCodes.code, pr.code));
  if (found) continue;
  const p = (await supplyAdmin.upsertPromo(db, null, promoInput.parse({ ...pr, expiresAt: day(90 + i * 30), active: true }), redaction.id)) as { id: string };
  await db.update(supplyPromoCodes).set({ isExample: true }).where(eq(supplyPromoCodes.id, p.id));
}
const [flash] = await db.select({ id: supplyFlashSales.id }).from(supplyFlashSales).where(eq(supplyFlashSales.isExample, true));
if (!flash && supplyIds.length) {
  const f = (await supplyAdmin.upsertFlashSale(db, null, flashInput.parse({ name: 'Vente flash d’exemple : hygiène', discountPercent: 15, startsAt: new Date(Date.now() - 3600_000), endsAt: day(10), active: true, productIds: supplyIds.slice(0, 3) }), redaction.id)) as { id: string };
  await db.update(supplyFlashSales).set({ isExample: true }).where(eq(supplyFlashSales.id, f.id));
}
ok(`Fournitures : ${n} produit(s) créé(s) (${D.SUPPLY.reduce((s, c) => s + c.items.length, 0)} au total, 4 catégories, 3 codes promo, 1 vente flash)`);

// ------------------------------------------------------------------ Laboratoires
n = 0;
for (const [i, l] of D.LABS.entries()) {
  const a = A(l.local);
  const [found] = await db.select({ id: labProfiles.organizationId }).from(labProfiles).where(eq(labProfiles.organizationId, a.orgId!));
  if (found) continue;
  const v = labProfileSchema.parse({ description: `${l.text} Laboratoire d’exemple pour la démonstration de Wisal.`, workTypes: l.works, materials: l.materials, citiesServed: l.cities, turnaroundDays: l.days, acceptsDigital: true, phone: '+212522000000', published: true });
  const slug = `exemple-${l.local.replace('.', '-')}`;
  await db.insert(labProfiles).values({ ...v, organizationId: a.orgId!, slug, isExample: true });
  await addLabPhoto(db, a.user.id, a.orgId!, await illustration('logo', i, l.name));
  await addLabPhoto(db, a.user.id, a.orgId!, await illustration('prothese', i));
  n++;
}
ok(`Laboratoires : ${n} laboratoire(s) créé(s) (${D.LABS.length} au total)`);
const [{ c: orderCount }] = (await db.select({ c: sql<number>`count(*)::int` }).from(labOrders).where(sql`${labOrders.dentistId} in (select id from users where is_example)`)) as [{ c: number }];
if (orderCount === 0) {
  const ORDERS = [
    { lab: 'labo', work: 'couronne', teeth: [16], material: 'zircone', shadeSystem: 'vita_classical', shade: 'A2', status: 'in_production' },
    { lab: 'labo', work: 'facette', teeth: [11, 21], material: 'disilicate_lithium', shadeSystem: 'vita_classical', shade: 'B1', status: 'try_in' },
    { lab: 'labo.atlas', work: 'complete', teeth: [], material: 'resine_acrylique', status: 'sent' },
    { lab: 'labo.zircone', work: 'couronne_implant', teeth: [36], material: 'zircone_multicouche', shadeSystem: 'vita_classical', shade: 'A3', status: 'delivered' },
  ] as const;
  const path = ['sent', 'received', 'in_production', 'try_in', 'shipped', 'delivered'];
  for (const [i, o] of ORDERS.entries()) {
    const input = createOrderSchema.parse({ labOrganizationId: A(o.lab).orgId, patientRef: `EX-${1040 + i}`, workType: o.work, teeth: [...o.teeth], material: o.material, ...('shade' in o ? { shadeSystem: o.shadeSystem, shade: o.shade } : {}), dueDate: ymd(day(10 + i * 3)), notes: 'Bon de travail d’exemple pour la démonstration.' });
    const order = (await createOrder(db, A('praticien').user.id, input as never)) as { id: string };
    const steps = path.slice(1, path.indexOf(o.status) + 1);
    for (const s of steps) await db.insert(labOrderEvents).values({ orderId: order.id, status: s as 'received', actorId: A(o.lab).user.id });
    await db.update(labOrders).set({ status: o.status as 'sent' }).where(eq(labOrders.id, order.id));
  }
  ok(`Laboratoires : ${ORDERS.length} bon(s) de travail créé(s)`);
}

// ------------------------------------------------------------------ Aménagement (Design / Build)
n = 0;
const proIds = new Map<string, string>();
for (const [i, p] of D.PROS.entries()) {
  const a = acc.get(p.local) ?? (await ensureAccount(p.local, 'Gérant', p.name.split(' ')[0]!, 'supplier'));
  const [found] = await db.select({ id: proProfiles.id }).from(proProfiles).innerJoin(memberships, eq(memberships.organizationId, proProfiles.organizationId)).where(eq(memberships.userId, a.user.id));
  if (found) {
    proIds.set(p.local, found.id);
    continue;
  }
  const v = createProfileSchema.parse({ organizationName: p.name, rubrics: p.rubrics, headline: p.headline, description: `${p.text} Professionnel d’exemple pour la démonstration de Wisal.`, services: p.services, cities: p.cities, priceMinMad: p.min, priceMaxMad: p.max, priceUnit: p.unit, yearsExperience: p.years, dentalProjectsCount: p.projects });
  const prof = (await createProProfile(db, a.user.id, v as never)) as { id: string; organizationId?: string };
  const [row] = await db.update(proProfiles).set({ status: 'published', submittedAt: new Date(), publishedAt: new Date(), isExample: true }).where(eq(proProfiles.id, prof.id)).returning();
  await db.update(organizations).set({ isExample: true, verificationStatus: 'approved', verifiedAt: new Date() }).where(eq(organizations.id, row!.organizationId));
  await grantOwner(a.user.id, row!.organizationId);
  await addProPhotos(db, a.user.id, prof.id, [
    { buffer: await illustration(p.rubrics.includes('design') ? 'lieu' : 'chantier', i), caption: 'Réalisation d’exemple' },
    { buffer: await illustration('chantier', i + 2), caption: 'Chantier d’exemple' },
  ]);
  // Des photos ajoutées à une fiche publiée la renvoient en vérification : sans cela, l'annuaire d'exemple resterait vide
  await db.update(proProfiles).set({ status: 'published' }).where(eq(proProfiles.id, prof.id));
  proIds.set(p.local, prof.id);
  n++;
}
ok(`Aménagement : ${n} professionnel(s) créé(s) (${D.PROS.filter((p) => p.rubrics.includes('design')).length} conception, ${D.PROS.filter((p) => p.rubrics.includes('build')).length} travaux)`);
n = 0;
for (const [i, s] of D.INSPIRATIONS.entries()) {
  const [found] = await db.select({ id: inspirations.id }).from(inspirations).where(and(eq(inspirations.title, s.title), eq(inspirations.isExample, true)));
  if (found) continue;
  const v = inspirationSchema.parse({ rubric: s.rubric, title: s.title, description: `${s.text} Inspiration d’exemple.`, tags: s.tags, ...(s.pro && proIds.get(s.pro) ? { profileId: proIds.get(s.pro) } : {}), position: i });
  const ins = (await createInspiration(db, redaction.id, v as never)) as { id: string };
  await setInspirationImage(db, redaction.id, ins.id, await illustration(s.rubric === 'design' ? 'lieu' : 'chantier', i));
  await db.update(inspirations).set({ status: 'published', publishedAt: new Date(), isExample: true }).where(eq(inspirations.id, ins.id));
  n++;
}
ok(`Aménagement : ${n} inspiration(s) créée(s) (${D.INSPIRATIONS.length} au total)`);
const [{ c: projCount }] = (await db.select({ c: sql<number>`count(*)::int` }).from(leads).where(and(inArray(leads.rubric, ['design', 'build']), eq(leads.isExample, true)))) as [{ c: number }];
if (projCount === 0) {
  const PROJECTS = [
    { who: 'praticien', body: { rubric: 'design', city: 'Casablanca', message: 'Aménagement d’un plateau de 130 m² pour trois fauteuils.', details: { surfaceM2: 130, chairs: 3, budgetMad: 250000, timeline: 'within_3_months', premises: 'found_on_wisal', services: ['space_planning', 'interior_design', 'sterilization_room'], needsRadiology: true } } },
    { who: 'etudiant.casa', body: { rubric: 'design', city: 'Rabat', message: 'Premier cabinet d’un fauteuil, je cherche encore le local.', details: { surfaceM2: 60, chairs: 1, timeline: 'later', premises: 'searching', services: ['space_planning'], needsRadiology: false } } },
    { who: 'cabinet.malabata', body: { rubric: 'build', city: 'Tanger', message: 'Création d’une salle de radiologie et reprise de la plomberie.', details: { surfaceM2: 110, chairs: 2, budgetMad: 180000, timeline: 'asap', premises: 'existing_cabinet', trades: ['radiation_protection', 'dental_plumbing'], hasPlans: true } } },
  ];
  for (const p of PROJECTS) {
    const v = createProjectSchema.parse({ ...p.body, partnerConsent: true });
    const r = (await createProject(db, A(p.who).user.id, v as never)) as { leadId?: string; id?: string };
    void r;
  }
  await db.update(leads).set({ isExample: true }).where(and(inArray(leads.rubric, ['design', 'build']), sql`${leads.requesterId} in (select id from users where is_example)`));
  ok(`Aménagement : ${PROJECTS.length} demande(s) de projet créée(s)`);
}

// ------------------------------------------------------------------ Actualités
const mediaCats = new Map((await db.select({ id: mediaCategories.id, slug: mediaCategories.slug }).from(mediaCategories)).map((c) => [c.slug, c.id]));
n = 0;
const slugify = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 70);
for (const [i, a] of [...D.ARTICLES.map((x) => ({ ...x, type: 'article' as const })), ...D.MEDIA_GUIDES.map((x) => ({ ...x, type: 'guide' as const }))].entries()) {
  const slug = `exemple-${slugify(a.title)}`;
  const r = await examplePage(a.type, slug, a.title, a.excerpt, 'media', a.body.map((p) => `<p>${p}</p>`).join(''), i, 'cat' in a ? a.cat : 'installation');
  if (!r.created) continue;
  await setMeta(db, r.id, { categoryId: mediaCats.get(a.cat) ?? null, tags: a.tags, sources: [], featured: i === 0 }, redaction.id);
  n++;
}
ok(`Actualités : ${n} contenu(s) créé(s) (${D.ARTICLES.length} articles, ${D.MEDIA_GUIDES.length} guides)`);

// ------------------------------------------------------------------ À la une
const [{ c: promoCount }] = (await db.select({ c: sql<number>`count(*)::int` }).from(listingPromotions).where(eq(listingPromotions.isExample, true))) as [{ c: number }];
if (promoCount === 0) {
  const pick = async (rubric: 'immo' | 'transfer' | 'career', k: number) =>
    (await db.select({ id: listings.id }).from(listings).where(and(eq(listings.rubric, rubric), eq(listings.isExample, true), eq(listings.status, 'published'))).orderBy(listings.createdAt).limit(k)).map((r) => r.id);
  const targets = [...(await pick('immo', 3)), ...(await pick('transfer', 1)), ...(await pick('career', 2))];
  for (const [i, id] of targets.entries()) {
    const p = await createPromotion(db, { listingId: id, kind: i % 2 ? 'editorial' : 'sponsored', priority: 5 - (i % 3), endsAt: day(i === 5 ? 3 : 30), note: 'Mise en avant d’exemple' }, redaction.id);
    await db.update(listingPromotions).set({ isExample: true, ...(i === 4 ? { status: 'paused' as const } : {}) }).where(eq(listingPromotions.id, p.id));
  }
  ok(`À la une : ${targets.length} mise(s) en avant créée(s) (sponsorisées et Sélection Wisal, dont 1 en pause)`);
}

// ------------------------------------------------------------------ Étape « tags » : voir le rapport (tags communs en cours de fusion)

process.stdout.write(`Données d’exemple prêtes (comptes @${EXAMPLE_EMAIL_DOMAIN}). Pour tout supprimer : npm run seed:demo -- --supprimer\n`);
await finish();
