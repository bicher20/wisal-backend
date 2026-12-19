// E2E RELIQUATS-4 (19/12/2026) : parcours du site touchés par #51, #52, #56, #57, #58, #59.
//  #58 organisme de formation : créer une formation (site), la supprimer ; une formation avec inscription : suppression
//      refusée avec explication, retrait proposé puis effectué.
//  #56 annonce Immo avec une commande « À la une » non payée : suppression possible, paiement en attente annulé.
//  #57 lien « ?promouvoir= » d'une offre d'emploi : offre mise en évidence, choix de formule ouvert.
//  #52 « Profils correspondants » (fiche offre) et « Offres pour vous » (espace Emploi du candidat).
//  #59 compte créé par l'équipe : écran d'acceptation des conditions à la première connexion, puis l'espace.
//  #51 pages catégories : JSON-LD, noindex sous le seuil, hors plan du site, vrai 404.
// Environnement : voir e2e-env.mjs (SITE, API, DB, WORKER_LOG, BACKEND_DIR). Prérequis : CMI de test configuré dans l'API
// (CMI_CLIENT_ID/CMI_STORE_KEY) pour que le choix de formule « À la une » s'affiche. Jeton final : E2E_RELIQUATS_4_OK.
import { execSync } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import { API, BACKEND_DIR, CHROME, SITE, apiClient, gotoReady, logMark, otpFor, psql, sleep } from './e2e-env.mjs';
import { totp } from './totp.mjs';

const stamp = Date.now();
const ok = (s) => console.log('✔', s);
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const PASSWORD = 'MotDePasse2026';
const errors = [];

async function registerUser(email, accountType, body = {}) {
  const c = apiClient();
  const mark = logMark();
  await c('/api/auth/register', { body: { email, password: PASSWORD, firstName: 'Test', lastName: 'Reliquats', phone: '0661234567', accountType, ...body } });
  await c('/api/auth/verify-email', { body: { email, code: await otpFor(email, { after: mark }) } });
  return c;
}

async function staffClient() {
  const email = `staff.reliq4.${stamp}@wisal.test`;
  const password = `Staff${stamp}x9`;
  execSync(`printf '%s\\n' '${password}' | npm run -s admin:create -- --email ${email} --first Equipe --last Reliquats --phone 0611111111`, { cwd: BACKEND_DIR, stdio: 'pipe' });
  const c = apiClient();
  const mark = logMark();
  const r = await c('/api/auth/login', { body: { email, password } });
  if (r?.step === 'email_otp') await c('/api/auth/login/verify', { body: { code: await otpFor(email, { after: mark }) } });
  const s = await c('/api/auth/mfa/setup', { method: 'POST' });
  await c('/api/auth/mfa/enable', { body: { code: totp(s.secret) } });
  return c;
}

/** Appel d'équipe : les droits du compte équipe s'écrivent par l'outbox (quelques secondes au premier appel). */
async function asStaff(staff, path, opts) {
  for (let i = 0; ; i++) {
    try {
      return await staff(path, opts);
    } catch (e) {
      if (!/→ 403/.test(String(e)) || i > 20) throw e;
      await sleep(1000);
    }
  }
}

const clickText = (page, t) =>
  page.evaluate((t) => {
    const b = [...document.querySelectorAll('button,a')].find((x) => x.textContent?.trim().startsWith(t) && x.offsetParent);
    b?.click();
    return !!b;
  }, t);
const waitText = (page, t, timeout = 60000) => page.waitForFunction((t) => document.body.innerText.includes(t), { timeout }, t);
const waitDb = async (sql, expected, what) => {
  for (let i = 0; i < 60; i++) {
    if (psql(sql) === expected) return;
    await sleep(500);
  }
  throw new Error(`${what} : attendu « ${expected} », obtenu « ${psql(sql)} »`);
};

