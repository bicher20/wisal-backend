// Générateur de charge : requêtes, relevés et résumé, communs à api.mjs et comparer.mjs.
import { execFile } from 'node:child_process';
import http from 'node:http';
import { centile, centileSur } from './commun.mjs';
import { hasard } from './routes.mjs';

export const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });
let envoyees = 0;
const passage = Date.now() % 1_000_000;
/**
 * Une requête, comme derrière le proxy de production : chaque visiteur a son adresse, les limites de tentatives comptent pour de vrai.
 * `sessions.equipe` : un compte, ou plusieurs qui se partagent le travail (la limite par compte vaut pour une personne, pas pour une équipe).
 */
export async function demander(api, route, r, sessions) {
  const n = (envoyees += 1);
  const comptes = [sessions.equipe].flat(), session = route.equipe ? comptes[n % comptes.length] : sessions.visiteur;
  const cookies = () => [...session.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const corps = route.corps ? JSON.stringify(route.corps(r, passage * 1000 + n)) : null;
  const headers = { Accept: 'application/json', 'X-Forwarded-For': `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n & 255}` };
  if (route.equipe || corps) headers.Cookie = cookies();
  if (corps) Object.assign(headers, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(corps), 'X-CSRF-Token': session.csrf });
  const url = route.url(r);
  const envoyer = () => new Promise((fini) => {
    const debut = performance.now();
    const rendre = (statut, octets, texte) => fini({ ms: performance.now() - debut, statut, octets, url, texte });
    const req = http.request(api + url, { method: route.methode ?? 'GET', headers, agent, timeout: 60_000 }, (res) => {
      let octets = 0;
      const morceaux = [];
      res.on('data', (d) => { octets += d.length; if (res.statusCode >= 400) morceaux.push(d); });
      res.on('end', () => rendre(res.statusCode, octets, Buffer.concat(morceaux).toString().slice(0, 200)));
      res.on('error', (e) => rendre(0, octets, e.message));
    });
    req.on('timeout', () => req.destroy(new Error('aucune réponse en 60 s')));
    req.on('error', (e) => rendre(0, 0, e.message));
    req.end(corps);
  });
  const premiere = await envoyer();
  // Session renouvelée pendant le trajet : le site et l'admin recommencent une fois avec les cookies du moment. Tout autre 401 est une erreur
  if (premiere.statut !== 401 || !route.equipe || headers.Cookie === cookies()) return premiere;
  headers.Cookie = cookies();
  return { ...(await envoyer()), reprise: true };
}

/** Mémoire et connexions, relevées pendant une phase. */
export function surveiller(base, pile) {
  const releves = { connexions: {}, memoire: {}, conteneurs: {} };
  const maximum = (o, k, v) => (o[k] = Math.max(o[k] ?? 0, v));
  let occupe = false;
  const minuterie = setInterval(async () => {
    if (occupe) return;
    occupe = true;
    try {
      const { rows } = await base.query("select application_name as nom, count(*)::int as n, count(*) filter (where state <> 'idle')::int as actives from pg_stat_activity where datname = current_database() and backend_type = 'client backend' and pid <> pg_backend_pid() group by 1");
      for (const x of rows) { maximum(releves.connexions, `${x.nom} (ouvertes)`, x.n); maximum(releves.connexions, `${x.nom} (en cours)`, x.actives); }
      for (const nom of ['api', 'worker']) { const m = pile.memoire(nom); if (m) maximum(releves.memoire, nom, m.actuelle); }
      if (process.env.MESURES_CONTENEUR === '1')
        await new Promise((ok) => execFile('docker', ['stats', '--no-stream', '--format', '{{.Name}} {{.MemUsage}} {{.CPUPerc}}'], (_e, sortie) => {
          for (const l of String(sortie ?? '').trim().split('\n')) {
            const m = /^mesures-(\S+) ([\d.]+)(\w+) .* ([\d.]+)%$/.exec(l);
            if (m) { maximum(releves.conteneurs, `${m[1]} : mémoire (Mo)`, Number(m[2]) * ({ KiB: 1 / 1024, MiB: 1, GiB: 1024 }[m[3]] ?? 0)); maximum(releves.conteneurs, `${m[1]} : processeur (%)`, Number(m[4])); }
          }
          ok();
        }));
    } catch (e) {
      releves.erreur = e.message;
    } finally {
      occupe = false;
    }
  }, 500);
  return () => { clearInterval(minuterie); return releves; };
}

/** Centiles par route. */
export const resumer = (liste, mesures) => liste.map((route) => {
  const m = mesures.filter((x) => x.nom === route.nom), bonnes = m.filter((x) => x.statut === (route.statut ?? 200)), t = bonnes.map((x) => x.ms);
  return { nom: route.nom, groupe: route.groupe, n: t.length, erreurs: m.length - bonnes.length, p50: centileSur(t, 50), p95: centileSur(t, 95), p99: centileSur(t, 99), max: t.length ? Math.max(...t) : null, ko: bonnes.length ? centile(bonnes.map((x) => x.octets), 50) / 1024 : null };
});

export const UTILISATEURS = 20;
/** `n` utilisateurs (vingt par défaut) pendant `duree` ms, chacun avec sa graine ; `pause` : 0,2 à 0,8 s entre deux requêtes. */
export const vingt = (liste, duree, pause, graine = 100, n = UTILISATEURS) => async (tirer, debut) => {
  const total = liste.reduce((s, x) => s + x.poids, 0);
  const auHasard = (r) => { let t = r() * total; return liste.find((x) => (t -= x.poids) < 0) ?? liste[0]; };
  await Promise.all(Array.from({ length: n }, async (_, u) => {
    const r = hasard(graine + u);
    while (performance.now() - debut < duree) {
      await tirer(auHasard(r), r);
      if (pause) await new Promise((ok) => setTimeout(ok, 200 + r() * 600));
    }
  }));
};
