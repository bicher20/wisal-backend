// API et worker des mesures, sur une base déjà remplie. Mêmes gestes que e2e/parcours/pile.mjs, avec deux différences :
// - l'API tourne en NODE_ENV=production (journaux compacts, cookies sécurisés), comme en ligne ; le worker reste en développement,
//   sans clé Resend : il écrit les e-mails dans son journal, rien ne part ;
// - avec MESURES_CONTENEUR=1 (machine GitHub), chacun tourne dans un conteneur limité comme en production (wisal-deploy,
//   dokploy/docker-compose.yml) : Node règle son ramasse-miettes d'après cette limite, la mesure serait sinon trop belle.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { attendre, garderSecret, masquer, verifierAdresses, verifierIdentite, verifierPorts } from '../parcours/pile.mjs';
import { API_DIR, verifierBaseMesures } from './commun.mjs';

export const LIMITES_MO = { api: 768, worker: 512, postgres: 1536, redis: 384 };
const CONTENEUR = process.env.MESURES_CONTENEUR === '1';
const IMAGE = 'node:22-bookworm-slim'; // celle du Dockerfile
const secret = () => garderSecret(randomBytes(32).toString('hex'));

/** Variables de l'API : rien d'extérieur, secrets tirés au hasard. */
export function environnement({ bruts, api, site, admin }) {
  const { DATABASE_URL, REDIS_URL, OPENFGA_API_URL } = process.env;
  verifierBaseMesures(DATABASE_URL);
  if (!REDIS_URL || !OPENFGA_API_URL) throw new Error('REDIS_URL et OPENFGA_API_URL sont obligatoires');
  verifierAdresses({ REDIS_URL, OPENFGA_API_URL, SITE: site, API: api, ADMIN_URL: admin });
  return {
    NODE_ENV: 'development', PORT: new URL(api).port, WEB_URL: site, ADMIN_URL: admin, API_PUBLIC_URL: api, MEDIA_PUBLIC_URL: `${api}/media`,
    DATABASE_URL, REDIS_URL, OPENFGA_API_URL, STORAGE_LOCAL_ROOT: path.join(bruts, 'stockage'),
    JWT_SECRET: secret(), TOKEN_PEPPER: secret(), API_INTERNAL_TOKEN: secret(), REVALIDATE_TOKEN: secret(),
    // Vides, pour l'emporter sur un éventuel fichier .env
    ...Object.fromEntries(['HOST', 'SITE_REVALIDATE_URL', 'RESEND_API_KEY', 'EMAIL_ASSETS_URL', 'EMAIL_REDIRECT_TO', 'GOOGLE_CLIENT_ID', 'GOOGLE_MAPS_BROWSER_KEY', 'GOOGLE_PLACES_API_KEY', 'OPENAI_API_KEY', 'CMI_CLIENT_ID', 'CMI_STORE_KEY', 'CLAMAV_HOST', 'PHOTON_URL', 'TILES_PUBLIC_URL', 'SDCPP_URL', 'UMAMI_URL', 'UMAMI_API_KEY', 'UMAMI_DATABASE_URL', 'GOOGLE_SEARCH_CONSOLE_CREDENTIALS'].map((n) => [n, ''])),
    VISUELS_FOURNISSEUR: 'factice',
  };
}

