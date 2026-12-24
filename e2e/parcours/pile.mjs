// Pile complète des parcours : base migrée, droits OpenFGA, API, worker, site et admin, chacun avec son journal.
// Les secrets sont tirés au hasard à chaque lancement. Rien n'est envoyé : sans clé Resend, le worker écrit les e-mails dans
// son journal, où les parcours lisent les codes. Les journaux gardés en pièces jointes sont masqués (`masquer`).
import { execFileSync, spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import net from 'node:net';
import path from 'node:path';

const secret = () => randomBytes(32).toString('hex');

const LOCAUX = ['localhost', '127.0.0.1', '[::1]'];
/** Refuse toute base qui n'est pas locale et réservée aux parcours : elle est migrée et remplie. */
export function verifierBase(url) {
  const u = new URL(url);
  // « ?host= » l'emporte sur l'hôte de l'adresse pour le client PostgreSQL
  if (!LOCAUX.includes(u.hostname) || u.searchParams.has('host') || !/e2e|parcours/.test(u.pathname)) throw new Error(`Base refusée : ${u.hostname}${u.pathname} (il faut une base locale dont le nom contient « e2e » ou « parcours »)`);
}

/**
 * Refuse toute adresse qui n'est pas sur cette machine : les parcours y créent des comptes et des annonces, et vident des compteurs de
 * Redis. Regarde toutes les variables lues par e2e-env.mjs, même celles qu'une autre masque. À appeler avant de l'importer.
 */
export function verifierAdresses(env = process.env) {
  for (const nom of ['SITE', 'FRONT_URL', 'BASE', 'WISAL_BASE', 'API', 'API_URL', 'WISAL_API', 'ADMIN_URL', 'REDIS_URL', 'OPENFGA_API_URL', 'DATABASE_URL']) {
    if (!env[nom]) continue;
    const hote = URL.canParse(env[nom]) ? new URL(env[nom]).hostname : 'adresse illisible';
    if (!LOCAUX.includes(hote)) throw new Error(`${nom} refusée : ${hote} (les parcours n'écrivent que sur cette machine : ${LOCAUX.join(', ')})`);
  }
  if (env.DATABASE_URL) verifierBase(env.DATABASE_URL);
}

/** Un programme écoute-t-il déjà sur ce port, sur l'une des adresses de la machine ? */
async function portPris(port) {
  const ecoute = (host) =>
    new Promise((ok) => {
      const s = net.createServer();
      s.once('error', (e) => ok(e.code === 'EADDRINUSE' || e.code === 'EACCES'));
      s.listen({ port, host, exclusive: true }, () => s.close(() => ok(false)));
    });
  const repond = (host) =>
    new Promise((ok) => {
      const s = net.connect({ port, host, timeout: 3_000 });
      const dire = (r) => {
        s.destroy();
        ok(r);
      };
      s.once('connect', () => dire(true)).once('error', () => dire(false)).once('timeout', () => dire(false));
    });
  for (const h of ['127.0.0.1', '::1']) if (await repond(h)) return true;
  for (const h of ['127.0.0.1', '0.0.0.0', '::']) if (await ecoute(h)) return true;
  return false;
}
/** Refuse un port déjà pris : les parcours enverraient comptes et mots de passe à un autre programme (installation locale, tunnel). */
export async function verifierPorts(urls) {
  for (const [nom, url] of Object.entries(urls)) {
    const port = Number(new URL(url).port || 80);
    if (await portPris(port)) throw new Error(`${nom} : le port ${port} est déjà pris par un autre programme. L'arrêter, ou choisir une autre adresse (SITE, API, ADMIN_URL)`);
  }
}
/**
 * L'API qui répond est-elle celle de ce passage ? Elle seule connaît le jeton interne tiré au hasard : elle exempte sa demande de la limite
 * globale (pas d'en-tête RateLimit), jamais une demande sans jeton ou avec un autre.
 */
export async function verifierIdentite(api, jeton) {
  const limitee = async (headers) => {
    const r = await fetch(`${api}/api/career/meta`, { headers, redirect: 'error', signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`${api} : réponse ${r.status}`);
    return r.headers.has('ratelimit');
  };
  if ((await limitee({ 'X-Wisal-Internal': jeton })) || !(await limitee({})) || !(await limitee({ 'X-Wisal-Internal': secret() }))) throw new Error(`${api} n'est pas l'API lancée pour ce passage`);
}

/**
 * Barrière réseau de Chrome : tout passe par un relais qui n'existe pas (port 9, fermé), sauf les services nommés, hôte et port. Une
 * page du site qui appelle l'extérieur, ou une vraie API inscrite à sa construction, n'atteint donc rien.
 */
export const argumentsReseau = (services) => ['--proxy-server=http://127.0.0.1:9', `--proxy-bypass-list=${['<-loopback>', ...services.map((s) => new URL(s).host)].join(';')}`];

const secrets = new Set();
/** Mot de passe ou clé créés par un parcours : à retirer de tout ce qui est gardé. */
export function garderSecret(valeur) {
  if (valeur?.length >= 8) secrets.add(valeur);
  return valeur;
}
const NOMS_SECRETS = 'pass(?:word|wd)?|mot[ _-]?de[ _-]?passe|secret|totp|otp|signature|sig|(?:access|refresh|csrf|cart|x-csrf|x-cart)?[_-]?token';
/** Codes, jetons, cookies, mots de passe et secrets retirés d'un texte avant de le garder. */
export function masquer(texte) {
  // eslint-disable-next-line no-control-regex
  let t = String(texte).replace(/\x1b\[[0-9;]*m/g, '');
  for (const s of secrets) t = t.replaceAll(s, '[masqué]');
  return t
    // Liens reçus par e-mail : le jeton est après « # »
    .replace(/(\/(?:invitation|accords)#)[^\s"'<>)]+/g, '$1[masqué]')
    .replace(/otpauth:\/\/[^\s"'<>]+/gi, '[masqué]')
    .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[jeton]')
    .replace(/\b(Bearer\s+)[\w.~+/=-]+/gi, '$1[masqué]')
    // En-têtes « Cookie: » et « Set-Cookie: » jusqu'au bout de la ligne, puis nos cookies où qu'ils soient
    .replace(/((?:set-)?cookie["']?\s*[:=]\s*["']?)(?=[^\s"'[])[^\n"']+/gi, '$1[masqué]')
    .replace(/(\bwisal_\w+["']?\s*[=:]\s*["']?)[^\s;,"'}[]+/g, '$1[masqué]')
    .replace(/([?&](?:t|token|code|email|sig|signature|secret|password)=)[^&\s"')]+/gi, '$1[masqué]')
    .replace(new RegExp(`((?<![\\w-])(?:${NOMS_SECRETS})["']?\\s*[=:]\\s*["']?)[^\\s"'&;,<>}[]+`, 'gi'), '$1[masqué]')
    .replace(/Parcours-[0-9a-f]{18}7/g, '[masqué]')
    // Clé d'application d'authentification (base 32), d'un bloc ou par groupes de quatre
    .replace(/\b(?:[A-Z2-7]{16,}|[A-Z2-7]{4}(?: [A-Z2-7]{4}){3,})\b/g, '[masqué]')
    .replace(/(?<!\d)\d{3}[ \u00a0\u202f-]?\d{3}(?!\d)/g, '[code]');
}

/** Attend un état. Une erreur marquée `fatal` arrête l'attente tout de suite. */
export async function attendre(quoi, fait, { delai = 60_000, pas = 250 } = {}) {
  const fin = Date.now() + delai;
  let derniere;
  for (;;) {
    try {
      const r = await fait();
      if (r) return r;
    } catch (e) {
      if (e.fatal) throw e;
      derniere = e;
    }
    if (Date.now() > fin) throw new Error(`${quoi} : toujours pas après ${Math.round(delai / 1000)} s${derniere ? ` (${derniere.message})` : ''}`);
    await new Promise((r) => setTimeout(r, pas));
  }
}

export function creerPile({ api: API_DIR, site: SITE_DIR, admin: ADMIN_DIR, urls, bruts, journaux }) {
  const { DATABASE_URL, REDIS_URL, OPENFGA_API_URL } = process.env;
  if (!DATABASE_URL || !REDIS_URL || !OPENFGA_API_URL) throw new Error('DATABASE_URL, REDIS_URL et OPENFGA_API_URL sont obligatoires');
  verifierAdresses({ DATABASE_URL, REDIS_URL, OPENFGA_API_URL, SITE: urls.site, API: urls.api, ADMIN_URL: urls.admin });
  const interne = secret(), revalidation = secret();
  // Rien de ce que le poste connaît des services extérieurs ne passe à l'API
  const EXTERIEUR = /^(RESEND|GOOGLE|OPENAI|SDCPP|VISUELS|CMI|CLAMAV|PHOTON|GEOCODER|UMAMI|TILES|EMAIL)_/;
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([nom]) => !EXTERIEUR.test(nom))),
    NODE_ENV: 'development', // e-mails écrits dans le journal, cookies sans https, médias servis par l'API
    HOST: '',
    PORT: new URL(urls.api).port,
    WEB_URL: urls.site,
    ADMIN_URL: urls.admin,
    API_PUBLIC_URL: urls.api,
    MEDIA_PUBLIC_URL: `${urls.api}/media`,
    STORAGE_LOCAL_ROOT: path.join(bruts, 'stockage'),
    JWT_SECRET: secret(),
    TOKEN_PEPPER: secret(),
    API_INTERNAL_TOKEN: interne,
    REVALIDATE_TOKEN: revalidation,
    SITE_REVALIDATE_URL: SITE_DIR ? `${urls.site}/api/revalidate` : '',
    // Jamais de service extérieur, même si le poste ou un .env a ces variables
    RESEND_API_KEY: '',
    GOOGLE_CLIENT_ID: '',
    GOOGLE_MAPS_BROWSER_KEY: '',
    GOOGLE_PLACES_API_KEY: '',
    OPENAI_API_KEY: '',
    CMI_CLIENT_ID: '',
    CMI_STORE_KEY: '',
    CLAMAV_HOST: '',
    PHOTON_URL: '',
    EMAIL_ASSETS_URL: '',
    GOOGLE_SEARCH_CONSOLE_CREDENTIALS: '',
    SDCPP_URL: '',
    SDCPP_API_KEY: '',
    TILES_PUBLIC_URL: '',
    UMAMI_URL: '',
    UMAMI_API_KEY: '',
    UMAMI_DATABASE_URL: '',
    VISUELS_FOURNISSEUR: 'factice',
    NEXT_TELEMETRY_DISABLED: '1',
  };
  [env.JWT_SECRET, env.TOKEN_PEPPER, interne, revalidation].forEach(garderSecret);

  const programmes = [];
  const journal = (nom) => path.join(bruts, `${nom}.log`);
  function lancer(nom, cwd, args, plus = {}) {
    mkdirSync(bruts, { recursive: true });
    writeFileSync(journal(nom), '');
    const flux = createWriteStream(journal(nom), { flags: 'a' });
    const p = spawn(process.execPath, args, { cwd, env: { ...env, ...plus }, windowsHide: true });
    p.stdout.pipe(flux, { end: false });
    p.stderr.pipe(flux, { end: false });
    programmes.push({ nom, p });
    return p;
  }
  const vivant = (nom, p) => {
    if (p.exitCode === null && p.signalCode === null) return;
    const fin = masquer(readFileSync(journal(nom), 'utf8')).trim().split('\n').slice(-8).join('\n');
    throw Object.assign(new Error(`${nom} s'est arrêté (code ${p.exitCode ?? p.signalCode})\n${fin}`), { fatal: true });
  };
  async function pret(nom, p, fait) {
    await attendre(`${nom} prêt`, () => {
      vivant(nom, p);
      return fait();
    }, { delai: 120_000 });
    // Une réponse peut venir d'un autre programme pendant que le nôtre échoue à prendre son port
    vivant(nom, p);
    console.log(`✔ ${nom} prêt`);
  }
  const repond = (url) => fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20_000) }).then((r) => r.ok, () => false);

  // API compilée (CI, comme en production) si elle existe, sinon les sources par tsx (poste)
  const compilee = existsSync(path.join(API_DIR, 'dist/src/server.js'));
  const source = (f) => (compilee ? [`dist/src/${f}.js`] : ['--import', 'tsx', `src/${f}.ts`]);
  const script = (f, { args = [], input } = {}) => execFileSync(process.execPath, ['--import', 'tsx', f, ...args], { cwd: API_DIR, env, encoding: 'utf8', input });

  /** Serveur Next autonome, comme dans l'image Docker (fichiers statiques copiés à côté de server.js après la construction). */
  function serveurNext(nom, dossier, url) {
    const autonome = path.join(dossier, '.next', 'standalone');
    if (!existsSync(path.join(autonome, 'server.js'))) throw new Error(`${nom} : ${autonome}/server.js absent, construire d'abord (npm run build)`);
    return lancer(nom, autonome, ['server.js'], { NODE_ENV: 'production', PORT: new URL(url).port, HOSTNAME: '0.0.0.0', API_INTERNAL_URL: urls.api });
  }

  return {
    script,
    async demarrer() {
      await verifierPorts({ API: urls.api, ...(SITE_DIR ? { site: urls.site } : {}), ...(ADMIN_DIR ? { admin: urls.admin } : {}) });
      execFileSync(process.execPath, source('db/migrate'), { cwd: API_DIR, env, stdio: 'inherit' });
      const ids = script('scripts/authz-bootstrap.ts');
      for (const nom of ['OPENFGA_STORE_ID', 'OPENFGA_MODEL_ID']) env[nom] = new RegExp(`${nom}=(\\S+)`).exec(ids)[1];
      const api = lancer('api', API_DIR, source('server'));
      const worker = lancer('worker', API_DIR, source('worker'));
      await pret('api', api, () => repond(`${urls.api}/health`));
      await verifierIdentite(urls.api, interne);
      await pret('worker', worker, () => readFileSync(journal('worker'), 'utf8').includes('Worker Wisal démarré'));
      if (SITE_DIR) await pret('site', serveurNext('site', SITE_DIR, urls.site), () => repond(`${urls.site}/connexion`));
      if (ADMIN_DIR) await pret('admin', serveurNext('admin', ADMIN_DIR, urls.admin), () => repond(`${urls.admin}/connexion`));
    },
    verifier: () => programmes.forEach(({ nom, p }) => vivant(nom, p)),
    /** Arrête ses propres programmes, garde les journaux masqués, efface les bruts (codes, fichiers envoyés). */
    async arreter() {
      await Promise.all(
        programmes.map(({ p }) => new Promise((fini) => {
          if (p.exitCode !== null || p.signalCode !== null) return fini();
          const force = setTimeout(() => p.kill('SIGKILL'), 30_000);
          p.once('exit', () => {
            clearTimeout(force);
            fini();
          });
          p.kill('SIGTERM');
        })),
      );
      for (const f of readdirSync(bruts).filter((x) => x.endsWith('.log'))) writeFileSync(path.join(journaux, f), masquer(readFileSync(path.join(bruts, f), 'utf8')));
      rmSync(bruts, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
