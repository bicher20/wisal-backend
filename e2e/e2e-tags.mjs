// Parcours tags communs et catégories (navigateur réel) :
// admin (connexion équipe + TOTP) → Contenus > Tags : créer, archiver, restaurer, fusionner (aperçu) ;
// Contenus > Catégories : créer un métier, visible dans /api/career/meta ;
// site : liste Emploi filtrée par tag, puces cliquables sur la fiche, « Formations liées », page /tags/<slug> (noindex sous 3 contenus), mobile.
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { authenticator } from 'otplib';
import puppeteer from 'puppeteer-core';
import { ADMIN, API, BACKEND_DIR as BACKEND, CHROME, E2E_DIR, gotoReady, logMark, otpFor, psql, SITE } from './e2e-env.mjs';

const SHOTS = '/tmp/shots/tags';
/** E2E_ADMIN_UI=0 : opérations d'administration par l'API (sans navigateur admin). */
const ADMIN_UI = process.env.E2E_ADMIN_UI !== '0';
mkdirSync(SHOTS, { recursive: true });
const stamp = Date.now();
const tag = stamp.toString(36);
const staffEmail = `e2e.tags.${stamp}@wisal.test`;
const ok = (m) => console.log('✔', m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
/** Première ligne (une insertion « returning » affiche aussi « INSERT 0 1 »). */
const first = (sql) => psql(sql).split('\n')[0];
const apiGet = async (p) => (await fetch(API + p)).json();
async function until(fn, what, tries = 60) {
  for (let i = 0; i < tries; i++) {
    if (await fn()) return;
    await sleep(500);
  }
  throw new Error(`attendu : ${what}`);
}

// ---------------------------------------------------------------- Données de départ (contenus publiés reliés par tags)
execFileSync('npx', ['tsx', `${E2E_DIR}/make-staff-at.mts`, staffEmail, 'super_admin'], { cwd: BACKEND, stdio: 'pipe' });
const staffId = psql(`select id from users where email=${q(staffEmail)}`);
const jobTitle = `Orthodontiste aligneurs E2E ${tag}`;
const jobSlug = `orthodontiste-e2e-${tag}`;
const jobId = first(
  `insert into listings (rubric, transaction, category, status, title, slug, description, city, details, owner_id, published_at, expires_at)
   values ('career', 'cdi', 'orthodontist', 'published', ${q(jobTitle)}, ${q(jobSlug)}, 'Centre dentaire à Rabat : orthodontie par aligneurs, équipe stable, plateau technique récent, suivi des patients.', 'Rabat',
   '{"experienceLevel":"experienced","schedule":"full_time","specialties":["orthodontics"]}'::jsonb, ${q(staffId)}, now(), now() + interval '30 days') returning id`,
);
psql(`insert into tag_links (tag_id, target, listing_id, origin) select id, 'listing', ${q(jobId)}, 'derived' from tags where slug = 'orthodontie'`);
psql(`insert into tag_links (tag_id, target, listing_id, origin) select id, 'listing', ${q(jobId)}, 'manual' from tags where slug = 'pose-daligneurs'`);
const courseTitle = `Aligneurs au quotidien E2E ${tag}`;
const courseId = first(
  `insert into academy_courses (slug, created_by_id, title, summary, description, theme, format, status, published_at, elearning_price, elearning_url)
   values (${q('aligneurs-e2e-' + tag)}, ${q(staffId)}, ${q(courseTitle)}, 'Planifier et suivre un traitement par aligneurs.', 'Programme : diagnostic, planification numérique, suivi.', 'orthodontie', 'elearning', 'published', now(), 0, 'https://exemple.wisal.test/cours') returning id`,
);
psql(`insert into tag_links (tag_id, target, course_id, origin) select id, 'course', ${q(courseId)}, 'derived' from tags where 'academy.theme:orthodontie' = any(source_keys)`);
ok('offre et formation publiées, reliées par le tag « Orthodontie »');

// ---------------------------------------------------------------- Navigateur
const browser = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'], headless: true, protocolTimeout: 600000 });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 950 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message.slice(0, 300)));
page.setDefaultTimeout(180000);
page.setDefaultNavigationTimeout(300000);
const waitText = (t, ms = 180000) => page.waitForFunction((t) => document.body.innerText.includes(t), { timeout: ms }, t);
const clickText = async (sel, t, tries = 120) => {
  for (let i = 0; i < tries; i++) {
    if (await clickOnce(sel, t)) return;
    await sleep(500);
  }
  await shot(`introuvable-${t.replace(/[^a-z]/gi, '')}`).catch(() => {});
  throw new Error(`élément introuvable : ${sel} « ${t} »`);
};
const clickOnce = async (sel, t) => {
  return page.evaluate(
    (sel, t) => {
      const el = [...document.querySelectorAll(sel)].reverse().find((x) => x.textContent?.trim().includes(t) && x.offsetParent !== null);
      if (el) el.click();
      return !!el;
    },
    sel,
    t,
  );
};
const shot = (n) => page.screenshot({ path: `${SHOTS}/${n}.png` });
const modalInput = async (label) => {
  const h = await page.waitForFunction(
    (label) => {
      const items = [...document.querySelectorAll('.ant-modal .ant-form-item')].filter((x) => x.offsetParent !== null);
      return items.find((x) => ((t) => t === label || t.replace(/\s*\*$/, '') === label || t.replace(/\s*\(facultatif\)$/, '') === label)((x.querySelector('label')?.textContent ?? '').trim()))?.querySelector('input, textarea') ?? null;
    },
    { timeout: 30000 },
    label,
  );
  return h.asElement();
};
const typeIn = async (label, value) => {
  const el = await modalInput(label);
  await el.click({ clickCount: 3 });
  await el.press('Backspace');
  await el.type(String(value));
};
/** Ligne d'un tableau contenant un texte : clique sur un lien de cette ligne. */
const rowAction = async (rowText, action) => {
  await page.waitForFunction((rowText) => [...document.querySelectorAll('tr')].some((r) => r.innerText.includes(rowText)), { timeout: 60000 }, rowText);
  const done = await page.evaluate(
    (rowText, action) => {
      const row = [...document.querySelectorAll('tr')].find((r) => r.innerText.includes(rowText));
      const a = [...(row?.querySelectorAll('a') ?? [])].find((x) => x.textContent?.trim() === action);
      a?.click();
      return !!a;
    },
    rowText,
    action,
  );
  if (!done) throw new Error(`action « ${action} » introuvable sur « ${rowText} »`);
};

try {
  const label = `Implants zygomatiques E2E ${tag}`;
  const metier = `Hygiéniste E2E ${tag}`;
  if (ADMIN_UI) {
  // ---- Connexion équipe + TOTP
  const logPos = logMark();
  await page.goto(`${ADMIN}/cms/tags`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => location.pathname === '/connexion');
  await page.waitForSelector('input#email');
  await page.type('input#email', staffEmail);
  await page.type('input#password', 'StaffAudit2026');
  await clickText('button', 'Se connecter');
  await waitText('Code reçu par email');
  await page.type('input#code', await otpFor(staffEmail, { after: logPos, timeoutMs: 60000 }));
  await clickText('button', 'Valider');
  await page.waitForFunction(() => location.pathname === '/securite');
  await waitText('Ou saisissez la clé');
  const secret = await page.evaluate(() => document.querySelector('code')?.textContent?.trim());
  await page.type('input#code', authenticator.generate(secret));
  await clickText('button', 'Activer');
  await waitText('Codes de secours');
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent?.includes('noté mes codes')), { timeout: 60000 });
  await clickText('button', 'noté mes codes');
  await page.waitForFunction(() => location.pathname === '/cms/tags');
  await waitText('Vocabulaire commun');
  ok('admin : connexion équipe + double authentification, écran Tags');

  // ---- Créer un tag
  await clickText('button', 'Nouveau tag');
  await typeIn('Libellé', label);
  await clickText('.ant-modal button', 'Enregistrer');
  await waitText('Tag enregistré');
  await until(() => psql(`select count(*) from tags where label_fr = ${q(label)} and status = 'active'`) === '1', 'tag créé en base');
  ok('Tags : création');
  // Doublon (même libellé normalisé) refusé avec un message clair
  await clickText('button', 'Nouveau tag');
  await typeIn('Libellé', `IMPLANTS ZYGOMATIQUES e2e ${tag}`);
  await clickText('.ant-modal button', 'Enregistrer');
  await waitText('Ce tag existe déjà');
  await clickText('.ant-modal button', 'Annuler');
  ok('Tags : doublon refusé (casse, pluriel)');

  // ---- Archiver puis restaurer
  await page.type('[data-testid="tags-search"] input', `zygomatiques e2e ${tag}`);
  await page.keyboard.press('Enter');
  await rowAction(label, 'Archiver');
  await until(() => psql(`select status from tags where label_fr = ${q(label)}`) === 'archived', 'tag archivé');
  const auto = await apiGet(`/api/tags?q=${encodeURIComponent('zygomatiques e2e ' + tag)}`);
  if (auto.items.length) throw new Error('un tag archivé est encore proposé');
  ok('Tags : archivage (plus proposé à l’autocomplétion)');
  await clickText('.ant-segmented-item', 'Tous');
  await rowAction(label, 'Restaurer');
  await until(() => psql(`select status from tags where label_fr = ${q(label)}`) === 'active', 'tag restauré');
  ok('Tags : restauration');

  // ---- Fusionner dans « Implantologie » (aperçu de l'impact puis confirmation)
  psql(`insert into tag_links (tag_id, target, listing_id) select id, 'listing', ${q(jobId)} from tags where label_fr = ${q(label)}`);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="tags-search"] input');
  await page.type('[data-testid="tags-search"] input', `zygomatiques e2e ${tag}`);
  await page.keyboard.press('Enter');
  await rowAction(label, 'Fusionner');
  await page.waitForSelector('[data-testid="merge-target"]');
  await page.click('[data-testid="merge-target"]');
  await page.keyboard.type('Implantologie');
  await page.waitForFunction(() => [...document.querySelectorAll('.ant-select-item-option')].some((o) => o.textContent?.startsWith('Implantologie')), { timeout: 60000 });
  await page.evaluate(() => [...document.querySelectorAll('.ant-select-item-option')].find((o) => o.textContent?.startsWith('Implantologie'))?.click());
  await waitText('déplacé(s)');
  await shot('admin-fusion-apercu');
  await clickText('.ant-modal button', 'Fusionner');
  await waitText('Tags fusionnés');
  await until(() => psql(`select m.slug from tags t join tags m on m.id = t.merged_into_id where t.label_fr = ${q(label)}`) === 'implantologie', 'tag fusionné');
  const moved = psql(`select count(*) from tag_links l join tags t on t.id = l.tag_id where t.slug = 'implantologie' and l.listing_id = ${q(jobId)}`);
  if (moved !== '1') throw new Error('liaison non réaffectée');
  ok('Tags : fusion avec aperçu, liaisons réaffectées');
  await shot('admin-tags');

  // ---- Catégories : créer un métier, visible dans les listes du site
  await page.goto(`${ADMIN}/cms/categories`, { waitUntil: 'domcontentloaded' });
  await waitText('Métiers');
  await clickText('.ant-menu-item', 'Métiers');
  await waitText('Chirurgien-dentiste');
  await clickText('button', 'Nouvelle catégorie');
  await typeIn('Libellé', metier);
  await clickText('.ant-modal button', 'Enregistrer');
  await waitText('Catégorie enregistrée');
  const code = psql(`select code from taxonomy_terms where label_fr = ${q(metier)}`);
  await until(async () => (await apiGet('/api/career/meta')).professions[code] === metier, 'métier servi par /api/career/meta');
  await shot('admin-categories');
  ok(`Catégories : métier créé sans code (${code}), proposé par les formulaires`);
  // Suppression d'une catégorie inutilisée
  await page.evaluate((m) => [...document.querySelectorAll('.ant-tree-treenode')].find((n) => n.textContent?.includes(m))?.querySelectorAll('a').forEach((a) => a.textContent === 'Supprimer' && a.click()), metier);
  await clickText('.ant-modal-confirm button', 'Supprimer');
  await until(() => psql(`select count(*) from taxonomy_terms where label_fr = ${q(metier)}`) === '0', 'catégorie supprimée');
  ok('Catégories : suppression d’une catégorie inutilisée');

  } else {
  // Mode API (E2E_ADMIN_UI=0, machine sans mémoire pour l'admin) : mêmes opérations par les routes de l'admin
  const { api: staffApi, staffLogin } = await import('./staff-session.mjs');
  await staffLogin();
  const created = await staffApi('/api/admin/tags', { method: 'POST', body: { labelFr: label, facet: 'specialty' } });
  ok('Tags (API) : création');
  try {
    await staffApi('/api/admin/tags', { method: 'POST', body: { labelFr: `IMPLANTS ZYGOMATIQUES e2e ${tag}`, facet: 'specialty' } });
    throw new Error('doublon accepté');
  } catch (e) {
    if (!String(e.message).includes('409')) throw e;
  }
  ok('Tags (API) : doublon refusé (casse, pluriel)');
  await staffApi(`/api/admin/tags/${created.id}/archive`, { method: 'POST', body: {} });
  if ((await apiGet(`/api/tags?q=${encodeURIComponent('zygomatiques e2e ' + tag)}`)).items.length) throw new Error('un tag archivé est encore proposé');
  await staffApi(`/api/admin/tags/${created.id}/restore`, { method: 'POST', body: {} });
  ok('Tags (API) : archivage et restauration');
  psql(`insert into tag_links (tag_id, target, listing_id) values (${q(created.id)}, 'listing', ${q(jobId)})`);
  const implanto = psql(`select id from tags where slug = 'implantologie'`);
  const preview = await staffApi(`/api/admin/tags/${created.id}/merge-preview?targetId=${implanto}`);
  if (preview.moved !== 1) throw new Error(`aperçu inattendu ${JSON.stringify(preview)}`);
  await staffApi(`/api/admin/tags/${created.id}/merge`, { method: 'POST', body: { targetId: implanto } });
  if (psql(`select count(*) from tag_links where tag_id = ${q(implanto)} and listing_id = ${q(jobId)}`) !== '1') throw new Error('liaison non réaffectée');
  ok('Tags (API) : fusion avec aperçu, liaisons réaffectées');
  const term = await staffApi('/api/admin/taxonomy/schemes/career.profession/terms', { method: 'POST', body: { labelFr: metier } });
  await until(async () => (await apiGet('/api/career/meta')).professions[term.code] === metier, 'métier servi par /api/career/meta');
  await staffApi(`/api/admin/taxonomy/terms/${term.id}`, { method: 'DELETE' });
  ok(`Catégories (API) : métier créé sans code (${term.code}), servi au site, supprimé`);

  }

  // ---- Site : liste filtrée, fiche (puces + formations liées), page tag
  await gotoReady(page, `${SITE}/career?tag=pose-daligneurs`);
  await waitText(jobTitle);
  await waitText('Filtré par tag');
  ok('site : liste Emploi filtrée par tag');
  await gotoReady(page, `${SITE}/career/${jobSlug}`);
  await waitText('Spécialités et compétences');
  await waitText('Formations liées');
  await waitText(courseTitle);
  await shot('site-offre');
  ok('site : fiche offre avec puces et « Formations liées »');
  await clickText('a', 'Orthodontie');
  await page.waitForFunction(() => location.search.includes('tag=orthodontie'), { timeout: 120000 });
  ok('site : puce cliquable vers la liste filtrée');
  await gotoReady(page, `${SITE}/tags/orthodontie`);
  await waitText(courseTitle);
  await waitText(jobTitle);
  const robots = await page.evaluate(() => document.querySelector('meta[name="robots"]')?.getAttribute('content') ?? '');
  const total = (await apiGet('/api/tags/orthodontie')).total;
  if (total < 3 && !robots.includes('noindex')) throw new Error(`page tag avec ${total} contenus sans noindex`);
  if (total >= 3 && robots.includes('noindex')) throw new Error('page tag indexable marquée noindex');
  ok(`site : page tag (${total} contenus, ${total >= 3 ? 'indexable' : 'noindex'})`);
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await gotoReady(page, `${SITE}/tags/orthodontie`);
  const small = await page.evaluate(() => [...document.querySelectorAll('main a')].filter((a) => a.offsetParent !== null).map((a) => a.getBoundingClientRect()).filter((r) => r.height > 0 && r.height < 24).length);
  await shot('site-tag-mobile');
  ok(`site : page tag mobile (${small} lien(s) de moins de 24 px)`);
  await gotoReady(page, `${SITE}/tags/${psql(`select slug from tags where label_fr = ${q(label)}`)}`);
  await page.waitForFunction(() => location.pathname === '/tags/implantologie', { timeout: 120000 });
  ok('site : ancien tag fusionné redirigé');

  if (errors.length) throw new Error(`erreurs JavaScript : ${errors.join(' | ')}`);
  console.log('E2E_TAGS_OK');
} catch (e) {
  await shot('echec').catch(() => {});
  console.error('✘', e.message);
  process.exitCode = 1;
} finally {
  psql(`delete from listings where id = ${q(jobId)}; delete from academy_courses where id = ${q(courseId)}`);
  await browser.close();
}