export function creerPile({ bruts, journaux, urls }) {
  mkdirSync(bruts, { recursive: true });
  const env = environnement({ bruts, ...urls });
  const compilee = existsSync(path.join(API_DIR, 'dist/src/server.js'));
  if (CONTENEUR && !compilee) throw new Error('API non construite : npm run build');
  const programmes = [];
  const journal = (nom) => path.join(bruts, `${nom}.log`);
  // Variables système utiles à Node, sans rien de ce que le poste connaît d'autre
  const systeme = Object.fromEntries(['PATH', 'Path', 'HOME', 'USERPROFILE', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR'].filter((n) => process.env[n]).map((n) => [n, process.env[n]]));
  const script = (f, { args = [], input } = {}) => execFileSync(process.execPath, ['--import', 'tsx', f, ...args], { cwd: API_DIR, env: { ...systeme, ...env }, encoding: 'utf8', input });

  function lancer(nom, plus = {}) {
    const fichier = nom === 'api' ? 'server' : 'worker';
    const vars = { ...env, PGAPPNAME: `wisal-${nom}`, ...plus };
    writeFileSync(journal(nom), '');
    let p;
    if (CONTENEUR) {
      const liste = path.join(bruts, `${nom}.env`);
      writeFileSync(liste, Object.entries(vars).filter(([, v]) => v !== '').map(([k, v]) => `${k}=${v}`).join('\n'), { mode: 0o600 });
      p = spawn('docker', ['run', '--rm', '--name', `mesures-${nom}`, '--network', 'host', '--memory', `${LIMITES_MO[nom]}m`, '--user', `${process.getuid()}:${process.getgid()}`,
        '--env-file', liste, '-v', `${API_DIR}:/app:ro`, '-v', `${bruts}:${bruts}`, '-w', '/app', IMAGE, 'node', `dist/src/${fichier}.js`]);
    } else {
      p = spawn(process.execPath, compilee ? [`dist/src/${fichier}.js`] : ['--import', 'tsx', `src/${fichier}.ts`], { cwd: API_DIR, env: { ...systeme, ...vars }, windowsHide: true });
    }
    const flux = createWriteStream(journal(nom), { flags: 'a' });
    p.stdout.pipe(flux, { end: false });
    p.stderr.pipe(flux, { end: false });
    programmes.push({ nom, p });
    return p;
  }
  function verifier() {
    for (const { nom, p } of programmes) {
      if (p.exitCode === null && p.signalCode === null) continue;
      const fin = masquer(readFileSync(journal(nom), 'utf8')).trim().split('\n').slice(-12).join('\n');
      throw Object.assign(new Error(`${nom} s'est arrêté (code ${p.exitCode ?? p.signalCode})\n${fin}`), { fatal: true });
    }
  }

  return {
    script, verifier, env,
    journalWorker: journal('worker'),
    async demarrer() {
      await verifierPorts({ API: urls.api });
      const ids = script('scripts/authz-bootstrap.ts');
      for (const nom of ['OPENFGA_STORE_ID', 'OPENFGA_MODEL_ID']) env[nom] = new RegExp(`${nom}=(\\S+)`).exec(ids)[1];
      // Clé factice, exigée en production ; l'API ne fait que mettre les e-mails en file, et l'adresse de Resend est fermée
      lancer('api', { NODE_ENV: 'production', RESEND_API_KEY: 'cle-factice-des-mesures', RESEND_BASE_URL: 'http://127.0.0.1:9', CLAMAV_HOST: '127.0.0.1' });
      lancer('worker');
      const pret = (quoi, fait) => attendre(quoi, () => { verifier(); return fait(); }, { delai: 180_000 });
      await pret('API prête', () => fetch(`${urls.api}/health/live`, { redirect: 'error', signal: AbortSignal.timeout(20_000) }).then((r) => r.ok, () => false));
      await verifierIdentite(urls.api, env.API_INTERNAL_TOKEN);
      await pret('worker prêt', () => readFileSync(journal('worker'), 'utf8').includes('Worker Wisal démarré'));
    },
    /** Mémoire résidente (Mo) d'un programme et son maximum depuis le départ, lus dans /proc ; null hors Linux. */
    memoire(nom) {
      if (process.platform !== 'linux') return null;
      const pid = CONTENEUR ? spawnSync('docker', ['inspect', '-f', '{{.State.Pid}}', `mesures-${nom}`], { encoding: 'utf8' }).stdout.trim() : programmes.find((x) => x.nom === nom)?.p.pid;
      try {
        const etat = readFileSync(`/proc/${pid}/status`, 'utf8');
        const mo = (cle) => Number(new RegExp(`${cle}:\\s+(\\d+)`).exec(etat)?.[1]) / 1024;
        return { actuelle: mo('VmRSS'), maximum: mo('VmHWM') };
      } catch {
        return null;
      }
    },
    async arreter() {
      await Promise.all(programmes.map(({ p }) => new Promise((fini) => {
        if (p.exitCode !== null || p.signalCode !== null) return fini();
        const force = setTimeout(() => p.kill('SIGKILL'), 30_000);
        p.once('exit', () => { clearTimeout(force); fini(); });
        p.kill('SIGTERM');
      })));
      // Seuls les journaux masqués sont gardés
      mkdirSync(journaux, { recursive: true });
      for (const { nom } of programmes) writeFileSync(path.join(journaux, `${nom}.log`), masquer(readFileSync(journal(nom), 'utf8')).slice(-2_000_000));
    },
  };
}
