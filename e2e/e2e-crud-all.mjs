#!/usr/bin/env node
/**
 * E2E CRUD par rubrique (demande de Marouane du 18/12/2026 : valider création, modification, suppression…).
 *
 * Pour chaque rubrique, un vrai compte du profil concerné (ou l'équipe Wisal pour les contenus gérés par l'admin)
 * crée un contenu par l'API (comme les formulaires du site), puis le navigateur vérifie la page publique ;
 * on modifie et on vérifie ; on dépublie / archive / supprime et on vérifie la disparition (fiche 404, recherche,
 * plan du site, cache du site revalidé) et les effets en cascade (favoris, fichiers, leads). Côté admin : modération,
 * refus avec motif, republication. Les parcours des formulaires eux-mêmes sont couverts par les e2e de chaque rubrique.
 *
 *   node e2e-crud-all.mjs                       toutes les rubriques
 *   node e2e-crud-all.mjs immo career exemples  une sélection
 * Jetons : E2E_CRUD_<RUBRIQUE>_OK par rubrique réussie, E2E_CRUD_ALL_OK si tout a réussi. Code de sortie 0 sinon 1.
 * Environnement : voir e2e-env.mjs (SITE, API, ADMIN_URL, DB, WORKER_LOG, BACKEND_DIR, REDIS_DB).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { authenticator } from 'otplib';
import puppeteer from 'puppeteer-core';
import { ADMIN, API, BACKEND_DIR, CHROME, DB, E2E_DIR, SITE, apiClient, logMark, otpFor, psql, sleep } from './e2e-env.mjs';
import { api as staffApi, staffLogin } from './staff-session.mjs';

/**
 * Jeton d'accès de 15 min : sur une machine lente un parcours dure plus longtemps ; on renouvelle la session
 * (POST /api/auth/refresh, comme le site et l'admin) puis on rejoue la requête une fois.
 */
function withRefresh(call) {
  const wrapped = async (p, o) => {
    try {
      return await call(p, o);
    } catch (e) {
      if (!/TOKEN_EXPIRED/.test(e.message)) throw e;
      await call('/api/auth/refresh', { method: 'POST' });
      return call(p, o);
    }
  };
  return Object.assign(wrapped, call);
}
const staff = withRefresh(staffApi);

const ALL = ['immo', 'transfer', 'career', 'campus', 'academy', 'media', 'lab', 'designbuild', 'supply', 'equip', 'finance', 'promotions', 'exemples'];
const wanted = process.argv.slice(2).length ? process.argv.slice(2) : ALL;
const unknown = wanted.filter((w) => !ALL.includes(w));
if (unknown.length) {
  console.error(`Rubrique(s) inconnue(s) : ${unknown.join(', ')} (attendu : ${ALL.join(', ')})`);
  process.exit(2);
}
const stamp = Date.now();
const results = [];
let current = '';
const ok = (s) => console.log(`  ✔ [${current}] ${s}`);
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
/** Attend qu'une condition devienne vraie (revalidation du cache du site, outbox…). */
async function until(fn, msg, timeoutMs = 45000) {
  const end = Date.now() + timeoutMs;
  let last;
  for (;;) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    if (Date.now() > end) throw new Error(`${msg} (dernier état : ${last instanceof Error ? last.message : JSON.stringify(last)?.slice(0, 200)})`);
    await sleep(1000);
  }
}

// ------------------------------------------------------------------ comptes
/** Inscription réelle (code par email lu dans le journal du worker), renvoie un client API connecté. */
async function newAccount(accountType, label, org) {
  const c = apiClient();
  const email = `crud.${label}.${stamp}@wisal.test`;
  const mark = logMark();
  await c('/api/auth/register', { body: { email, password: 'MotDePasse2026', firstName: 'Test', lastName: label, phone: '0612345678', accountType, ...(org ? { organizationName: `${org} ${stamp}`, city: 'Casablanca' } : {}), acceptTerms: true } });
  await c('/api/auth/verify-email', { body: { email, code: await otpFor(email, { after: mark }) } });
  c.email = email;
  c.userId = psql(`select id from users where email='${email}'`);
  if (org) c.orgId = psql(`select o.id from organizations o join memberships m on m.organization_id=o.id where m.user_id='${c.userId}' limit 1`);
  return withRefresh(c);
}
/** Droits OpenFGA écrits par l'outbox (worker) : on attend qu'une requête protégée passe. */
const waitRights = (fn) => until(async () => (await fn().then(() => true)), 'droits OpenFGA non appliqués par le worker', 30000);

// ------------------------------------------------------------------ navigateur
const browser = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox'], headless: true, protocolTimeout: 600_000 });
async function newPage() {
  const ctx = await browser.createBrowserContext();
  const p = await ctx.newPage();
  p.setDefaultTimeout(120_000);
  p.setDefaultNavigationTimeout(400_000); // machine partagée très chargée : premier rendu après revalidation parfois > 3 min
  await p.setViewport({ width: 1366, height: 900 });
  p.on('pageerror', (e) => console.log('    [pageerror]', e.message.slice(0, 200)));
  return p;
}
const page = await newPage();
/**
 * Page chargée et rendue (fin du streaming) : suffit pour lire le texte ; l'hydratation complète (gotoReady) n'est
 * utile que pour cliquer, et dépasse parfois 2 min sur les longues listes quand la machine est chargée.
 */
