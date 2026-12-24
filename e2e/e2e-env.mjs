// Configuration commune des e2e Wisal : une seule source pour les adresses, la base, le journal du worker et le clone de l'API.
// Par défaut : l'environnement d'intégration (site :3000, API :4000, base wisal_dev, /tmp/worker.log, /home/claude/wisal-backend).
// Un environnement isolé se décrit par variables (voir e2e.env.example et README.md) :
//   SITE, API, ADMIN_URL, DB, WORKER_LOG, BACKEND_DIR, E2E_STATE, FAKE_CMI_PORT
//   PGHOST, PGPORT, PGUSER, CHROME_PATH, REDIS_URL (A14-5 : ni socket, ni Chrome, ni redis-cli imposés)
// Les anciens noms (FRONT_URL, BASE, WISAL_BASE, API_URL, WISAL_API, PGDB, WISAL_DB, API_DIR) restent acceptés.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const env = process.env;
const dbName = (v) => (v && v.includes('/') ? v.split('/').pop() : v);

export const SITE = env.SITE ?? env.FRONT_URL ?? env.BASE ?? env.WISAL_BASE ?? 'http://localhost:3000';
export const API = env.API ?? env.API_URL ?? env.WISAL_API ?? 'http://localhost:4000';
export const ADMIN = env.ADMIN_URL ?? 'http://localhost:3200';
export const DB = dbName(env.DB ?? env.PGDB ?? env.WISAL_DB) ?? 'wisal_dev';
export const WORKER_LOG = env.WORKER_LOG ?? '/tmp/worker.log';
export const BACKEND_DIR = env.BACKEND_DIR ?? env.API_DIR ?? '/home/claude/wisal-backend';
/** Dossier des fichiers d'état propres à l'environnement (slugs de démo, compte équipe de seed). */
export const STATE = env.E2E_STATE ?? '/tmp';
export const FAKE_CMI_PORT = Number(env.FAKE_CMI_PORT ?? 4296);
export const CHROME = env.CHROME_PATH ?? (process.platform === 'win32' ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' : '/usr/bin/google-chrome');
export const SHOTS = env.E2E_SHOTS ?? '/tmp/shots';
mkdirSync(SHOTS, { recursive: true });
mkdirSync(STATE, { recursive: true });

/**
 * Compteurs de limite de débit : chaque e2e est un visiteur indépendant, mais tous viennent de 127.0.0.1.
 * Enchaîner les parcours dépasse la limite globale de l'API (600 requêtes / 15 min par IP), ce qu'un vrai visiteur
 * ne fait pas. Si REDIS_DB (base Redis de l'API de l'environnement) est fourni, les compteurs rl:* y sont remis à zéro
 * au début de chaque e2e. Sans REDIS_DB, rien n'est touché (jamais de remise à zéro d'un Redis partagé par défaut).
 */
export const REDIS_DB = env.REDIS_DB;
/** Remet à zéro les compteurs rl:* de la base REDIS_DB (client Redis de l'API, sans redis-cli). */
export async function viderLimites() {
  if (REDIS_DB === undefined || env.E2E_KEEP_RATE_LIMITS === '1') return;
  const { Redis } = createRequire(path.join(BACKEND_DIR, 'package.json'))('ioredis');
  const url = new URL(env.REDIS_URL ?? 'redis://127.0.0.1:6379');
  url.pathname = `/${Number(REDIS_DB)}`;
  const redis = new Redis(url.href);
  try {
    let curseur = '0';
    do {
      const [suite, cles] = await redis.scan(curseur, 'MATCH', 'rl:*', 'COUNT', 500);
      curseur = suite;
      if (cles.length) await redis.del(...cles);
    } while (curseur !== '0');
  } finally {
    redis.disconnect();
  }
}
await viderLimites();

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Dossier des scripts e2e (wisal-backend/e2e), quel que soit le chemin d'appel (lien /home/claude/tools compris). */
export const E2E_DIR = path.dirname(fileURLToPath(import.meta.url));

/**
 * Attente d'une page prête, sans « networkidle2 » : le build de production précharge les liens visibles et Chrome
 * diffère puis abandonne ces requêtes, si bien que le réseau n'est parfois jamais « calme ». On attend l'évènement
 * load, la fin du streaming (plus de frontière Suspense en attente), l'hydratation React des liens, boutons et champs
 * du contenu (hors cartes), puis un court calme réseau
 * facultatif (5 s au plus) pour laisser arriver les données des composants clients.
 */
export async function hydrated(page, { timeout = 120000 } = {}) {
  await page.waitForFunction(
    () => {
      const hydratedEl = (el) => Object.keys(el).some((k) => k.startsWith('__reactProps'));
      // Contenu encore en streaming (frontière Suspense non résolue) : pas prêt
      if (document.querySelector('template[id^="B:"]')) return false;
      if (![...document.querySelectorAll('a,button,input')].some(hydratedEl)) return false;
      // Tous les éléments interactifs du contenu hydratés (hors cartes : leurs boutons sont créés par la bibliothèque)
      const own = [...document.querySelectorAll('main a, main button, main input, main select, main textarea')].filter((el) => !el.closest('.leaflet-container, .maplibregl-map, .gm-style, [data-e2e-ignore-hydration]'));
      return own.every(hydratedEl);
    },
    { timeout, polling: 200 },
  );
  await page.waitForNetworkIdle({ idleTime: 300, timeout: 5000 }).catch(() => {});
}
export async function gotoReady(page, url, { timeout = 120000 } = {}) {
  const res = await page.goto(url, { waitUntil: 'load', timeout });
  await hydrated(page, { timeout });
  return res;
}
export async function reloadReady(page, { timeout = 120000 } = {}) {
  const res = await page.reload({ waitUntil: 'load', timeout });
  await hydrated(page, { timeout });
  return res;
}

/** Requête SQL sur la base de l'environnement (par défaut : socket Unix /tmp, utilisateur postgres ; PGHOST, PGPORT, PGUSER). */
export const psql = (sql) => execFileSync('psql', ['-h', env.PGHOST ?? '/tmp', '-p', env.PGPORT ?? '5432', '-U', env.PGUSER ?? 'postgres', DB, '-Atc', sql], { encoding: 'utf8' }).trim();

/** Fichier d'état de l'environnement (ex. state('slug') → <E2E_STATE>/slug). */
export const statePath = (name) => path.join(STATE, name);
export const readState = (name) => readFileSync(statePath(name), 'utf8').trim();
export const writeState = (name, value) => writeFileSync(statePath(name), String(value));

/** Taille actuelle du journal du worker : à passer à otpFor pour n'accepter qu'un code émis après ce point. */
export const logMark = () => (existsSync(WORKER_LOG) ? readFileSync(WORKER_LOG, 'utf8').length : 0);

/**
 * Code à 6 chiffres envoyé par email à `email`, lu dans le journal du worker de l'environnement
 * (boîte de test : le worker journalise les emails en développement). Attend jusqu'à `timeoutMs`.
 * `after` : position dans le journal (logMark()) ; seuls les codes écrits après sont pris en compte.
 */
export async function otpFor(email, { after = 0, timeoutMs = 60000 } = {}) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    if (existsSync(WORKER_LOG)) {
      const log = readFileSync(WORKER_LOG, 'utf8').slice(after);
      const at = log.lastIndexOf(email);
      const code = at >= 0 ? log.slice(at).match(/\b(\d{6})\b/)?.[1] : undefined;
      if (code) return code;
    }
    if (Date.now() > until) throw new Error(`code introuvable pour ${email} dans ${WORKER_LOG}`);
    await sleep(500);
  }
}

