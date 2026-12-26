// Banc des pannes : ses propres PostgreSQL, Redis et OpenFGA (vrais programmes, données sur disque), une fausse messagerie, un faux
// antivirus, et l'API et le worker compilés, en NODE_ENV=production, relancés comme Docker le ferait. Linux et root seulement (conteneur
// jetable) : arrêter, figer ou tuer un programme ne touche jamais rien d'autre. Aucun service extérieur, aucun secret réel.
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, chownSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import { totp } from '../totp.mjs';

if (process.platform !== 'linux' || process.getuid() !== 0) throw new Error('Pannes : à lancer en root dans un conteneur Linux jetable (e2e/README.md)');

export const RACINE = path.resolve(import.meta.dirname, '../..');
const requis = createRequire(path.join(RACINE, 'package.json'));
const pg = requis('pg');
export const Redis = requis('ioredis').Redis;
export const bullmq = requis('bullmq');
export const bibliotheque = requis;

export const TRAVAIL = mkdtempSync('/tmp/pannes-');
export const SORTIE = process.env.PANNES_SORTIE ?? (existsSync('/sortie') ? '/sortie' : TRAVAIL);
export const pause = (ms) => new Promise((r) => setTimeout(r, ms));
export const secret = () => randomBytes(24).toString('hex');
/** Même utilisateur que l'image de production : root passerait outre les droits d'un dossier en lecture seule. */
const UID = 1000;

export async function jusqua(quoi, fait, delai = 60_000, pas = 200) {
  const debut = Date.now();
  let err;
  for (;;) {
    try {
      const r = await fait();
      if (r) return Date.now() - debut;
    } catch (e) {
      err = e;
    }
    if (Date.now() - debut > delai) throw new Error(`${quoi} : toujours pas après ${delai / 1000} s${err ? ` (${err.message})` : ''}`);
    await pause(pas);
  }
}

// ------------------------------------------------------------ Processus
const enfants = new Set();
process.on('exit', () => enfants.forEach((p) => p.kill('SIGKILL')));