async function load(path) {
  // domcontentloaded : le texte est là ; « load » attend aussi toutes les images optimisées (très lent sous charge)
  const res = await page.goto(`${SITE}${path}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !document.querySelector('template[id^="B:"]'), { timeout: 60000, polling: 300 }).catch(() => undefined);
  return res;
}
/** Fiche publique visible avec le texte attendu (le cache du site doit avoir été revalidé). */
async function seeOnSite(path, text) {
  await until(async () => {
    const res = await load(path);
    return res.status() === 200 && (await page.evaluate((t) => document.body.innerText.includes(t), text));
  }, `« ${text} » absent de ${path}`, 420000);
}
/** Fiche publique disparue : vrai 404. */
async function goneFromSite(path) {
  // Le proxy du site garde 60 s en mémoire qu'une fiche existe (décision du 18/12) : jusqu'à 90 s
  await until(async () => (await page.goto(`${SITE}${path}`, { waitUntil: 'domcontentloaded' })).status() === 404, `${path} toujours servie (attendu 404)`, 420000);
}
/** Liste publique (page de recherche du site) : contient ou non le texte. */
async function listOnSite(path, text, present) {
  await until(async () => {
    await load(path);
    return (await page.evaluate((t) => document.body.innerText.includes(t), text)) === present;
  }, `${path} : « ${text} » ${present ? 'absent' : 'toujours présent'}`, 420000);
}
async function inSitemap(section, slug, present) {
  await until(async () => (await (await fetch(`${SITE}/sitemaps/${section}.xml`)).text()).includes(slug) === present, `plan du site ${section} : ${slug} ${present ? 'absent' : 'toujours présent'}`, 420000);
}

let photoBlob;
async function photo() {
  if (!photoBlob) {
    const key = psql('select storage_key from listing_photos limit 1');
    assert(key, 'aucune photo en base pour les envois (lancer seed:demo)');
    photoBlob = await (await fetch(`${API}/media/${key}-lg.webp`)).blob();
  }
  const f = new FormData();
  f.append('photos', photoBlob, 'photo.webp');
  return f;
}
const fileExists = (key) => existsSync(`${BACKEND_DIR}/storage/public/${key}`);

// ------------------------------------------------------------------ annonces (Immo, Cession, Emploi)
async function listingFlow({ rubric, publisher, body, update, sitePath, listPath, apiBase, minePath, photoNeeded }) {
  const owner = await publisher();
  const created = await owner(`/api/${apiBase}`, { body });
  ok(`création (${created.status})`);
  if (photoNeeded) await owner(`/api/${apiBase}/${created.id}/photos`, { form: await photo() });
  const sub = await owner(`/api/${apiBase}/${created.id}/submit`, { method: 'POST' });
  assert(['pending_review', 'published'].includes(sub.status), `statut après envoi : ${sub.status}`);
  let slug = created.slug;
  if (sub.status === 'pending_review') {
    await goneFromSite(`${sitePath}/${slug}`);
    ok('en attente de modération : invisible sur le site');
    await staff(`/api/admin/moderation/listings/${created.id}/decision`, { method: 'POST', body: { decision: 'reject', reason: 'Précisez la surface et ajoutez des informations techniques.' } });
    const mine = await owner(`/api/${minePath}`);
    const row = mine.items.find((l) => l.id === created.id);
    assert(row?.status === 'rejected' && /Précisez la surface/.test(row.rejectionReason ?? ''), 'motif de refus non visible par le déposant');
    ok('refus avec motif visible dans l’espace du déposant');
    await owner(`/api/${apiBase}/${created.id}`, { method: 'PATCH', body: update(1) });
    await owner(`/api/${apiBase}/${created.id}/submit`, { method: 'POST' });
    await staff(`/api/admin/moderation/listings/${created.id}/decision`, { method: 'POST', body: { decision: 'approve' } });
    ok('corrigée, renvoyée, approuvée (republication)');
  }
  slug = psql(`select slug from listings where id='${created.id}'`);
  const title1 = psql(`select title from listings where id='${created.id}'`);
  await seeOnSite(`${sitePath}/${slug}`, title1);
  ok('visible sur le site');
  await listOnSite(listPath, title1, true);
  ok('présente dans la recherche du site');
  await inSitemap(rubric, slug, true);
  ok('présente dans le plan du site');

  // Favori d'un visiteur connecté (Immo et Cession ont des favoris)
  let fan;
  if (rubric === 'immo') {
    fan = await newAccount('practitioner', `fan-${rubric}`, 'Cabinet fan');
    await fan(`/api/immo/listings/${created.id}/favorite`, { method: 'POST' });
    assert((await fan('/api/favorites')).items.some((f) => f.id === created.id), 'favori absent');
    ok('ajoutée aux favoris d’un praticien');
  }

  // Modification d'une annonce en ligne
  const upd = update(2);
  const patched = await owner(`/api/${apiBase}/${created.id}`, { method: 'PATCH', body: upd });
  const status2 = patched.status ?? psql(`select status from listings where id='${created.id}'`);
  if (status2 === 'pending_review') {
    await owner(`/api/${apiBase}/${created.id}/submit`, { method: 'POST' }).catch(() => undefined);
    await staff(`/api/admin/moderation/listings/${created.id}/decision`, { method: 'POST', body: { decision: 'approve' } });
  }
  const slug2 = psql(`select slug from listings where id='${created.id}'`);
  await seeOnSite(`${sitePath}/${slug2}`, upd.title);
  await listOnSite(listPath, upd.title, true);
  ok('modification visible sur la fiche et dans la recherche (cache revalidé)');

  // Retrait par le déposant
  await owner(`/api/${apiBase}/${created.id}/archive`, { method: 'POST' });
  await goneFromSite(`${sitePath}/${slug2}`);
  await listOnSite(listPath, upd.title, false);
  await inSitemap(rubric, slug2, false);
  ok('retirée : fiche 404, absente de la recherche et du plan du site');
  assert((await fetch(`${API}/api/${rubric === 'career' ? 'career/jobs' : `${rubric}/listings`}/${slug2}`)).status === 404, 'API publique : fiche archivée encore servie');
  if (fan) {
    const favs = (await fan('/api/favorites')).items;
    const fav = favs.find((f) => f.id === created.id);
    assert(!fav || fav.available === false, 'favori : annonce retirée présentée comme disponible');
    ok(`favoris : annonce retirée ${favs.some((f) => f.id === created.id) ? 'signalée comme indisponible' : 'retirée de la liste'}`);
  }
  const photos = psql(`select storage_key from listing_photos where listing_id='${created.id}'`).split('\n').filter(Boolean);
  if (photos.length) assert(fileExists(`${photos[0]}-lg.webp`), 'photo supprimée alors que l’annonce est seulement archivée');
  return { owner, id: created.id };
}

const flows = {
  async immo() {
    await listingFlow({
      rubric: 'immo',
      apiBase: 'immo/my-listings',
      minePath: 'immo/my-listings',
      sitePath: '/immo/annonce',
      listPath: '/immo?city=Casablanca',
      photoNeeded: true,
      publisher: () => newAccount('practitioner', 'immo', 'Cabinet CRUD Immo'),
      body: { transaction: 'rent', category: 'bare_premises', title: `Local CRUD ${stamp} à Maârif`, description: 'Local de test e2e avec arrivées d’eau et évacuations, proche du tramway, idéal pour un cabinet dentaire.', city: 'Casablanca', district: 'Maârif', price: 9900, priceUnit: 'month', surfaceM2: 72, details: { dentalSuitable: true } },
      update: (n) => ({ title: `Local CRUD ${stamp} modifié ${n}`, price: 9900 + n * 100 }),
    });
  },
  async transfer() {
    await listingFlow({
      rubric: 'transfer',
      apiBase: 'transfer/my-listings',
      minePath: 'transfer/my-listings',
      sitePath: '/transfer/annonce',
      listPath: '/transfer',
      photoNeeded: true,
      publisher: () => newAccount('practitioner', 'transfer', 'Cabinet CRUD Cession'),
      body: { transaction: 'full_sale', category: 'general', title: `Cabinet CRUD ${stamp} à céder`, description: 'Cabinet de test e2e installé depuis quinze ans, deux fauteuils, assistante formée, bail commercial récent.', city: 'Rabat', price: 1_100_000, details: { revenueRange: '1m_2m', chairs: 2, priceVisible: false } },
      update: (n) => ({ title: `Cabinet CRUD ${stamp} modifié ${n}` }),
    });
  },
  async career() {
    const { id } = await listingFlow({
      rubric: 'career',
      apiBase: 'career/my-jobs',
      minePath: 'career/my-jobs',
      sitePath: '/career',
      listPath: '/career',
      photoNeeded: false,
      publisher: () => newAccount('practitioner', 'career', 'Cabinet CRUD Emploi'),
      body: { transaction: 'internship', category: 'dental_assistant', title: `Stage CRUD ${stamp} assistante`, description: 'Stage de test e2e : préparation des plateaux, stérilisation, accueil des patients et assistance au fauteuil dans un cabinet de trois praticiens.', city: 'Casablanca', details: { experienceLevel: 'student', schedule: 'full_time' } },
      update: (n) => ({ title: `Stage CRUD ${stamp} modifié ${n}` }),
    });
    // Une offre retirée ne reçoit plus de candidatures
    const cand = await newAccount('candidate', 'candidat');
    const f = new FormData();
    f.append('cv', new Blob([readFileSync(`${E2E_DIR}/test-releve.pdf`)], { type: 'application/pdf' }), 'cv.pdf');
    let refused = false;
    await cand(`/api/career/jobs/${id}/apply`, { form: f }).catch(() => (refused = true));
    assert(refused, 'candidature acceptée sur une offre retirée');
    ok('offre retirée : candidature refusée');
  },
  async campus() {
    const body = { title: `Forum CRUD ${stamp}`, kind: 'fair', description: 'Événement de test e2e pour valider création, modification et suppression.', city: 'Rabat', venue: 'Salle de test', startsAt: new Date(Date.now() + 86400_000).toISOString(), status: 'published' }; // le plus proche : en tête de la liste Campus
    const e = await staff('/api/admin/campus/events', { method: 'POST', body });
    ok('création par l’équipe');
    await seeOnSite(`/campus/evenements/${e.slug}`, body.title);
    await listOnSite('/campus', body.title, true);
    ok('visible sur la fiche et dans la liste Campus');
    await staff(`/api/admin/campus/events/${e.id}`, { method: 'PATCH', body: { title: `Forum CRUD ${stamp} modifié` } });
    await seeOnSite(`/campus/evenements/${e.slug}`, `Forum CRUD ${stamp} modifié`);
    ok('modification visible');
    await staff(`/api/admin/campus/events/${e.id}`, { method: 'PATCH', body: { status: 'draft' } });
    await goneFromSite(`/campus/evenements/${e.slug}`);
    ok('dépublié : 404');
    await staff(`/api/admin/campus/events/${e.id}`, { method: 'DELETE' });
    assert(psql(`select count(*) from campus_events where id='${e.id}'`) === '0', 'événement non supprimé');
    await listOnSite('/campus', `Forum CRUD ${stamp}`, false);
    await inSitemap('campus', e.slug, false);
    ok('supprimé : absent de la liste et du plan du site');
  },
  async academy() {
    const org = await newAccount('training_org', 'academy', 'Organisme CRUD');
    const body = { organizationId: org.orgId, title: `Formation CRUD ${stamp}`, summary: 'Formation de test e2e pour valider la création et la modération.', description: 'Programme de test : exposés le matin, travaux pratiques l’après-midi, évaluation finale des acquis.', theme: 'hygiene', audiences: ['assistant'], format: 'in_person' };
    const c = await waitRights(() => org('/api/academy/manage/courses', { body }).then((r) => (org.course = r)));
    void c;
    const course = org.course;
    const start = new Date(Date.now() + 30 * 86400_000);
    await org(`/api/academy/manage/courses/${course.id}/sessions`, { body: { startsAt: start.toISOString(), endsAt: new Date(start.getTime() + 7 * 3600_000).toISOString(), city: 'Casablanca', venue: 'Salle de test', capacity: 12, price: 800 } });
    await org(`/api/academy/manage/courses/${course.id}/submit`, { method: 'POST' });
    await goneFromSite(`/academy/${course.slug}`);
    ok('créée avec une session, envoyée : invisible avant validation');
    await staff(`/api/admin/academy/courses/${course.id}/decision`, { method: 'POST', body: { decision: 'reject', reason: 'Précisez les objectifs pédagogiques.' } });
    const managed = await org(`/api/academy/manage/courses/${course.id}`);
    assert(managed.status === 'rejected' && /objectifs/.test(JSON.stringify(managed)), 'motif de refus non visible par l’organisme');
    ok('refus avec motif visible par l’organisme');
    await org(`/api/academy/manage/courses/${course.id}`, { method: 'PATCH', body: { objectives: ['Organiser la stérilisation', 'Tenir la traçabilité'] } });
    await org(`/api/academy/manage/courses/${course.id}/submit`, { method: 'POST' });
    await staff(`/api/admin/academy/courses/${course.id}/decision`, { method: 'POST', body: { decision: 'approve' } });
    await seeOnSite(`/academy/${course.slug}`, body.title);
    await inSitemap('academy', course.slug, true);
    ok('republiée après correction : visible et dans le plan du site');
    await org(`/api/academy/manage/courses/${course.id}`, { method: 'PATCH', body: { title: `Formation CRUD ${stamp} modifiée` } });
    const st = psql(`select status from academy_courses where id='${course.id}'`);
    if (st !== 'published') {
      await org(`/api/academy/manage/courses/${course.id}/submit`, { method: 'POST' });
      await staff(`/api/admin/academy/courses/${course.id}/decision`, { method: 'POST', body: { decision: 'approve' } });
    }
    await seeOnSite(`/academy/${course.slug}`, `Formation CRUD ${stamp} modifiée`);
    ok('modification visible');
    await org(`/api/academy/manage/courses/${course.id}/archive`, { method: 'POST' });
    await goneFromSite(`/academy/${course.slug}`);
    await listOnSite('/academy', `Formation CRUD ${stamp}`, false);
    await inSitemap('academy', course.slug, false);
    ok('archivée : 404, absente du catalogue et du plan du site');
  },
  async media() {
    const slug = `crud-${stamp}`;
    const cat = psql("select id from media_categories where slug='actualites'");
    const p = await staff('/api/admin/cms/pages', { method: 'POST', body: { type: 'article', slug, title: `Article CRUD ${stamp}`, excerpt: 'Article de test e2e.', rubric: 'media', blocks: [{ type: 'rich_text', html: '<p>Contenu de test e2e pour valider la publication et la dépublication.</p>' }] } });
    await staff(`/api/admin/media/articles/${p.id}/meta`, { method: 'PUT', body: { categoryId: cat || null, tags: ['test'], sources: [], featured: false } });
    await goneFromSite(`/media/${slug}`);
    ok('brouillon : invisible');
    await staff(`/api/admin/cms/pages/${p.id}/publication`, { method: 'POST', body: { action: 'publish' } });
    await seeOnSite(`/media/${slug}`, `Article CRUD ${stamp}`);
    await listOnSite('/media', `Article CRUD ${stamp}`, true);
    await inSitemap('media', slug, true);
    ok('publié : visible, dans la liste et le plan du site');
    await staff(`/api/admin/cms/pages/${p.id}`, { method: 'PATCH', body: { title: `Article CRUD ${stamp} modifié` } });
    await seeOnSite(`/media/${slug}`, `Article CRUD ${stamp} modifié`);
    ok('modification visible');
    await staff(`/api/admin/cms/pages/${p.id}/publication`, { method: 'POST', body: { action: 'unpublish' } });
    await goneFromSite(`/media/${slug}`);
    await listOnSite('/media', `Article CRUD ${stamp}`, false);
    await inSitemap('media', slug, false);
    ok('dépublié : 404, absent de la liste et du plan du site');
    await staff(`/api/admin/cms/pages/${p.id}/publication`, { method: 'POST', body: { action: 'archive' } });
    assert(psql(`select status from cms_pages where id='${p.id}'`) === 'archived', 'archivage refusé');
    ok('archivé');
  },
  async lab() {
    const lab = await newAccount('lab', 'lab', 'Laboratoire CRUD');
    const body = { description: 'Laboratoire de test e2e : couronnes zircone et prothèse amovible, livraison en cinq jours.', workTypes: ['couronne', 'complete'], materials: ['zircone'], citiesServed: ['Casablanca'], turnaroundDays: 5, acceptsDigital: true, phone: null, website: null, published: true };
    const prof = await waitRights(() => lab(`/api/lab/my-labs/${lab.orgId}/profile`, { method: 'PUT', body }).then((r) => (lab.prof = r)));
    void prof;
    const slug = lab.prof.slug;
    await seeOnSite(`/lab/${slug}`, `Laboratoire CRUD ${stamp}`);
    await inSitemap('lab', slug, true);
    ok('fiche publiée : visible et dans le plan du site');
    await lab(`/api/lab/my-labs/${lab.orgId}/profile`, { method: 'PUT', body: { ...body, description: `Fiche modifiée ${stamp} : délais réduits à quatre jours ouvrés pour les couronnes.` } });
    await seeOnSite(`/lab/${slug}`, `Fiche modifiée ${stamp}`);
    ok('modification visible');
    await lab(`/api/lab/my-labs/${lab.orgId}/profile`, { method: 'PUT', body: { ...body, published: false } });
    await goneFromSite(`/lab/${slug}`);
    await listOnSite('/lab', `Laboratoire CRUD ${stamp}`, false);
    await inSitemap('lab', slug, false);
    ok('dépubliée : 404, absente de l’annuaire et du plan du site');
  },
  async designbuild() {
    const pro = await newAccount('supplier', 'pro', 'Fournisseur CRUD');
    const created = await pro('/api/pros/me/profiles', { body: { organizationName: `Studio CRUD ${stamp}`, rubrics: ['design'], headline: 'Conception de cabinets dentaires (test e2e)', description: 'Fiche de test e2e.', services: ['space_planning'], cities: ['Casablanca'] } });
    await pro(`/api/pros/me/profiles/${created.id}/submit`, { method: 'POST' });
    await goneFromSite(`/design/pro/${created.slug}`);
    ok('fiche créée et envoyée : invisible avant modération');
    await staff(`/api/admin/designbuild/profiles/${created.id}/moderate`, { method: 'POST', body: { decision: 'reject', reason: 'Ajoutez des photos de réalisations.' } });
    const mine = await pro('/api/pros/me/profiles');
    assert(JSON.stringify(mine).includes('Ajoutez des photos'), 'motif de refus non visible par le pro');
    ok('refus avec motif visible par le pro');
    await pro(`/api/pros/me/profiles/${created.id}`, { method: 'PATCH', body: { headline: `Conception de cabinets CRUD ${stamp}` } });
    await pro(`/api/pros/me/profiles/${created.id}/submit`, { method: 'POST' });
    await staff(`/api/admin/designbuild/profiles/${created.id}/moderate`, { method: 'POST', body: { decision: 'approve' } });
    await seeOnSite(`/design/pro/${created.slug}`, `Conception de cabinets CRUD ${stamp}`);
    await inSitemap('design', created.slug, true);
    ok('corrigée et approuvée : visible et dans le plan du site');
    await staff(`/api/admin/designbuild/profiles/${created.id}/moderate`, { method: 'POST', body: { decision: 'suspend', reason: 'Test de suspension.' } });
    await goneFromSite(`/design/pro/${created.slug}`);
    await inSitemap('design', created.slug, false);
    ok('suspendue : 404 et absente du plan du site');
    // Galerie d'inspiration (équipe) : création, image, publication, suppression
    const ins = await staff('/api/admin/designbuild/inspirations', { method: 'POST', body: { rubric: 'design', title: `Inspiration CRUD ${stamp}`, description: 'Test e2e', tags: ['test'] } });
    await staff(`/api/admin/designbuild/inspirations/${ins.id}/image`, { method: 'POST', form: await photo().then((f) => { const g = new FormData(); g.append('image', f.get('photos'), 'i.webp'); return g; }) });
    await staff(`/api/admin/designbuild/inspirations/${ins.id}`, { method: 'PATCH', body: { status: 'published', position: 0 } });
    await listOnSite('/design', `Inspiration CRUD ${stamp}`, true);
    ok('inspiration publiée visible sur la page Design');
    const key = psql(`select storage_key from inspirations where id='${ins.id}'`);
    await staff(`/api/admin/designbuild/inspirations/${ins.id}`, { method: 'DELETE' });
    await listOnSite('/design', `Inspiration CRUD ${stamp}`, false);
    assert(!fileExists(`${key}-lg.webp`), 'image de l’inspiration supprimée restée sur le disque');
    ok('inspiration supprimée : absente du site, image effacée');
  },
  async supply() {
    const cat = await staff('/api/admin/supply/categories', { method: 'POST', body: { name: `Catégorie CRUD ${stamp}` } });
    const prod = await staff('/api/admin/supply/products', { method: 'POST', body: { name: `Produit CRUD ${stamp}`, brand: 'Test', categoryId: cat.id, status: 'active', variants: [{ sku: `CRUD-${stamp}`, label: 'Unité', priceCents: 12000, stock: 5 }] } });
    await staff(`/api/admin/supply/products/${prod.id}/images`, { method: 'POST', form: await photo().then((f) => { const g = new FormData(); g.append('images', f.get('photos'), 'p.webp'); return g; }) });
    const slug = psql(`select slug from supply_products where id='${prod.id}'`);
    await seeOnSite(`/supply/${slug}`, `Produit CRUD ${stamp}`);
    await inSitemap('supply', slug, true);
    ok('produit créé (catégorie, variante, image) : visible et dans le plan du site');
    const buyer = await newAccount('practitioner', 'supply', 'Cabinet CRUD Supply');
    await buyer(`/api/supply/wishlist/${prod.id}`, { method: 'POST' });
    ok('ajouté aux favoris d’un praticien');
    await staff(`/api/admin/supply/products/${prod.id}`, { method: 'PATCH', body: { name: `Produit CRUD ${stamp} modifié` } });
    await seeOnSite(`/supply/${slug}`, `Produit CRUD ${stamp} modifié`);
    ok('modification visible');
    await staff(`/api/admin/supply/products/${prod.id}`, { method: 'PATCH', body: { status: 'archived' } });
    await goneFromSite(`/supply/${slug}`);
    await inSitemap('supply', slug, false);
    ok('archivé : 404 et absent du plan du site');
    const img = psql(`select storage_key from supply_product_images where product_id='${prod.id}'`);
    await staff(`/api/admin/supply/products/${prod.id}`, { method: 'DELETE' });
    assert(psql(`select count(*) from supply_wishlist where product_id='${prod.id}'`) === '0', 'favoris non supprimés en cascade');
    assert(!img || !fileExists(`${img}-lg.webp`), 'image du produit supprimé restée sur le disque');
    ok('supprimé : favoris retirés en cascade, image effacée');
    await staff(`/api/admin/supply/categories/${cat.id}`, { method: 'DELETE' });
    assert(psql(`select count(*) from supply_categories where id='${cat.id}'`) === '0', 'catégorie non supprimée');
    ok('catégorie supprimée');
  },
  async equip() {
    const catId = psql("select id from equip_categories where slug='sterilisation-autoclaves'");
    const p = await staff('/api/admin/equip/products', { method: 'POST', body: { categoryId: catId, name: `Autoclave CRUD ${stamp}`, brand: 'Test', description: 'Produit de test e2e.', condition: 'new', priceMode: 'shown', basePrice: 40000 } });
    await staff(`/api/admin/equip/products/${p.id}/status`, { method: 'POST', body: { status: 'published' } });
    await seeOnSite(`/equip/${p.slug}`, `Autoclave CRUD ${stamp}`);
    await inSitemap('equip', p.slug, true);
    ok('produit du catalogue créé et publié : visible');
    await staff(`/api/admin/equip/products/${p.id}`, { method: 'PATCH', body: { name: `Autoclave CRUD ${stamp} modifié` } });
    await seeOnSite(`/equip/${p.slug}`, `Autoclave CRUD ${stamp} modifié`);
    ok('modification visible');
    await staff(`/api/admin/equip/products/${p.id}/status`, { method: 'POST', body: { status: 'archived' } });
    await goneFromSite(`/equip/${p.slug}`);
    await inSitemap('equip', p.slug, false);
    ok('archivé : 404 et absent du plan du site');
    // Revente d'un praticien : modération (refus avec motif puis approbation)
    const doc = await newAccount('practitioner', 'equip', 'Cabinet CRUD Equip');
    const r = await doc('/api/equip/my-resales', { body: { categoryId: catId, name: `Revente CRUD ${stamp}`, description: 'Autoclave de test e2e en bon état, révisé l’an dernier, vendu avec ses accessoires.', condition: 'used', basePrice: 15000 } });
    // deux photos exigées pour la vérification
    await doc(`/api/equip/my-resales/${r.id}/photos`, { form: await photo() });
    await doc(`/api/equip/my-resales/${r.id}/photos`, { form: await photo() });
    await doc(`/api/equip/my-resales/${r.id}/submit`, { method: 'POST' });
    await staff(`/api/admin/equip/resales/${r.id}/verify`, { method: 'POST', body: { decision: 'reject', reason: 'Indiquez l’année d’achat.' } });
    const mine = await doc('/api/equip/my-resales');
    assert(JSON.stringify(mine).includes('année d’achat'), 'motif de refus de la revente non visible');
    ok('revente refusée avec motif visible par le praticien');
    await doc(`/api/equip/my-resales/${r.id}/submit`, { method: 'POST' });
    await staff(`/api/admin/equip/resales/${r.id}/verify`, { method: 'POST', body: { decision: 'approve' } });
    const rs = psql(`select slug from products where id='${r.id}'`);
    await seeOnSite(`/equip/${rs}`, `Revente CRUD ${stamp}`);
    ok('revente approuvée : visible');
  },
  async finance() {
    const doc = await newAccount('practitioner', 'finance', 'Cabinet CRUD Finance');
    const lead = await doc('/api/finance/requests', { body: { object: 'equipment', type: 'leasing', amount: 300000, durationMonths: 48, situation: 'installed', city: 'Casablanca', message: `Demande CRUD ${stamp}`, partnerConsent: true } });
    const mine = await doc('/api/leads/mine');
    assert(JSON.stringify(mine).includes(lead.reference), 'demande absente de l’espace du praticien');
    ok('demande créée, visible dans « Mes demandes »');
    const crm = await staff(`/api/admin/crm/leads?q=${lead.reference}`);
    assert(crm.items?.some((l) => l.reference === lead.reference), 'demande absente du CRM');
    const contacted = psql("select key from lead_stages where key <> (select key from lead_stages order by position limit 1) and kind='open' order by position limit 1");
    await staff(`/api/admin/crm/leads/${lead.id}/stage`, { method: 'POST', body: { stage: contacted } });
    assert(psql(`select s.key from leads l join lead_stages s on s.id=l.stage_id where l.id='${lead.id}'`) === contacted, 'étape du pipeline non modifiée');
    ok(`traitée dans le CRM (étape « ${contacted} »)`);
  },
  async promotions() {
    const listing = psql("select id||'|'||slug||'|'||title from listings where rubric='immo' and status='published' and expires_at>now() and id not in (select listing_id from listing_promotions where status='active' and ends_at>now()) order by created_at desc limit 1").split('|');
    assert(listing[0], 'aucune annonce Immo publiée disponible');
    const [id, , title] = listing;
    const city = psql(`select city from listings where id='${id}'`);
    const p = await staff('/api/admin/promotions', { method: 'POST', body: { listingId: id, kind: 'editorial', priority: 10, endsAt: new Date(Date.now() + 7 * 86400_000).toISOString() } });
    const inBlock = async () => {
      await load(`/immo?city=${encodeURIComponent(city)}`);
      return page.evaluate((t) => [...document.querySelectorAll('[data-featured-list] li')].some((li) => li.innerText.includes(t)), title);
    };
    // Rotation pondérée : jusqu'à 3 annonces affichées parmi les éligibles ; on vérifie l'éligibilité par l'API puis l'affichage
    const max = Number(psql("select coalesce((select value::text from settings where key='promotions.maxFeatured'),'3')")) || 3;
    const eligible = Number(psql(`select count(distinct lp.listing_id) from listing_promotions lp join listings l on l.id=lp.listing_id where lp.status='active' and lp.starts_at<=now() and lp.ends_at>now() and l.status='published' and l.expires_at>now() and l.rubric='immo' and lower(l.city)=lower('${city}')`));
    if (eligible <= max) {
      await until(inBlock, 'annonce absente de l’encart « À la une »');
      ok('mise en avant visible dans l’encart « À la une »');
    } else ok(`mise en avant créée (${eligible} éligibles pour ${max} places : rotation, affichage non garanti)`);
    await staff(`/api/admin/promotions/${p.id}`, { method: 'PATCH', body: { status: 'paused' } });
    await until(async () => !(await inBlock()), 'annonce en pause toujours dans l’encart');
    ok('mise en pause : retirée de l’encart (cache revalidé)');
    await staff(`/api/admin/promotions/${p.id}`, { method: 'DELETE' });
    assert(psql(`select count(*) from listing_promotions where id='${p.id}'`) === '0', 'mise en avant non supprimée');
    ok('supprimée');
  },
  async exemples() {
    // Badge « Exemple » sur une fiche de chaque rubrique chargée par seed:demo
    const pick = (sql) => psql(sql).split('\n')[0];
    const pages = [
      ['Immo', `/immo/annonce/${pick("select slug from listings where is_example and rubric='immo' and status='published' limit 1")}`],
      ['Cession', `/transfer/annonce/${pick("select slug from listings where is_example and rubric='transfer' and status='published' limit 1")}`],
      ['Emploi', `/career/${pick("select slug from listings where is_example and rubric='career' and status='published' limit 1")}`],
      ['Formation', `/academy/${pick("select slug from academy_courses where is_example and status='published' limit 1")}`],
      ['Campus', `/campus/evenements/${pick("select slug from campus_events where is_example and status='published' limit 1")}`],
      ['Équipement', `/equip/${pick("select slug from products where is_example and status='published' limit 1")}`],
      ['Fournitures', `/supply/${pick("select slug from supply_products where is_example and status='active' limit 1")}`],
      ['Laboratoires', `/lab/${pick('select slug from lab_profiles where is_example and published limit 1')}`],
      ['Aménagement', `/design/pro/${pick("select slug from pro_profiles where is_example and status='published' and 'design'=any(rubrics) limit 1")}`],
      ['Actualités', `/media/${pick("select slug from cms_pages where is_example and type='article' and status='published' limit 1")}`],
    ];
    for (const [label, path] of pages) {
      await until(async () => {
        const res = await load(path);
        return res.status() === 200 && (await page.$('[data-example-badge]'));
      }, `${label} : badge « Exemple » absent de ${path}`);
    }
    ok(`badge « Exemple » visible sur une fiche de ${pages.length} rubriques`);
    await load('/immo');
    assert(await page.$('[data-example-badge]'), 'badge absent des cartes de résultats Immo');
    ok('badge visible sur les cartes de résultats');
    const realSlug = pick("select slug from listings where not is_example and rubric='immo' and status='published' and expires_at>now() and owner_id not in (select id from users where is_example) limit 1");
    if (realSlug) {
      await load(`/immo/annonce/${realSlug}`);
      assert(!(await page.$('[data-example-badge]')), 'badge affiché sur une vraie annonce');
      ok('pas de badge sur une vraie annonce');
    }

    // Admin : page « Données d'exemple », bouton et confirmation saisie, suppression, puis rechargement par la commande
    const st = JSON.parse(readFileSync(`${E2E_DIR}/.staff-${DB}.json`, 'utf8'));
    const admin = await newPage();
    await admin.goto(`${ADMIN}/connexion?suite=/donnees-exemple`, { waitUntil: 'domcontentloaded' });
    await admin.waitForSelector('input#email');
    await admin.type('input#email', st.email);
    await admin.type('input#password', st.password);
    await admin.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Se connecter')).click());
    await admin.waitForSelector('input#code');
    await sleep(31_000 - (Date.now() % 30_000)); // code TOTP neuf (anti-rejeu côté API)
    await admin.type('input#code', authenticator.generate(st.secret));
    await admin.evaluate(() => [...document.querySelectorAll('button')].find((b) => /Valider|Vérifier|Continuer/.test(b.textContent)).click());
    await admin.waitForFunction(() => location.pathname === '/donnees-exemple' && document.body.innerText.includes('Supprimer les exemples'), { timeout: 60000 }).catch(async () => {
      await admin.goto(`${ADMIN}/donnees-exemple`, { waitUntil: 'domcontentloaded' });
      await admin.waitForFunction(() => document.body.innerText.includes('Supprimer les exemples'), { timeout: 60000 });
    });
    ok('admin : page « Données d’exemple » avec le décompte et le bouton');
    await admin.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Supprimer les exemples')).click());
    await admin.waitForSelector('.ant-modal input');
    const disabled = await admin.evaluate(() => [...document.querySelectorAll('.ant-modal button')].find((b) => b.textContent.trim() === 'Supprimer').disabled);
    assert(disabled, 'bouton de suppression actif sans confirmation saisie');
    await admin.type('.ant-modal input', 'SUPPRIMER LES EXEMPLES');
    await admin.evaluate(() => [...document.querySelectorAll('.ant-modal button')].find((b) => b.textContent.trim() === 'Supprimer').click());
    await admin.waitForFunction(() => document.body.innerText.includes('Aucune donnée d’exemple en base'), { timeout: 180000 });
    assert(psql('select count(*) from users where is_example') === '0' && psql('select count(*) from listings where is_example') === '0', 'données d’exemple restantes après suppression');
    assert(psql("select count(*) from audit_logs where action='demo.examples_purged' and actor_id is not null and created_at > now() - interval '10 minutes'") !== '0', 'suppression absente du journal d’audit');
    await goneFromSite(pages[0][1]);
    ok('suppression depuis l’admin (confirmation saisie) : tout retiré, journalisé, fiches 404');
    await admin.browserContext().close();

    execFileSync('npm', ['run', '-s', 'seed:demo'], { cwd: BACKEND_DIR, stdio: 'pipe', env: { ...process.env, DEMO_ACCOUNTS_FILE: process.env.DEMO_ACCOUNTS_FILE ?? '/tmp/comptes-demo-e2e.txt' }, timeout: 900_000 });
    const check = execFileSync('node', [`${E2E_DIR}/check-demo-seed.mjs`], { encoding: 'utf8', env: { ...process.env, DB } });
    assert(check.includes('DEMO_SEED_OK'), 'rechargement de la démo incomplet');
    ok('démo rechargée par npm run seed:demo (≥ 3 exemples par catégorie)');
  },
};

await staffLogin();
/**
 * Compteurs de limite de débit de l'API (600 requêtes / 15 min par IP) : tout vient de 127.0.0.1 (navigateur, rendu
 * du site, scripts) ; remis à zéro avant chaque rubrique, comme e2e-env.mjs le fait au début d'un parcours.
 */
function resetRateLimits() {
  if (process.env.REDIS_DB === undefined) return;
  execFileSync('sh', ['-c', `redis-cli -n ${Number(process.env.REDIS_DB)} --scan --pattern 'rl:*' | xargs -r redis-cli -n ${Number(process.env.REDIS_DB)} del`], { stdio: 'ignore' });
}
for (const r of wanted) {
  current = r;
  resetRateLimits();
  console.log(`\n=== ${r}`);
  const t0 = Date.now();
  try {
    await flows[r]();
    results.push([r, 'OK', Math.round((Date.now() - t0) / 1000)]);
    console.log(`E2E_CRUD_${r.toUpperCase()}_OK`);
  } catch (e) {
    results.push([r, 'KO', Math.round((Date.now() - t0) / 1000), e.message]);
    console.log(`  ✘ [${r}] ${e.message}`);
    await page.screenshot({ path: `/tmp/shots/crud-${r}.png` }).catch(() => undefined);
  }
}
await browser.close();
console.log('\nRubrique | Résultat | Durée (s)');
for (const [r, s, d, m] of results) console.log(`${r} | ${s} | ${d}${m ? ` | ${m}` : ''}`);
const failed = results.filter((x) => x[1] !== 'OK');
if (!failed.length && wanted.length === ALL.length) console.log('E2E_CRUD_ALL_OK');
process.exit(failed.length ? 1 : 0);