/** Connexion par le site (code par e-mail sur un nouvel appareil). Retourne l'adresse atteinte après connexion. */
async function siteLogin(page, email, suite) {
  await gotoReady(page, `${SITE}/connexion${suite ? `?suite=${encodeURIComponent(suite)}` : ''}`);
  await page.type('input[name=email]', email);
  await page.type('input[name=password]', PASSWORD);
  const mark = logMark();
  await page.click('button[type=submit]');
  await page.waitForFunction(() => location.pathname !== '/connexion' || document.body.innerText.includes('Code envoyé'), { timeout: 120000 });
  if (await page.evaluate(() => location.pathname === '/connexion')) {
    await page.keyboard.type(await otpFor(email, { after: mark }));
    await page.waitForFunction(() => location.pathname !== '/connexion', { timeout: 120000 });
  }
  return page.url();
}

const browser = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'], headless: true, protocolTimeout: 900000 });
async function newPage(width = 1440) {
  const ctx = await browser.createBrowserContext();
  const p = await ctx.newPage();
  p.setDefaultNavigationTimeout(180000);
  p.setDefaultTimeout(120000);
  await p.setViewport({ width, height: 1000 });
  p.on('pageerror', (e) => errors.push(`${p.url()} : ${e.message.slice(0, 300)}`));
  return p;
}