/** Client HTTP de l'API avec cookies et jeton CSRF (comme un navigateur). */
export function apiClient(base = API, extraHeaders = {}) {
  const jar = new Map();
  const chemins = new Map();
  let csrf;
  async function call(p, { method, body, form } = {}) {
    method ??= body === undefined && form === undefined ? 'GET' : 'POST';
    if (method !== 'GET' && !csrf) csrf = (await call('/api/auth/csrf')).csrfToken;
    const headers = { Accept: 'application/json', Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...extraHeaders };
    if (method !== 'GET') headers['X-CSRF-Token'] = csrf;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    // L'API ne renvoie jamais ailleurs : suivre un renvoi enverrait mots de passe et cookies à un autre serveur
    const res = await fetch(base + p, { method, headers, redirect: 'error', body: form ?? (body === undefined ? undefined : JSON.stringify(body)) });
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const [kv] = c.split(';');
      const i = kv.indexOf('=');
      jar.set(kv.slice(0, i), kv.slice(i + 1));
      chemins.set(kv.slice(0, i), /;\s*path=([^;]+)/i.exec(c)?.[1] ?? '/');
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!res.ok) throw new Error(`${method} ${p} → ${res.status} ${text.slice(0, 300)}`);
    return data;
  }
  call.jar = jar;
  /** Session ouverte ici, à poser dans un navigateur : `browserContext.setCookie(...call.cookies())`. */
  call.cookies = () => [...jar].filter(([, value]) => value).map(([name, value]) => ({ name, value, domain: new URL(base).hostname, path: chemins.get(name) }));
  return call;
}
