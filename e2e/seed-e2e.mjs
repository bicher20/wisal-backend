// Données de démonstration pour TOUS les e2e d'un environnement (idempotent : relançable sans doublon).
// Usage : set -a; . ./e2e.env; set +a; node seed-e2e.mjs (voir README.md)
// Prérequis : API + worker de l'environnement démarrés (les seeds Transfer/Equip passent par l'API).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { API, BACKEND_DIR, DB, psql, writeState, E2E_DIR } from './e2e-env.mjs';

const ok = (s) => console.log('✔', s);
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: BACKEND_DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: process.env, ...opts }).trim();
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;

const health = await fetch(`${API}/health`).then((r) => r.json()).catch(() => null);
if (health?.status !== 'ok') throw new Error(`API ${API} indisponible`);
const dbOfApi = run('node', ['-e', "require('dotenv').config();process.stdout.write(new URL(process.env.DATABASE_URL).pathname.slice(1))"]);
if (dbOfApi !== DB) throw new Error(`BACKEND_DIR pointe sur la base ${dbOfApi}, l'environnement sur ${DB}`);

// 1. Immo, textes légaux, Wisal Media (scripts du dépôt, déjà idempotents)
for (const s of ['seed:demo', 'seed:legal', 'seed:media']) ok(`${s} : ${run('npm', ['run', '-s', s]).split('\n').pop()}`);
// Annonces de démo laissées « en modération » par un e2e-admin interrompu (il en dépublie une puis l'approuve) : republiées
psql("update listings set status='published', published_at=coalesce(published_at, now()) where rubric='immo' and status='pending_review' and owner_id in (select id from users where email in ('proprietaire.demo@wisal.test','agence.demo@wisal.test'))");
// Base copiée d'un environnement plus ancien : une annonce de démo arrivée à expiration (fiche en 404) est prolongée
psql("update listings set expires_at=now() + interval '60 days' where rubric='immo' and status='published' and expires_at <= now() and owner_id in (select id from users where email in ('proprietaire.demo@wisal.test','agence.demo@wisal.test'))");
writeState('slug', psql("select slug from listings where rubric='immo' and status='published' and title like 'Plateau médical de 120 m²%' limit 1"));

// 2. Transfer (6 cessions publiées) + slug de l'annonce testée
ok(run('node', [`${E2E_DIR}/seed-transfer.mjs`]).split('\n').pop());

// 3. Equip : catalogue Wisal + 2 reventes vérifiées
ok(run('node', [`${E2E_DIR}/seed-equip.mjs`]).split('\n').pop());
ok(run('node', [`${E2E_DIR}/seed-equip-resales.mjs`]).split('\n').pop());

// 4. Supply : catalogue, villes de livraison, code promo, vente flash
// seed-supply.mts est idempotent et non destructif (20/12) : relancé à chaque fois, il complète ce qui manque
ok(run('npx', ['tsx', `${E2E_DIR}/seed-supply.mts`]).split('\n').pop());

// 5. « À la une » : une Sélection Wisal à Casablanca (2,45 M MAD, vente) et une Sponsorisée à Rabat
for (const [title, kind] of [
  ['Cabinet dentaire équipé, deux fauteuils, clé en main', 'editorial'],
  ['Appartement à usage professionnel de 140 m² à Agdal', 'sponsored'],
]) {
  const id = psql(`select id from listings where title=${q(title)} and status='published'`);
  if (!id) throw new Error(`annonce de démo absente : ${title}`);
  const live = psql(`select count(*) from listing_promotions where listing_id=${q(id)} and status='active' and ends_at > now()`);
  if (live === '0') psql(`insert into listing_promotions (listing_id, kind, priority, ends_at, note) values (${q(id)}, '${kind}', 5, now() + interval '90 days', 'Données de démonstration e2e')`);
}
// Comptes de démonstration des parcours (*.demo@wisal.test) créés avant #59 : CGU acceptées comme à leur première
// connexion ; sinon l'API refuse leurs écritures (#62, 403 TERMS_REQUIRED) et les parcours scriptés échouent
psql("update users set terms_accepted_at = now(), terms_version = 'cgu:' || coalesce((select value #>> '{}' from settings where key = 'legal.termsVersion'), '1') where email like '%.demo@wisal.test' and kind = 'customer'");
// Mises en avant d'EXEMPLE (seed:demo) en pause dans cet environnement : e2e-featured vérifie l'encart filtré par ville
psql("update listing_promotions set status='paused' where is_example and status='active'");
// Base copiée d'un environnement plus ancien : seules les deux mises en avant ci-dessus restent actives sur les annonces Immo
// de démonstration (une annonce prolongée plus haut pouvait réactiver une ancienne mise en avant et fausser e2e-featured)
psql("update listing_promotions set status='paused' where status='active' and coalesce(note, '') <> 'Données de démonstration e2e' and listing_id in (select id from listings where rubric='immo' and owner_id in (select id from users where email in ('proprietaire.demo@wisal.test','agence.demo@wisal.test')))");
ok('mises en avant « À la une » actives');

// 6. Fichiers d'entrée des parcours (photos et PDF neutres générés)
const sharp = createRequire(`${BACKEND_DIR}/package.json`)('sharp');
mkdirSync('/tmp/e2e-photos', { recursive: true });
for (const [i, c] of ['#E6EAEE', '#ECE7DF'].entries()) {
  const f = `/tmp/e2e-photos/photo${i + 1}.jpg`;
  if (!existsSync(f)) await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900"><rect width="1200" height="900" fill="${c}"/><rect x="300" y="250" width="600" height="400" rx="20" fill="#FFFFFF"/></svg>`)).jpeg().toFile(f);
}
if (!existsSync('/tmp/db-realisation.jpg')) await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900"><rect width="1200" height="900" fill="#EEF2F6"/><rect x="200" y="300" width="800" height="300" fill="#CBD5E1"/></svg>')).jpeg().toFile('/tmp/db-realisation.jpg');
if (!existsSync('/tmp/db-devis.pdf')) throw new Error('/tmp/db-devis.pdf absent (PDF de devis du parcours Design + Build)');
ok('fichiers d’entrée présents');
// Données fictives des rubriques encore vides (Campus, Emploi, Formation…) : e2e-ux-2 (décision du 18/12, jamais en production)
ok(run('npm', ['run', '-s', 'seed:fictif-dev']).split('\n').pop());
console.log('SEED_E2E_OK');