function lancer(nom, cmd, args, opts = {}) {
  const p = spawn(cmd, args, { cwd: RACINE, ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
  const journal = path.join(TRAVAIL, `${nom}.log`);
  for (const f of [p.stdout, p.stderr]) f.on('data', (d) => appendFileSync(journal, d));
  enfants.add(p);
  p.on('exit', () => enfants.delete(p));
  return p;
}
const statut = (pid) => {
  try {
    const t = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return { parent: Number(t.slice(t.lastIndexOf(')') + 2).split(' ')[1]) };
  } catch {
    return null;
  }
};
/** Un processus et tous ses descendants. */
export function famille(pid) {
  const tous = readdirSync('/proc').filter((x) => /^\d+$/.test(x)).map(Number).map((n) => [n, statut(n)?.parent]);
  const out = [pid];
  for (let i = 0; i < out.length; i++) for (const [n, parent] of tous) if (parent === out[i]) out.push(n);
  return out;
}
const commande = (pid) => {
  try { return readFileSync(`/proc/${pid}/cmdline`, 'utf8'); } catch { return null; }
};
/** Mémoire propre (Mo) : anonyme et partagée en mémoire, ce que la limite d'un conteneur compte sans pouvoir le reprendre. */
export function memoire(pids) {
  let ko = 0;
  for (const pid of pids) {
    // Enfant tout juste créé, pas encore devenu ffmpeg ou qpdf : il partage la mémoire de l'API, elle serait comptée deux fois
    const parent = statut(pid)?.parent;
    if (pids.includes(parent) && commande(pid) === commande(parent)) continue;
    try {
      const t = readFileSync(`/proc/${pid}/status`, 'utf8');
      for (const nom of ['RssAnon', 'RssShmem']) ko += Number(new RegExp(`^${nom}:\\s+(\\d+)`, 'm').exec(t)?.[1] ?? 0);
    } catch { /* fini entre-temps */ }
  }
  return ko / 1024;
}
export const poids = (dossier) => {
  let n = 0;
  for (const f of existsSync(dossier) ? readdirSync(dossier, { recursive: true }) : []) try { n += statSync(path.join(dossier, f)).size; } catch { /* effacé */ }
  return n / 1024 / 1024;
};

/** Programme de service : `arreter(signal)`, `demarrer()`, `figer()`, `reprendre()`. */
function service(nom, commande, pret) {
  let p;
  const vivant = () => !!p && p.exitCode === null && p.signalCode === null;
  const s = {
    nom,
    async demarrer() {
      if (vivant()) return;
      p = lancer(nom, ...commande());
      await jusqua(`${nom} prêt`, pret, 60_000, 50);
    },
    async arreter(signal = 'SIGTERM') {
      if (!vivant()) return;
      const fini = new Promise((r) => p.once('exit', r));
      p.kill(signal);
      await fini;
    },
    // Enfants d'abord ou après : tous reçoivent le signal, les connexions restent ouvertes sans aucune réponse
    figer: () => famille(p.pid).forEach((n) => process.kill(n, 'SIGSTOP')),
    reprendre: () => famille(p.pid).reverse().forEach((n) => process.kill(n, 'SIGCONT')),
    vivant,
    pid: () => p.pid,
  };
  return s;
}
export const ouvert = (port) => new Promise((ok) => {
  const c = net.connect({ port, host: '127.0.0.1' });
  c.once('connect', () => (c.destroy(), ok(true))).once('error', () => ok(false));
});

// ------------------------------------------------------------ PostgreSQL, Redis, OpenFGA
export const PORTS = { pg: 55432, redis: 56390, fga: 58080, fgaGrpc: 58081, api: 54000, mail: 52525, clam: 53310, relais: 55500 };
const PGDATA = path.join(TRAVAIL, 'pg');
const idPostgres = (o) => Number(execFileSync('id', [o, 'postgres'], { encoding: 'utf8' }));
const commePostgres = { uid: idPostgres('-u'), gid: idPostgres('-g'), cwd: '/tmp', env: { PATH: process.env.PATH, LC_ALL: 'C.UTF-8' } };
export const urlBase = (nom, port = PORTS.pg) => `postgresql://postgres@127.0.0.1:${port}/${nom}`;
export async function sql(texte, valeurs = [], base = 'wisal_pannes') {
  const c = new pg.Client({ connectionString: urlBase(base) });
  c.on('error', () => undefined);
  await c.connect();
  try {
    return (await c.query(texte, valeurs)).rows;
  } finally {
    await c.end().catch(() => undefined);
  }
}
// fsync actif : après un arrêt brutal, ce qui a été confirmé doit être encore là
export const postgres = service('postgres', () => ['postgres', ['-D', PGDATA, '-p', String(PORTS.pg), '-k', '/tmp', '-c', 'max_connections=100'], commePostgres], () => sql('select 1', [], 'postgres').then(() => true));
export const redis = service('redis', () => ['redis-server', ['--port', String(PORTS.redis), '--bind', '127.0.0.1', '--appendonly', 'yes', '--maxmemory', '256mb', '--maxmemory-policy', 'noeviction', '--dir', path.join(TRAVAIL, 'redis')]], async () => {
  const c = new Redis(PORTS.redis, '127.0.0.1', { lazyConnect: true, maxRetriesPerRequest: 0, retryStrategy: () => null });
  c.on('error', () => undefined);
  try {
    await c.connect();
    return (await c.ping()) === 'PONG';
  } finally {
    c.disconnect();
  }
});
export const viderRedis = async () => {
  const c = new Redis(PORTS.redis, '127.0.0.1');
  await c.flushall();
  c.disconnect();
};
const cleFga = secret();
const envFga = { PATH: process.env.PATH, OPENFGA_DATASTORE_ENGINE: 'postgres', OPENFGA_DATASTORE_URI: `postgres://postgres@127.0.0.1:${PORTS.pg}/openfga?sslmode=disable`, OPENFGA_AUTHN_METHOD: 'preshared', OPENFGA_AUTHN_PRESHARED_KEYS: cleFga, OPENFGA_PLAYGROUND_ENABLED: 'false', OPENFGA_METRICS_ENABLED: 'false', OPENFGA_LOG_LEVEL: 'error', OPENFGA_HTTP_ADDR: `127.0.0.1:${PORTS.fga}`, OPENFGA_GRPC_ADDR: `127.0.0.1:${PORTS.fgaGrpc}` };
const binFga = process.env.OPENFGA_BIN ?? 'openfga';
export const openfga = service('openfga', () => [binFga, ['run'], { env: envFga }], () => fetch(`http://127.0.0.1:${PORTS.fga}/healthz`).then((r) => r.ok));
/** Appel direct à OpenFGA, sans passer par l'API. */
export const fga = async (chemin, corps) => {
  const r = await fetch(`http://127.0.0.1:${PORTS.fga}/stores/${env.OPENFGA_STORE_ID}${chemin}`, { method: 'POST', headers: { Authorization: `Bearer ${cleFga}`, 'Content-Type': 'application/json' }, body: JSON.stringify(corps) });
  if (!r.ok) throw new Error(`OpenFGA ${chemin} : ${r.status} ${await r.text()}`);
  return r.json();
};

// ------------------------------------------------------------ Fausse messagerie (Resend) et faux antivirus
/** `mode` : ok, erreur (500), limite (429), fige (aucune réponse), perdu (accepté, mais la réponse n'arrive jamais). */
export const messagerie = { mode: 'ok', recus: [], appels: 0, cles: new Map() };
http.createServer((req, res) => {
  const morceaux = [];
  req.on('data', (d) => morceaux.push(d)).on('end', () => {
    if (req.method === 'HEAD') return res.writeHead(404).end();
    messagerie.appels++;
    const { mode } = messagerie;
    const dire = (s, o) => res.writeHead(s, { 'content-type': 'application/json' }).end(JSON.stringify(o));
    if (mode === 'fige') return;
    if (mode === 'erreur') return dire(500, { statusCode: 500, name: 'internal_server_error', message: 'panne simulée' });
    if (mode === 'limite') return dire(429, { statusCode: 429, name: 'rate_limit_exceeded', message: 'trop de requêtes' });
    const m = JSON.parse(Buffer.concat(morceaux).toString() || '{}');
    const cle = req.headers['idempotency-key'];
    // Comme Resend : une clé déjà vue rend la première réponse sans second envoi
    let id = cle && messagerie.cles.get(cle);
    if (!id) {
      id = randomBytes(8).toString('hex');
      if (cle) messagerie.cles.set(cle, id);
      messagerie.recus.push({ to: [].concat(m.to)[0], sujet: m.subject, texte: m.text ?? '', type: m.tags?.[0]?.value, cle, a: Date.now() });
    }
    if (mode === 'perdu') return res.destroy();
    dire(200, { id });
  });
}).listen(PORTS.mail, '127.0.0.1');
export async function codeRecu(email, depuis) {
  let code;
  await jusqua(`code reçu par ${email}`, () => (code = messagerie.recus.slice(depuis).findLast((m) => m.to === email && /\b\d{6}\b/.test(m.texte))?.texte.match(/\b\d{6}\b/)[0]), 60_000, 50);
  return code;
}
export const antivirus = { mode: 'ok' };
net.createServer((s) => {
  if (antivirus.mode === 'refus') return s.destroy();
  let fin = Buffer.alloc(0);
  s.on('error', () => undefined).on('data', (d) => {
    fin = Buffer.concat([fin, d]).subarray(-4);
    if (antivirus.mode === 'ok' && fin.equals(Buffer.alloc(4))) s.end('stream: OK\0');
  });
}).listen(PORTS.clam, '127.0.0.1');

/** Relais TCP : retard ajouté à chaque morceau, coupure de toutes les connexions, refus. */
export function relais(cible, port) {
  const etat = { retard: 0, refuse: false };
  const ouvertes = new Set();
  const s = net.createServer((a) => {
    if (etat.refuse) return a.destroy();
    const b = net.connect(cible, '127.0.0.1');
    for (const [x, y] of [[a, b], [b, a]]) {
      ouvertes.add(x);
      x.on('data', (d) => (etat.retard ? setTimeout(() => y.destroyed || y.write(d), etat.retard) : y.write(d)));
      x.on('error', () => undefined).on('close', () => (ouvertes.delete(x), y.destroy()));
    }
  }).listen(port, '127.0.0.1');
  return { etat, couper: () => ouvertes.forEach((c) => c.destroy()), fermer: () => (ouvertes.forEach((c) => c.destroy()), s.close()) };
}

// ------------------------------------------------------------ API et worker, comme dans le compose de production
export const STOCKAGE = path.join(TRAVAIL, 'stockage');
/** Réglages posés par l'image de production (étape finale du Dockerfile). */
const envImage = Object.fromEntries([...readFileSync(path.join(RACINE, 'Dockerfile'), 'utf8').split(/^FROM /m).at(-1).matchAll(/^ENV (\w+)=(\S+)$/gm)].map((m) => [m[1], m[2]]));
export const env = {
  ...envImage, PATH: process.env.PATH, HOME: '/tmp', NODE_ENV: 'production', PORT: String(PORTS.api), HOST: '127.0.0.1', WEB_URL: 'http://site.test', ADMIN_URL: 'http://admin.test',
  API_PUBLIC_URL: `http://127.0.0.1:${PORTS.api}`, MEDIA_PUBLIC_URL: 'http://media.test', TRUST_PROXY_HOPS: '1',
  DATABASE_URL: urlBase('wisal_pannes'), REDIS_URL: `redis://127.0.0.1:${PORTS.redis}`,
  OPENFGA_API_URL: `http://127.0.0.1:${PORTS.fga}`, OPENFGA_API_TOKEN: cleFga,
  JWT_SECRET: secret(), TOKEN_PEPPER: secret(), API_INTERNAL_TOKEN: secret(),
  RESEND_API_KEY: 're_factice', RESEND_BASE_URL: `http://127.0.0.1:${PORTS.mail}`, EMAIL_RATE_PER_SECOND: '10', EMAIL_ASSETS_URL: `http://127.0.0.1:${PORTS.mail}/`,
  CLAMAV_HOST: '127.0.0.1', CLAMAV_PORT: String(PORTS.clam), STORAGE_LOCAL_ROOT: STOCKAGE, GEOCODER_PROVIDER: 'none',
};
const COMMANDES = {
  api: 'ids=$(node dist/scripts/authz-sync.js) && eval "$ids" && node dist/src/db/migrate.js && exec node dist/src/server.js',
  worker: 'ids=$(node dist/scripts/authz-sync.js) && eval "$ids" && exec node dist/src/worker.js',
};
/** Conteneur : la commande du compose, relancée à chaque arrêt (`restart: unless-stopped`) tant qu'on ne l'arrête pas soi-même. */
function conteneur(nom) {
  let p, voulu = false;
  const c = {
    nom, arrets: [], tmp: path.join(TRAVAIL, `tmp-${nom}`), plus: {},
    demarrer() {
      voulu = true;
      mkdirSync(c.tmp, { recursive: true });
      chownSync(c.tmp, UID, UID);
      p = lancer(nom, 'sh', ['-c', COMMANDES[nom]], { uid: UID, gid: UID, env: { ...env, TMPDIR: c.tmp, ...c.plus } });
      p.once('exit', (code, signal) => {
        c.arrets.push({ a: Date.now(), code, signal });
        if (voulu) setTimeout(() => voulu && c.demarrer(), 1000);
      });
    },
    /** Tué de l'extérieur : relancé comme par Docker. */
    tuer(signal = 'SIGKILL') {
      const fini = new Promise((r) => p.once('exit', (code, s) => r({ code, signal: s })));
      p.kill(signal);
      return fini;
    },
    async arreter(signal = 'SIGTERM') {
      voulu = false;
      return p && p.exitCode === null && p.signalCode === null ? c.tuer(signal) : undefined;
    },
    pid: () => p.pid,
    journal: () => (existsSync(path.join(TRAVAIL, `${nom}.log`)) ? readFileSync(path.join(TRAVAIL, `${nom}.log`), 'utf8') : ''),
  };
  return c;
}
export const api = conteneur('api');
export const worker = conteneur('worker');
export const API = `http://127.0.0.1:${PORTS.api}`;
export const apiRepond = () => fetch(`${API}/health/live`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
export const workerSain = async () => (await (await fetch(`${API}/health/ready`, { signal: AbortSignal.timeout(5000) })).json()).checks.worker === 'ok';

/** PostgreSQL seul, sur des données neuves. */
export async function installerPostgres() {
  execFileSync('chmod', ['755', TRAVAIL]);
  mkdirSync(PGDATA);
  chownSync(PGDATA, commePostgres.uid, commePostgres.gid);
  execFileSync('initdb', ['-D', PGDATA, '-A', 'trust', '-U', 'postgres', '--locale=C.UTF-8', '-E', 'UTF8'], { ...commePostgres, stdio: 'ignore' });
  await postgres.demarrer();
}
export async function installer() {
  mkdirSync(path.join(TRAVAIL, 'redis'));
  for (const d of ['', 'public', 'private']) {
    mkdirSync(path.join(STOCKAGE, d), { recursive: true });
    chownSync(path.join(STOCKAGE, d), UID, UID);
  }
  await installerPostgres();
  for (const b of ['wisal_pannes', 'openfga']) await sql(`create database ${b}`, [], 'postgres');
  await redis.demarrer();
  execFileSync(binFga, ['migrate'], { env: envFga, stdio: 'ignore' });
  await openfga.demarrer();
  const ids = execFileSync('node', ['dist/scripts/authz-sync.js'], { cwd: RACINE, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  for (const nom of ['OPENFGA_STORE_ID', 'OPENFGA_MODEL_ID']) env[nom] = new RegExp(`${nom}=(\\S+)`).exec(ids)[1];
  api.demarrer();
  await jusqua('API prête', apiRepond, 120_000);
  worker.demarrer();
  await jusqua('worker sain', workerSain, 120_000);
}
export async function toutArreter() {
  for (const s of [postgres, redis, openfga]) if (s.vivant()) s.reprendre();
  await Promise.all([api.arreter(), worker.arreter()]);
  await openfga.arreter();
  await redis.arreter();
  await postgres.arreter('SIGINT');
  mkdirSync(path.join(SORTIE, 'journaux'), { recursive: true });
  for (const f of readdirSync(TRAVAIL).filter((x) => x.endsWith('.log'))) {
    const vers = path.join(SORTIE, 'journaux', f);
    rmSync(vers, { force: true });
    writeFileSync(vers, readFileSync(path.join(TRAVAIL, f)));
  }
}

// ------------------------------------------------------------ Client
let nIp = 0;
/** Navigateur : cookies, jeton CSRF. Une adresse IP par appel : les limites de tentatives ne sont pas l'objet ici. Ne lève jamais : une coupure est un résultat (`status` 0). */
export function navigateur() {
  const cookies = new Map();
  let csrf;
  const appel = async (chemin, { method, body, form, cle, delai = 120_000, signal } = {}) => {
    method ??= body === undefined && form === undefined ? 'GET' : 'POST';
    if (method !== 'GET' && !csrf) csrf = (await appel('/api/auth/csrf')).body?.csrfToken;
    nIp++;
    const ip = `10.${(nIp >> 16) & 255}.${(nIp >> 8) & 255}.${nIp & 255}`;
    const debut = performance.now();
    try {
      const r = await fetch(API + chemin, {
        method, signal: signal ?? AbortSignal.timeout(delai), body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
        headers: { 'X-Forwarded-For': ip, Cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; '), ...(csrf && method !== 'GET' ? { 'X-CSRF-Token': csrf } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(cle ? { 'Idempotency-Key': cle } : {}) },
      });
      const texte = await r.text();
      for (const c of r.headers.getSetCookie()) {
        const [, k, v] = /^([^=]+)=([^;]*)/.exec(c);
        if (v) cookies.set(k, v);
        else cookies.delete(k);
      }
      let corps = texte;
      try { corps = JSON.parse(texte); } catch { /* pas du JSON */ }
      return { status: r.status, body: corps, texte, ms: Math.round(performance.now() - debut), rejoue: r.headers.get('idempotent-replayed') === 'true' };
    } catch (e) {
      return { status: 0, body: null, texte: String(e.cause?.code ?? e.name), ms: Math.round(performance.now() - debut) };
    }
  };
  appel.cookies = cookies;
  return appel;
}
export const exiger = (r, ...statuts) => {
  if (!statuts.includes(r.status)) throw new Error(`Réponse ${r.status} au lieu de ${statuts.join(' ou ')} : ${r.texte.slice(0, 400)}`);
  return r.body;
};
let nCompte = 0;
export async function compte(plus = {}) {
  const email = `client${++nCompte}.${Date.now().toString(36)}@parcours.test`, password = `Pannes-${secret().slice(0, 12)}7`;
  const nav = navigateur();
  const repere = messagerie.recus.length;
  exiger(await nav('/api/auth/register', { body: { email, password, firstName: 'Samir', lastName: 'Exemple', phone: '0612345678', accountType: 'practitioner', organizationName: `Cabinet ${nCompte}`, city: 'Casablanca', acceptTerms: true, ...plus } }), 202);
  exiger(await nav('/api/auth/verify-email', { body: { email, code: await codeRecu(email, repere) } }), 200);
  return { nav, email, password };
}
export async function equipe() {
  const email = `equipe.${Date.now().toString(36)}@parcours.test`, password = `Pannes-${secret().slice(0, 12)}7`;
  execFileSync('node', ['dist/scripts/create-super-admin.js', '--email', email, '--first', 'Equipe', '--last', 'Pannes', '--phone', '0611111111'], { cwd: RACINE, env, input: `${password}\n`, stdio: ['pipe', 'ignore', 'inherit'] });
  const nav = navigateur();
  const repere = messagerie.recus.length;
  const e = exiger(await nav('/api/auth/login', { body: { email, password } }), 200, 202);
  if (e.step === 'email_otp') exiger(await nav('/api/auth/login/verify', { body: { code: await codeRecu(email, repere) } }), 200);
  const cle = exiger(await nav('/api/auth/mfa/setup', { method: 'POST' }), 200).secret;
  exiger(await nav('/api/auth/mfa/enable', { body: { code: totp(cle) } }), 200);
  await jusqua('droits de l’équipe appliqués', async () => (await nav('/api/admin/crm/leads')).status === 200);
  return { nav, email, password };
}
/** Offre gratuite de la messagerie : 100 e-mails par jour. Le report au lendemain n'est pas l'objet ici. */
export const sansPlafond = async (nav) => exiger(await nav('/api/admin/settings/emails.quota', { method: 'PUT', body: { value: { proMode: true, dailyCap: 1_000_000, monthlyCap: 1_000_000, engagementDeferPct: 100, marketingDeferPct: 100, alertPct: 100 } } }), 200);
export const formulaire = (champ, contenu, nom, type) => {
  const f = new FormData();
  f.append(champ, new Blob([contenu], { type }), nom);
  return f;
};

// ------------------------------------------------------------ Résultats
export const resultats = [];
let scenario = '';
export const debutScenario = (nom) => {
  scenario = nom;
  console.log(`\n=== ${nom}`);
};
/** Une vérification : écrite, gardée, et comptée dans le code de sortie. */
export function verifier(quoi, ok, vu = '') {
  resultats.push({ scenario, quoi, ok: !!ok, vu });
  console.log(`${ok ? '  ok ' : '  KO '} ${quoi}${vu === '' ? '' : ` : ${typeof vu === 'string' ? vu : JSON.stringify(vu)}`}`);
}
export const noter = (quoi, vu) => {
  resultats.push({ scenario, quoi, vu });
  console.log(`  --  ${quoi} : ${typeof vu === 'string' ? vu : JSON.stringify(vu)}`);
};
export async function terminer(fichier) {
  await toutArreter().catch((e) => console.log(`arrêt : ${e.message}`));
  writeFileSync(path.join(SORTIE, fichier), JSON.stringify(resultats, null, 1));
  const ko = resultats.filter((r) => r.ok === false);
  console.log(`\n${resultats.filter((r) => r.ok).length} vérification(s) réussie(s), ${ko.length} en échec`);
  for (const k of ko) console.log(`KO ${k.scenario} / ${k.quoi} : ${JSON.stringify(k.vu)}`);
  process.exit(ko.length ? 1 : 0);
}