try {
  const staff = await staffClient();
  ok('compte équipe (double authentification)');

  // ------------------------------------------------------------ #58 Organisme de formation
  const orgEmail = `orga.reliq4.${stamp}@wisal.test`;
  const orgApi = await registerUser(orgEmail, 'training_org', { organizationName: `Institut Reliquats ${stamp}` });
  const org = await newPage();
  await siteLogin(org, orgEmail);
  await gotoReady(org, `${SITE}/espace/academy/organisateur/nouvelle`);
  await org.type('input[name=title]', `Endodontie mécanisée ${stamp}`);
  await org.type('textarea[name=summary]', 'Une journée pour maîtriser la mise en forme canalaire mécanisée et l’obturation.');
  await org.type('textarea[name=description]', 'Programme : instrumentation rotative et réciprocante, irrigation, obturation, cas cliniques et travaux pratiques sur dents extraites.');
  await org.evaluate(() => [...document.querySelectorAll('label')].find((l) => /Chirurgien|dentiste/i.test(l.textContent ?? ''))?.click());
  await org.evaluate(() => document.querySelector('form button[aria-haspopup="listbox"]')?.click());
  await org.waitForSelector('[role=option]', { timeout: 15000 });
  await org.evaluate(() => [...document.querySelectorAll('[role=option]')].find((o) => o.textContent?.includes('Endodontie'))?.click());
  await sleep(500);
  await clickText(org, 'Enregistrer et ajouter les sessions');
  await org.waitForFunction(() => /\/espace\/academy\/organisateur\/[0-9a-f-]{36}$/.test(location.pathname), { timeout: 120000 });
  const courseA = org.url().split('/').pop();
  ok('#58 formation créée par l’organisme (site)');

  // Formation sans inscription : confirmation en une étape, retour à la liste, formation effacée
  await gotoReady(org, `${SITE}/espace/academy/organisateur/${courseA}`);
  await clickText(org, 'Supprimer');
  await waitText(org, 'Supprimer définitivement ?');
  await clickText(org, 'Supprimer définitivement');
  await org.waitForFunction(() => location.pathname === '/espace/academy/organisateur', { timeout: 120000 });
  await waitDb(`select count(*) from academy_courses where id=${q(courseA)}`, '0', 'formation supprimée');
  ok('#58 formation sans inscription supprimée définitivement (confirmation, retour à « Mes formations »)');

  // Formation avec une inscription : suppression refusée et expliquée, retrait proposé depuis l'explication
  const orgs = await orgApi('/api/academy/manage/organizations');
  const courseB = await orgApi('/api/academy/manage/courses', {
    body: { title: `Parodontologie ${stamp}`, summary: 'Diagnostic et traitement non chirurgical des parodontites au cabinet.', description: 'Programme : sondage, classification 2018, détartrage-surfaçage, maintenance parodontale, cas cliniques commentés.', theme: 'parodontologie', audiences: ['dentist'], format: 'elearning', elearningPrice: 0, organizationId: orgs.items[0].id },
  });
  const learnerEmail = `apprenant.reliq4.${stamp}@wisal.test`;
  await registerUser(learnerEmail, 'practitioner', { organizationName: `Cabinet Apprenant ${stamp}` });
  psql(`insert into academy_registrations (course_id, user_id, status) values (${q(courseB.id)}, (select id from users where email=${q(learnerEmail)}), 'confirmed')`);
  await gotoReady(org, `${SITE}/espace/academy/organisateur/${courseB.id}`);
  await clickText(org, 'Supprimer');
  await org.waitForSelector('[role=status]');
  const explained = await org.evaluate(() => document.querySelector('[role=status]')?.textContent ?? '');
  if (!/cette formation a reçu des inscriptions/i.test(explained)) throw new Error(`explication absente : ${explained}`);
  if (await org.evaluate(() => [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Supprimer définitivement'))) throw new Error('suppression proposée malgré une inscription');
  await org.evaluate(() => [...document.querySelectorAll('[role=status] button')].find((b) => b.textContent?.trim() === 'Retirer')?.click());
  await waitDb(`select status from academy_courses where id=${q(courseB.id)}`, 'archived', 'formation retirée');
  ok('#58 formation avec inscription : suppression refusée et expliquée, retrait (archivage) depuis l’explication');
  const refused = await orgApi(`/api/academy/manage/courses/${courseB.id}`, { method: 'DELETE' }).then(() => 'acceptée', (e) => String(e));
  if (!/409/.test(refused)) throw new Error(`suppression d'une formation avec inscription : ${refused}`);
  ok('#58 l’API refuse toujours la suppression (409)');

  // ------------------------------------------------------------ #56 Annonce avec commande « À la une » non payée
  const ownerEmail = `proprio.reliq4.${stamp}@wisal.test`;
  const ownerApi = await registerUser(ownerEmail, 'owner');
  const created = await ownerApi('/api/immo/my-listings', {
    body: { transaction: 'rent', category: 'medical_floor', title: `Plateau médical lumineux ${stamp}`, description: 'Plateau lumineux au 2e étage avec ascenseur, arrivées d’eau prévues pour trois fauteuils, proche tramway.', city: 'Casablanca', price: 15000, priceUnit: 'month', surfaceM2: 110, details: {} },
  });
  const ownerId = psql(`select id from users where email=${q(ownerEmail)}`);
  const orderId = psql(`insert into promotion_orders (listing_id, user_id, offer_key, label, days, priority, price_cents) values (${q(created.id)}, ${q(ownerId)}, 'semaine', '7 jours', 7, 5, 14900) returning id`).split('\n')[0];
  const ref = `WSL-E2E-${stamp}`;
  psql(`insert into payments (reference, payable_type, payable_id, user_id, payer_email, amount_cents, status, expires_at) values (${q(ref)}, 'promotion', ${q(orderId)}, ${q(ownerId)}, ${q(ownerEmail)}, 14900, 'created', now() + interval '1 hour')`);
  const owner = await newPage(390);
  await siteLogin(owner, ownerEmail, '/espace/annonces');
  await gotoReady(owner, `${SITE}/espace/annonces?annonce=${created.id}`);
  await owner.waitForSelector(`[data-ad="${created.id}"]`);
  await owner.evaluate((id) => [...document.querySelectorAll(`[data-ad="${id}"] button`)].find((b) => b.textContent?.trim() === 'Supprimer')?.click(), created.id);
  await waitText(owner, 'Supprimer définitivement ?');
  await owner.evaluate((id) => [...document.querySelectorAll(`[data-ad="${id}"] button`)].find((b) => b.textContent?.trim() === 'Supprimer définitivement')?.click(), created.id);
  await owner.waitForFunction((id) => !document.querySelector(`[data-ad="${id}"]`), { timeout: 60000 }, created.id);
  await waitDb(`select count(*) from listings where id=${q(created.id)}`, '0', 'annonce supprimée');
  if (psql(`select status from payments where reference=${q(ref)}`) !== 'cancelled') throw new Error('paiement en attente non annulé');
  ok('#56 annonce avec commande « À la une » non payée supprimée (mobile), paiement en attente annulé');

  // ------------------------------------------------------------ #57 ?promouvoir= d'une offre d'emploi
  const recEmail = `recruteur.reliq4.${stamp}@wisal.test`;
  const recApi = await registerUser(recEmail, 'practitioner', { organizationName: `Cabinet Reliquats ${stamp}` });
  const job = await recApi('/api/career/my-jobs', {
    body: { transaction: 'cdi', category: 'dental_assistant', title: `Assistante dentaire confirmée ${stamp}`, description: 'Cabinet moderne au centre de Casablanca cherche une assistante dentaire confirmée pour un poste à temps plein : stérilisation, accueil, travail à quatre mains.', city: 'Casablanca', details: { experienceLevel: 'experienced', schedule: 'full_time' } },
  });
  await recApi(`/api/career/my-jobs/${job.id}/submit`, { method: 'POST' });
  await asStaff(staff, `/api/admin/moderation/listings/${job.id}/decision`, { body: { decision: 'approve' } });
  await waitDb(`select status from listings where id=${q(job.id)}`, 'published', 'offre publiée');
  // Plusieurs offres : l'offre visée doit être amenée à l'écran
  for (let i = 0; i < 6; i++) psql(`insert into listings (rubric, transaction, category, title, slug, description, city, owner_id, status, published_at, expires_at) values ('career', 'cdi', 'secretary', 'Secrétaire ${i} ${stamp}', 'secretaire-${i}-${stamp}', 'Cabinet recherche une secrétaire médicale pour l’accueil et la gestion des rendez-vous.', 'Rabat', (select id from users where email=${q(recEmail)}), 'published', now() + interval '${i + 1} minutes', now() + interval '30 days')`);
  const rec = await newPage();
  await siteLogin(rec, recEmail);
  await gotoReady(rec, `${SITE}/espace/career/offres?promouvoir=${job.id}`);
  await rec.waitForSelector(`[data-ad="${job.id}"][data-highlight]`);
  await rec.waitForSelector(`[data-ad="${job.id}"] [role=radiogroup]`, { timeout: 60000 });
  await sleep(500);
  const inView = await rec.evaluate((id) => {
    const r = document.querySelector(`[data-ad="${id}"]`).getBoundingClientRect();
    return r.top < innerHeight && r.bottom > 0;
  }, job.id);
  if (!inView) throw new Error('offre visée hors de l’écran');
  ok('#57 ?promouvoir= : offre d’emploi mise en évidence, à l’écran, choix de formule « À la une » ouvert');

  // ------------------------------------------------------------ #52 Profils correspondants / Offres pour vous
  const candEmail = `candidate.reliq4.${stamp}@wisal.test`;
  await registerUser(candEmail, 'candidate');
  psql(`insert into candidate_profiles (user_id, headline, profession, experience_level, years_experience, city, visibility) values ((select id from users where email=${q(candEmail)}), 'Assistante dentaire ${stamp}', 'dental_assistant', 'experienced', 5, 'Casablanca', 'searchable')`);
  await gotoReady(rec, `${SITE}/espace/career/offres/${job.id}`);
  await rec.waitForSelector('[data-testid=matching-profiles]');
  await rec.waitForFunction((h) => document.querySelector('[data-testid=matching-profiles]')?.textContent?.includes(h), { timeout: 60000 }, `Assistante dentaire ${stamp}`);
  const reasons = await rec.evaluate((h) => [...document.querySelectorAll('[data-testid=matching-profiles] [data-candidate]')].find((li) => li.textContent?.includes(h))?.querySelector('[data-match]')?.textContent ?? '', `Assistante dentaire ${stamp}`);
  if (!/Même ville/.test(reasons) || !/Expérience demandée/.test(reasons) || !/Même métier/.test(reasons)) throw new Error(`critères absents : ${reasons}`);
  ok('#52 fiche offre : « Profils correspondants » avec les critères (même ville, expérience demandée, même métier)');
  const cand = await newPage(390);
  await siteLogin(cand, candEmail);
  await gotoReady(cand, `${SITE}/espace/career`);
  await cand.waitForSelector(`[data-testid=jobs-for-you] [data-job="${job.id}"]`, { timeout: 60000 });
  ok('#52 espace Emploi du candidat : « Offres pour vous » propose l’offre correspondante (mobile)');

  // ------------------------------------------------------------ #59 Compte créé par l'équipe
  const invitedEmail = `invite.reliq4.${stamp}@wisal.test`;
  await asStaff(staff, '/api/admin/accounts/users', { body: { email: invitedEmail, firstName: 'Salma', lastName: 'Invitée', phone: '0612345678', accountType: 'candidate', sendInvite: false } });
  // Le client choisit son mot de passe (même parcours que l'e-mail d'invitation : code de « mot de passe oublié »)
  const anon = apiClient();
  const mark = logMark();
  await anon('/api/auth/forgot-password', { body: { email: invitedEmail } });
  await anon('/api/auth/reset-password', { body: { email: invitedEmail, code: await otpFor(invitedEmail, { after: mark }), password: PASSWORD } });
  const inv = await newPage(390);
  await siteLogin(inv, invitedEmail, '/espace/favoris');
  await inv.waitForFunction(() => location.pathname === '/conditions/accepter', { timeout: 60000 });
  await inv.waitForSelector('[data-testid=terms-acceptance]');
  await waitText(inv, 'créé par notre équipe');
  if (psql(`select terms_accepted_at is null from users where email=${q(invitedEmail)}`) !== 't') throw new Error('acceptation enregistrée trop tôt');
  // L'espace reste fermé tant que les conditions ne sont pas acceptées
  await gotoReady(inv, `${SITE}/espace/profil`);
  await inv.waitForFunction(() => location.pathname === '/conditions/accepter', { timeout: 60000 });
  await inv.waitForSelector('[data-testid=terms-acceptance]');
  await clickText(inv, 'Accepter et continuer');
  await inv.waitForFunction(() => location.pathname === '/espace/profil', { timeout: 60000 });
  const accepted = psql(`select terms_version from users where email=${q(invitedEmail)} and terms_accepted_at is not null`);
  if (!/^cgu:/.test(accepted)) throw new Error(`version non enregistrée : ${accepted}`);
  ok(`#59 compte créé par l’équipe : conditions à accepter à la première connexion, espace fermé avant, version « ${accepted.split(';')[0]} » enregistrée`);

  // ------------------------------------------------------------ #51 Pages catégories
  const cats = await fetch(`${API}/api/seo/categories`).then((r) => r.json());
  const indexable = cats.items.find((c) => c.indexable);
  const thin = cats.items.find((c) => !c.indexable);
  for (const [c, noindex] of [
    [indexable, false],
    [thin, true],
  ]) {
    if (!c) continue;
    const res = await fetch(`${SITE}${c.path}`);
    const html = await res.text();
    if (res.status !== 200) throw new Error(`${c.path} → ${res.status}`);
    if (!html.includes('"@type":"BreadcrumbList"')) throw new Error(`${c.path} : BreadcrumbList absent`);
    if (/<meta name="robots" content="noindex/.test(html) !== noindex) throw new Error(`${c.path} : robots inattendu`);
  }
  if ((await fetch(`${SITE}/career/metier/metier-inexistant-${stamp}`)).status !== 404) throw new Error('catégorie inconnue sans 404');
  const sm = await fetch(`${API}/api/seo/sitemap/categories`).then((r) => r.json());
  if (thin && sm.items.some((i) => i.path === thin.path)) throw new Error('page mince dans le plan du site');
  ok(`#51 pages catégories : ${indexable?.path ?? '—'} indexable, ${thin?.path ?? '—'} en noindex et hors plan du site, 404 pour une catégorie inconnue`);

  if (errors.length) throw new Error(`erreurs JavaScript : ${errors.join(' | ')}`);
  console.log('E2E_RELIQUATS_4_OK');
} finally {
  await browser.close();
}
