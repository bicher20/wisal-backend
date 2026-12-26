// Pannes jouées pour de vrai (e2e/README.md) : node e2e/pannes/pannes.mjs [scénario…]. Après chacune : les écritures confirmées sont en base
// une seule fois, les droits d'OpenFGA sont ceux que la base demande, aucun e-mail double, et tout répond de nouveau sans intervention.
import { execFileSync } from 'node:child_process';
import { chmodSync, chownSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import * as b from './banc.mjs';
import { exiger, jusqua, messagerie, navigateur, noter, pause, sql, verifier } from './banc.mjs';

const UID = 1000;
const PDF = (n = '') => `%PDF-1.4\n%${n}\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF`;
let client, staff, annonce;
const clients = [];

const demande = (email) => ({ rubric: 'transfer', type: 'cession_cabinet', name: 'Yasmine Exemple', email, phone: '0661223344', city: 'Rabat', message: 'Je souhaite céder mon cabinet.', data: {}, partnerConsent: false, source: {} });
let n = 0;
const marque = (nom) => `${nom}${++n}-${Date.now().toString(36)}`;

// ------------------------------------------------------------ Sondes et écritures
const LECTURES = [
  ['page publique', () => navigateur()('/api/immo/listings')],
  ['client : profil', () => client.nav('/api/auth/me')],
  ['client : messages', () => client.nav('/api/chat')],
  ['équipe : demandes', () => staff.nav('/api/admin/crm/leads')],
  ['client chez l’équipe', () => client.nav('/api/admin/crm/leads')],
  ['connexion', () => navigateur()('/api/auth/login', { body: { email: client.email, password: client.password } })],
  ['santé', () => navigateur()('/health')],
];
const tout = [];
const ecritures = {
  async demande() {
    const e = { sorte: 'demande', marque: `${marque('visiteur')}@parcours.test`, reponses: [] };
    tout.push(e);
    e.reponses.push(await navigateur()('/api/leads', { body: demande(e.marque) }));
    return e;
  },
  /** Écriture à clé d'envoi : refaite avec la même clé jusqu'à la réussite, comme l'écran. */
  async message(essais = 200) {
    const e = { sorte: 'message', marque: marque('Message '), cle: b.secret(), reponses: [] };
    tout.push(e);
    const c = clients[n % clients.length];
    for (let i = 0; i < essais; i++) {
      const r = await c.nav(`/api/chat/${c.discussion}/messages`, { cle: e.cle, body: { body: e.marque } });
      e.reponses.push(r);
      if (r.status === 201) break;
      await pause(300);
    }
    return e;
  },
  async document() {
    const e = { sorte: 'document', marque: `${marque('piece-')}.pdf`, reponses: [] };
    tout.push(e);
    e.reponses.push(await client.nav(`/api/transfer/my-listings/${annonce}/documents`, { form: b.formulaire('file', PDF(e.marque), e.marque, 'application/pdf') }));
    return e;
  },
};
const court = (r) => `${r.status || r.texte}${r.body?.code ? ` ${r.body.code}` : ''} ${r.ms} ms`;
/** Tout est demandé ensemble ; rend les réponses par nom et vérifie qu'aucune n'est anormale. */
async function sonder(titre, attendus = {}, delaiMax = 13_000) {
  const noms = [...LECTURES.map(([k]) => k), 'écriture : demande', 'écriture : message'];
  const rs = await Promise.all([...LECTURES.map(([, f]) => f()), ecritures.demande().then((e) => e.reponses.at(-1)), ecritures.message(1).then((e) => e.reponses.at(-1))]);
  const vus = Object.fromEntries(noms.map((k, i) => [k, rs[i]]));
  noter(titre, Object.fromEntries(noms.map((k, i) => [k, court(rs[i])])));
  const messages = [...new Set(rs.filter((r) => r.status >= 400).map((r) => `${r.status} ${r.body?.code ?? ''} : ${r.body?.message ?? r.texte.slice(0, 80)}`))];
  if (messages.length) noter('messages reçus', messages);
  verifier('aucun 500 ni réponse illisible', rs.every((r) => r.status === 0 || (r.status !== 500 && typeof r.body === 'object')), rs.filter((r) => r.status === 500).map((r) => r.texte.slice(0, 200)));
  verifier('aucun détail technique', !/econn|postgres|redis|openfga|select |127\.0\.0\.1|stack/i.test(rs.filter((r) => r.status >= 400 && r !== vus['santé']).map((r) => r.texte).join(' ')));
  verifier('jamais un droit accordé à tort', vus['client chez l’équipe'].status !== 200, vus['client chez l’équipe'].status);
  verifier('jamais un droit refusé à tort', ![401, 403].includes(vus['équipe : demandes'].status) && vus['client : profil'].status !== 401, [vus['équipe : demandes'].status, vus['client : profil'].status]);
  const max = Math.max(...rs.map((r) => r.ms));
  verifier(`réponse en ${delaiMax / 1000} s au plus`, max <= delaiMax, `${max} ms`);
  for (const [k, s] of Object.entries(attendus)) verifier(`${k} : ${[].concat(s).join(' ou ')}`, [].concat(s).includes(vus[k].status), court(vus[k]));
  return vus;
}
const NORMAL = { 'page publique': 200, 'client : profil': 200, 'client : messages': 200, 'équipe : demandes': 200, 'client chez l’équipe': 403, connexion: [200, 202], santé: 200, 'écriture : demande': 201, 'écriture : message': 201 };
const PANNE_BASE = { 'page publique': 503, 'client : profil': 503, 'équipe : demandes': 503, 'client chez l’équipe': 503, connexion: 503, santé: 503, 'écriture : demande': 503, 'écriture : message': 503 };

/** Écrit en continu avec `fils` clients jusqu'à `arreter()`. */
function charge(fils = 8) {
  let stop = false;
  const debut = tout.length;
  const boucles = Array.from({ length: fils }, async (_x, i) => {
    while (!stop) {
      await (i % 2 ? ecritures.demande() : ecritures.message(400));
      await pause(40);
    }
  });
  return async () => {
    stop = true;
    await Promise.all(boucles);
    return tout.slice(debut);
  };
}

/** Attend le retour à la normale, sans rien faire d'autre que demander. */
async function retour(quoi, delai = 60_000) {
  const ms = await jusqua(`retour après ${quoi}`, async () => {
    const [p, s, h, c] = await Promise.all([navigateur()('/api/immo/listings', { delai: 15_000 }), staff.nav('/api/admin/crm/leads', { delai: 15_000 }), navigateur()('/health/ready', { delai: 15_000 }), LECTURES.find(([k]) => k === 'connexion')[1]()]);
    // Connexion : après un Redis figé, les mises en file restent coupées cinq secondes au plus
    return p.status === 200 && s.status === 200 && h.status === 200 && c.status === 202;
  }, delai).catch((e) => e);
  verifier('retour à la normale sans intervention', typeof ms === 'number', typeof ms === 'number' ? `${ms} ms` : ms.message);
  await sonder('après', NORMAL);
}

/** Vieillit les e-mails en attente de seize minutes et lance le rapprochement que le worker fait de lui-même toutes les quinze minutes. */
async function rapprocher() {
  await sql("update email_deliveries set created_at = created_at - interval '16 minutes', last_attempt_at = last_attempt_at - interval '16 minutes', deferred_until = deferred_until - interval '16 minutes' where status in ('queued', 'deferred')");
  const file = new b.bullmq.Queue('leads', { connection: { url: b.env.REDIS_URL } });
  await file.add('emails-reconcile', {}, { attempts: 1 });
  await file.close();
}

/** Droits que la base demande (dernier changement de chaque droit) comparés à ceux d'OpenFGA. */
async function comparerDroits() {
  const voulu = new Map();
  const cle = (t) => `${t.user}|${t.relation}|${t.object}`;
  for (const { payload: p } of await sql("select payload from outbox where topic = 'authz.tuples' order by id")) {
    for (const t of p.deletes) voulu.delete(cle(t));
    for (const t of p.writes) voulu.set(cle(t), true);
  }
  const reels = new Set();
  let suite = '';
  do {
    const r = await b.fga('/read', { page_size: 100, ...(suite ? { continuation_token: suite } : {}) });
    r.tuples.forEach((t) => reels.add(cle(t.key)));
    suite = r.continuation_token;
  } while (suite);
  return { manquants: [...voulu.keys()].filter((k) => !reels.has(k)), enTrop: [...reels].filter((k) => !voulu.has(k)), total: reels.size };
}

/** Attend la fin des envois tant qu'ils avancent (dix par seconde) ; une minute sans aucun envoi : arrêté. */
async function attendreEnvois(partis) {
  let [vus, depuis] = [-1, Date.now()];
  while (!(await partis())) {
    if (messagerie.recus.length !== vus) [vus, depuis] = [messagerie.recus.length, Date.now()];
    if (Date.now() - depuis > 60_000) throw new Error('aucun envoi depuis une minute');
    await pause(500);
  }
}

/** Le fond : ce qui a été confirmé est en base, une fois ; e-mails et droits aussi. */
let verifies = 0;
async function coherence() {
  await jusqua('droits appliqués', async () => (await sql("select count(*)::int n from outbox where status <> 'done'"))[0].n === 0, 420_000, 500).then((ms) => noter('outbox vidée en', `${ms} ms`), (e) => verifier('outbox vidée', false, e.message));
  const lot = tout.slice(verifies);
  verifies = tout.length;
  const compter = async (texte, cles) => new Map((await sql(texte, [cles])).map((r) => [r.k, r.n]));
  const de = (s) => lot.filter((e) => e.sorte === s);
  const bases = {
    demande: await compter('select guest_email k, count(*)::int n from leads where guest_email = any($1) group by 1', de('demande').map((e) => e.marque)),
    message: await compter('select body k, count(*)::int n from messages where body = any($1) group by 1', de('message').map((e) => e.marque)),
    document: await compter('select filename k, count(*)::int n from documents where filename = any($1) group by 1', de('document').map((e) => e.marque)),
  };
  for (const [sorte, base] of Object.entries(bases)) {
    const liste = de(sorte);
    if (!liste.length) continue;
    const confirmees = liste.filter((e) => e.reponses.at(-1).status === 201);
    verifier(`${sorte} : chaque écriture confirmée est en base`, confirmees.every((e) => base.has(e.marque)), `${confirmees.length} confirmées sur ${liste.length}, ${confirmees.filter((e) => !base.has(e.marque)).length} perdue(s)`);
    verifier(`${sorte} : aucun doublon`, [...base.values()].every((x) => x === 1), [...base].filter(([, x]) => x > 1).length);
    const muettes = liste.filter((e) => e.reponses.at(-1).status !== 201 && base.has(e.marque));
    noter(`${sorte} : en base mais non confirmées`, `${muettes.length} (${[...new Set(muettes.map((e) => e.reponses.at(-1).status || e.reponses.at(-1).texte))].join(', ')})`);
  }
  // E-mails : un accusé par demande enregistrée, ni zéro ni deux
  const enBase = [...bases.demande.keys()];
  const partis = () => sql("select count(*)::int n from email_deliveries where status in ('queued', 'deferred')").then((r) => r[0].n === 0);
  await attendreEnvois(partis).catch(async () => {
    noter('e-mails encore en attente : rapprochement', (await sql("select status, count(*)::int n from email_deliveries where status in ('queued', 'deferred') group by 1")));
    await rapprocher();
    await attendreEnvois(partis).catch((e) => verifier('e-mails partis', false, e.message));
  });
  const accuses = new Map();
  for (const m of messagerie.recus) if (m.type === 'guest_lead_ack') accuses.set(m.to, (accuses.get(m.to) ?? 0) + 1);
  verifier('un accusé par demande', enBase.every((e) => accuses.get(e) === 1), { demandes: enBase.length, sans: enBase.filter((e) => !accuses.has(e)).length, doubles: enBase.filter((e) => accuses.get(e) > 1).length });
  const d = await comparerDroits();
  verifier('droits d’OpenFGA = droits de la base', !d.manquants.length && !d.enTrop.length, { total: d.total, manquants: d.manquants.length, enTrop: d.enTrop.length });
  const [o] = await sql("select (select count(*)::int from outbox where status = 'failed') outbox, (select count(*)::int from email_deliveries where status = 'failed') emails, (select count(*)::int from pg_stat_activity where datname = 'wisal_pannes' and state like 'idle in transaction%' and now() - state_change > interval '5 seconds') transactions");
  verifier('rien d’abandonné', !o.outbox && !o.transactions, o);
  const { reste, absents } = await comparerFichiers();
  verifier('chaque document en base a son fichier', absents === 0, absents);
  if (reste) noter('fichiers sans ligne (repris par le ménage)', reste);
  // Ligne retirée à la main (30 pièces au plus par annonce) : son fichier aussi
  for (const { k } of await sql("delete from documents where filename like 'piece-%' returning storage_key k")) rmSync(path.join(b.STOCKAGE, 'private', k), { force: true });
}
async function comparerFichiers() {
  const cles = (await sql('select storage_key k from documents')).map((r) => r.k);
  const disque = readdirSync(path.join(b.STOCKAGE, 'private'), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.relative(path.join(b.STOCKAGE, 'private'), path.join(f.parentPath, f.name)));
  return { absents: cles.filter((k) => !disque.includes(k)).length, reste: disque.filter((k) => !cles.includes(k)).length };
}
/** Journal d'un programme depuis un repère : nombre de lignes, niveaux, messages les plus fréquents. */
function journalDepuis(c) {
  const debut = c.journal().length;
  return () => {
    const lignes = c.journal().slice(debut).split('\n').filter(Boolean);
    const msgs = new Map();
    let muettes = 0;
    for (const l of lignes) {
      try {
        const j = JSON.parse(l);
        if (j.level >= 40) msgs.set(j.msg, (msgs.get(j.msg) ?? 0) + 1);
      } catch { if (!l.startsWith('authz-sync')) muettes++; }
    }
    noter(`journal ${c.nom}`, { lignes: lignes.length, horsJson: muettes, avertissements: Object.fromEntries([...msgs].sort((x, y) => y[1] - x[1]).slice(0, 8)) });
    verifier(`journal ${c.nom} : structuré, sans déluge`, muettes === 0 && [...msgs.keys()].every((m) => m), muettes);
  };
}
const sansArret = (...cs) => {
  const avant = cs.map((c) => c.arrets.length);
  return () => cs.forEach((c, i) => verifier(`${c.nom} : jamais arrêté`, c.arrets.length === avant[i], c.arrets.slice(avant[i])));
};
/** Panne d'un service : charge avant, pendant et après ; sondes pendant ; reprise et cohérence ensuite. */
async function panne(casser, reparer, attendus, { duree = 4_000, delaiMax, avant = 1500 } = {}) {
  const [ja, jw, vivants] = [journalDepuis(b.api), journalDepuis(b.worker), sansArret(b.api, b.worker)];
  const arreter = charge();
  await pause(avant);
  await casser();
  await pause(300);
  await sonder('pendant', attendus, delaiMax);
  await pause(duree);
  await sonder('pendant, plus tard', attendus, delaiMax);
  const debut = Date.now();
  await reparer();
  await jusqua('première page servie', async () => (await navigateur()('/api/immo/listings', { delai: 3000 })).status === 200, 60_000, 50).then(() => noter('page publique servie après réparation', `${Date.now() - debut} ms`), (e) => verifier('page publique de nouveau servie', false, e.message));
  await pause(2000);
  await arreter();
  await retour('la panne');
  vivants();
  ja();
  jw();
  await coherence();
}

// ------------------------------------------------------------ Scénarios
const SCENARIOS = {
  'reference': async () => {
    await sonder('tout va bien', NORMAL);
    // Réponse perdue puis nouvel appui : une demande sans compte n'a pas de clé d'envoi
    const e = await ecritures.demande();
    await navigateur()('/api/leads', { body: demande(e.marque) });
    noter('même demande de visiteur envoyée deux fois : lignes', (await sql('select count(*)::int n from leads where guest_email = $1', [e.marque]))[0].n);
    tout.splice(tout.indexOf(e), 1);
    await coherence();
  },
  'postgres-arrete': () => panne(() => Promise.all([b.postgres.arreter('SIGINT')]), async () => (await b.postgres.demarrer(), b.openfga.demarrer()), PANNE_BASE),
  'postgres-tue': () => panne(() => b.postgres.arreter('SIGQUIT'), async () => (await b.postgres.demarrer(), b.openfga.demarrer()), PANNE_BASE),
  'postgres-fige': () => panne(() => b.postgres.figer(), () => b.postgres.reprendre(), PANNE_BASE, { delaiMax: 21_000 }),
  'redis-arrete': () => panne(() => b.redis.arreter(), () => b.redis.demarrer(), { ...NORMAL, connexion: 503, santé: 503 }),
  'redis-fige': () => panne(() => b.redis.figer(), () => b.redis.reprendre(), { ...NORMAL, connexion: 503, santé: 503 }),
  'redis-vide': async () => {
    messagerie.mode = 'erreur';
    for (let i = 0; i < 10; i++) await ecritures.demande();
    await pause(1500);
    await b.redis.arreter();
    rmSync(path.join(b.TRAVAIL, 'redis'), { recursive: true });
    mkdirSync(path.join(b.TRAVAIL, 'redis'));
    await b.redis.demarrer();
    messagerie.mode = 'ok';
    await retour('un Redis vide');
    const file = new b.bullmq.Queue('leads', { connection: { url: b.env.REDIS_URL } });
    const ms = await jusqua('planifications revenues', async () => (await file.getJobSchedulers(0, -1)).length >= 20, 420_000, 1000).catch((e) => e.message);
    await file.close();
    verifier('planifications revenues seules', typeof ms === 'number', ms);
    await coherence();
  },
  'openfga-arrete': () => panne(() => b.openfga.arreter(), () => b.openfga.demarrer(), { ...NORMAL, 'équipe : demandes': 503, 'client chez l’équipe': 503 }),
  'openfga-fige': () => panne(() => b.openfga.figer(), () => b.openfga.reprendre(), { ...NORMAL, 'équipe : demandes': 503, 'client chez l’équipe': 503 }),
  /** Plus longue que les cinq essais d'un e-mail (deux minutes et demie) : ce qui attendait doit quand même partir. */
  'postgres-long': async () => {
    await Promise.all(Array.from({ length: 60 }, () => ecritures.demande()));
    await b.postgres.arreter('SIGINT');
    await pause(210_000);
    await b.postgres.demarrer();
    await b.openfga.demarrer();
    await retour('une longue panne');
    await coherence();
  },
  'messagerie-longue': async () => {
    messagerie.mode = 'erreur';
    for (let i = 0; i < 20; i++) await ecritures.demande();
    await pause(210_000);
    noter('e-mails pendant la panne', await sql('select status, max(attempts) essais, count(*)::int n from email_deliveries group by 1'));
    messagerie.mode = 'ok';
    await retour('une longue panne de la messagerie');
    await coherence();
  },
  'worker-tue': async () => {
    const arreter = charge(12);
    for (let i = 0; i < 5; i++) {
      await pause(1500 + i * 400);
      await b.worker.tuer('SIGKILL');
    }
    await arreter();
    await jusqua('worker sain', b.workerSain, 120_000);
    await coherence();
  },
  'api-tuee': async () => {
    for (const signal of ['SIGKILL', 'SIGTERM']) {
      const arreter = charge(12);
      const docs = [];
      for (let i = 0; i < 3; i++) {
        await pause(1500);
        docs.push(...Array.from({ length: 4 }, () => ecritures.document()));
        await pause(60 + 70 * i);
        const debut = Date.now();
        const fin = await b.api.tuer(signal);
        noter(`${signal}`, { ...fin, ms: Date.now() - debut });
        if (signal === 'SIGTERM') verifier('SIGTERM : sortie propre', fin.code === 0, fin);
        await jusqua('API relancée', b.apiRepond, 60_000, 100).then((ms) => noter('API relancée en', `${ms} ms`));
      }
      await Promise.all(docs);
      const lot = await arreter();
      noter('réponses', compterStatuts(lot));
      if (signal === 'SIGTERM') {
        // Une connexion libre se ferme parfois à l'instant où une requête y part (HTTP/1.1) : elle n'est alors pas exécutée. Ce qui serait grave :
        // une écriture faite dont la réponse est coupée, que la personne refait
        const coupees = lot.filter((e) => e.reponses.at(-1).status === 0 && !/ECONNREFUSED/.test(e.reponses.at(-1).texte) && e.sorte === 'demande').map((e) => e.marque);
        noter('SIGTERM : connexions fermées sous une requête', lot.flatMap((e) => e.reponses).filter((r) => r.status === 0 && !/ECONNREFUSED/.test(r.texte)).length);
        const [{ n: faites }] = await sql('select count(*)::int n from leads where guest_email = any($1)', [coupees]);
        verifier('SIGTERM : aucune écriture faite puis coupée', faites === 0, { coupees: coupees.length, faites });
      }
      await retour(signal);
      await coherence();
    }
  },
  'reseau-lent': async () => {
    const r = [b.relais(b.PORTS.pg, b.PORTS.relais), b.relais(b.PORTS.redis, b.PORTS.relais + 1), b.relais(b.PORTS.fga, b.PORTS.relais + 2)];
    b.api.plus = { DATABASE_URL: b.urlBase('wisal_pannes', b.PORTS.relais), REDIS_URL: `redis://127.0.0.1:${b.PORTS.relais + 1}`, OPENFGA_API_URL: `http://127.0.0.1:${b.PORTS.relais + 2}` };
    b.worker.plus = b.api.plus;
    await Promise.all([b.api.tuer('SIGTERM'), b.worker.tuer('SIGTERM')]);
    await jusqua('API derrière les relais', b.apiRepond, 60_000);
    for (const retard of [50, 200]) {
      r.forEach((x) => (x.etat.retard = retard));
      await sonder(`${retard} ms de retard à chaque échange`, {}, 25_000);
    }
    r.forEach((x) => (x.etat.retard = 5));
    const [vivants, arreter] = [sansArret(b.api, b.worker), charge()];
    for (let i = 0; i < 30; i++) {
      await pause(300);
      r[i % 3].couper();
    }
    noter('réponses pendant trente coupures', compterStatuts(await arreter()));
    r.forEach((x) => (x.etat.retard = 0));
    await retour('les coupures');
    vivants();
    await coherence();
    b.api.plus = b.worker.plus = {};
    await Promise.all([b.api.tuer('SIGTERM'), b.worker.tuer('SIGTERM')]);
    await jusqua('API revenue', b.apiRepond, 60_000);
    r.forEach((x) => x.fermer());
  },
  'messagerie': async () => {
    // Un compte par essai : une minute au moins entre deux codes d'une même personne
    const modes = [];
    for (const mode of ['erreur', 'limite', 'perdu', 'fige']) modes.push([mode, (await b.compte()).email]);
    for (const [mode, email] of modes) {
      messagerie.mode = mode;
      const [avant, vivants, jw] = [messagerie.appels, sansArret(b.api, b.worker), journalDepuis(b.worker)];
      noter('mode', mode);
      for (let i = 0; i < 12; i++) await ecritures.demande();
      await sonder(`messagerie : ${mode}`, NORMAL);
      await pause(8000);
      noter('appels pendant la panne', messagerie.appels - avant);
      messagerie.mode = 'ok';
      // Un code de connexion demandé juste après doit arriver vite
      const nav = navigateur(), repere = messagerie.recus.length, debut = Date.now();
      await nav('/api/auth/login/code', { body: { email } });
      const recu = await jusqua('code reçu', () => messagerie.recus.slice(repere).some((m) => m.to === email), 90_000).catch((e) => e.message);
      verifier(`${mode} : un code demandé au retour arrive en moins de 30 s`, typeof recu === 'number' && recu < 30_000, typeof recu === 'number' ? `${Date.now() - debut} ms` : recu);
      vivants();
      jw();
      await jusqua('e-mails partis', async () => (await sql("select count(*)::int n from email_deliveries where status in ('queued', 'deferred')"))[0].n === 0, 330_000, 1000).then((ms) => noter('e-mails en attente partis en', `${ms} ms`), (e) => verifier('e-mails en attente partis seuls', false, e.message));
      await coherence();
    }
  },
  'antivirus': async () => {
    for (const mode of ['refus', 'fige']) {
      b.antivirus.mode = mode;
      const r = (await ecritures.document()).reponses[0];
      verifier(`antivirus ${mode} : document refusé, 503 clair`, r.status === 503 && r.body.code === 'SCAN_UNAVAILABLE', `${court(r)} ${r.body?.message}`);
      b.antivirus.mode = 'ok';
      verifier('ensuite accepté', (await ecritures.document()).reponses[0].status === 201);
    }
    await coherence();
  },
  'stockage': async () => {
    const photo = await b.bibliotheque('sharp')({ create: { width: 1600, height: 1200, channels: 3, background: '#E6EAEE', noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).jpeg({ quality: 95 }).toBuffer();
    const envoyer = async (quoi, attendu) => {
      const photos = await client.nav(`/api/transfer/my-listings/${annonce}/photos`, { form: b.formulaire('photos', photo, 'photo.jpg', 'image/jpeg') });
      const doc = (await ecritures.document()).reponses[0];
      noter(quoi, { photo: `${court(photos)} ${photos.body?.message ?? ''}`, document: `${court(doc)} ${doc.body?.message ?? ''}` });
      verifier(`${quoi} : photo ${attendu}, message clair`, photos.status === attendu, court(photos));
      verifier(`${quoi} : document ${attendu}, message clair`, doc.status === attendu, court(doc));
      const [{ n: lignes }] = await sql('select count(*)::int n from listing_photos where listing_id = $1', [annonce]);
      return lignes;
    };
    const depart = await envoyer('normal', 201);
    // Lecture seule : tous les dossiers, l'API n'étant pas root
    const dossiers = [b.STOCKAGE, ...readdirSync(b.STOCKAGE, { recursive: true, withFileTypes: true }).filter((f) => f.isDirectory()).map((f) => path.join(f.parentPath, f.name))];
    dossiers.forEach((d) => chmodSync(d, 0o555));
    const seule = await envoyer('lecture seule', 503);
    dossiers.forEach((d) => chmodSync(d, 0o755));
    verifier('lecture seule : aucune photo en base sans fichier', seule === depart, { avant: depart, apres: seule });
    renameSync(b.STOCKAGE, `${b.STOCKAGE}-parti`);
    const absent = await envoyer('absent', 503);
    renameSync(`${b.STOCKAGE}-parti`, b.STOCKAGE);
    verifier('absent : aucune photo en base sans fichier', absent === depart, { avant: depart, apres: absent });
    await envoyer('revenu', 201);
    // Plein : /dev/shm du conteneur (64 Mo), rempli
    const plein = '/dev/shm/pannes';
    mkdirSync(plein, { recursive: true });
    chownSync(plein, UID, UID);
    b.api.plus = { STORAGE_LOCAL_ROOT: plein };
    try { execFileSync('dd', ['if=/dev/zero', 'of=/dev/shm/bourrage', 'bs=64k'], { stdio: 'ignore' }); } catch { /* plein : voulu */ }
    await b.api.tuer('SIGTERM');
    await jusqua('API sur disque plein', b.apiRepond, 60_000);
    const [{ n: avantPlein }] = await sql('select count(*)::int n from listing_photos where listing_id = $1', [annonce]);
    const surPlein = await envoyer('disque plein', 503);
    verifier('disque plein : aucune photo en base sans fichier', surPlein === avantPlein, { avant: avantPlein, apres: surPlein });
    const restes = readdirSync(plein, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => f.name);
    verifier('disque plein : aucun morceau laissé', restes.length === 0, restes);
    await sonder('disque plein : le reste de l’API', NORMAL);
    b.api.plus = {};
    await b.api.tuer('SIGTERM');
    rmSync('/dev/shm/bourrage', { force: true });
    rmSync(plein, { recursive: true });
    await jusqua('API revenue', b.apiRepond, 60_000);
    await envoyer('place revenue', 201);
    await coherence();
  },
  'requete-lente': async () => {
    // Une transaction oubliée (export, console SQL) verrouille la table des demandes : ce qui en dépend attend, le reste doit répondre
    const pg = b.bibliotheque('pg');
    for (const nb of [1, 30]) {
      const c = new pg.Client({ connectionString: b.urlBase('wisal_pannes') });
      await c.connect();
      await c.query('begin; lock table leads in access exclusive mode');
      const ecrits = Promise.all(Array.from({ length: nb }, () => ecritures.demande()));
      await pause(1000);
      const [page, profil, autre] = await Promise.all([navigateur()('/api/immo/listings'), client.nav('/api/auth/me'), client.nav('/api/chat')]);
      noter(`${nb} demande(s) bloquée(s) : le reste`, { page: court(page), profil: court(profil), messages: court(autre) });
      const rs = (await ecrits).map((e) => e.reponses[0]);
      noter('les demandes', { statuts: compterStatuts(await ecrits), message: rs[0].body?.message, max: `${Math.max(...rs.map((r) => r.ms))} ms` });
      verifier(`${nb} : demandes rendues en 503, jamais 500`, rs.every((r) => r.status === 503), [...new Set(rs.map((r) => r.status))]);
      // Dix connexions pour toute l'API : trente demandes bloquées passent par trois vagues d'un délai chacune
      verifier(`${nb} : réponse bornée`, Math.max(...rs.map((r) => r.ms)) < (nb > 10 ? 31_000 : 11_000));
      verifier(`${nb} : une page sans rapport répond`, page.status === 200, court(page));
      await c.query('rollback');
      await c.end();
      await retour('une table verrouillée');
    }
    await coherence();
  },
  'charge': async () => {
    const vivants = sansArret(b.api, b.worker);
    for (const fils of [20, 100, 300]) {
      const rs = [];
      const fin = Date.now() + 12_000;
      let pic = 0;
      const mesure = setInterval(() => (pic = Math.max(pic, b.memoire(b.famille(b.api.pid())))), 200);
      await Promise.all(Array.from({ length: fils }, async (_x, i) => {
        while (Date.now() < fin) {
          const k = i % 10;
          if (k === 0) rs.push((await ecritures.demande()).reponses[0]);
          else if (k === 1) rs.push(...(await ecritures.message(50)).reponses);
          else if (k === 2) rs.push(await staff.nav('/api/admin/crm/leads'));
          else if (k === 3) rs.push(await client.nav('/api/admin/crm/leads').then((r) => ({ ...r, interdit: true })));
          else if (k === 4) rs.push(await navigateur()('/api/search/suggest?q=cabinet'));
          else rs.push(await navigateur()('/api/immo/listings'));
        }
      }));
      clearInterval(mesure);
      const ms = rs.map((r) => r.ms).sort((x, y) => x - y);
      const statuts = {};
      for (const r of rs) statuts[r.status || r.texte] = (statuts[r.status || r.texte] ?? 0) + 1;
      noter(`${fils} clients ensemble, 12 s`, { requetes: rs.length, statuts, p50: ms[ms.length >> 1], p95: ms[Math.floor(ms.length * 0.95)], max: ms.at(-1), memoireApiMo: Math.round(pic) });
      verifier(`${fils} : aucun 500 ni coupure`, !rs.some((r) => r.status === 500 || r.status === 0), statuts);
      verifier(`${fils} : aucun droit accordé à tort`, rs.filter((r) => r.interdit).every((r) => [403, 503].includes(r.status)));
    }
    await retour('la charge', 30_000);
    vivants();
    await coherence();
  },
};
function compterStatuts(lot) {
  const o = {};
  for (const r of lot.flatMap((e) => e.reponses)) {
    const k = r.status ? `${r.status}${r.body?.code ? ` ${r.body.code}` : ''}` : r.texte;
    o[k] = (o[k] ?? 0) + 1;
  }
  return o;
}

const choix = process.argv.slice(2);
const inconnus = choix.filter((x) => !SCENARIOS[x]);
if (inconnus.length) throw new Error(`Scénario inconnu : ${inconnus.join(', ')}. Connus : ${Object.keys(SCENARIOS).join(', ')}`);
try {
  await b.installer();
  for (let i = 0; i < 4; i++) {
    const c = await b.compte();
    c.discussion = exiger(await c.nav('/api/chat', { body: { subject: 'Essai des pannes', body: 'Bonjour.' } }), 201).id;
    clients.push(c);
  }
  client = clients[0];
  staff = await b.equipe();
  await b.sansPlafond(staff.nav);
  annonce = exiger(await client.nav('/api/transfer/my-listings', { body: { transaction: 'full_sale', category: 'general', title: 'Cabinet de deux fauteuils à céder', description: 'Cabinet installé depuis quinze ans, deux fauteuils, bail récent. Annonce fictive.', city: 'Rabat', price: 900000 } }), 201).id;
  for (const nom of choix.length ? choix : Object.keys(SCENARIOS)) {
    b.debutScenario(nom);
    const debut = Date.now();
    // Jeton d'accès de quinze minutes : renouvelé comme le fait le site
    for (const c of [...clients, staff]) exiger(await c.nav('/api/auth/refresh', { method: 'POST' }), 200, 204);
    try {
      await SCENARIOS[nom]();
    } catch (e) {
      verifier('scénario joué jusqu’au bout', false, e.stack);
      for (const s of [b.postgres, b.redis, b.openfga]) if (s.vivant()) s.reprendre();
      for (const s of [b.postgres, b.redis, b.openfga]) await s.demarrer().catch((x) => console.log(x.message));
      messagerie.mode = 'ok';
      b.antivirus.mode = 'ok';
    }
    noter('durée du scénario', `${Math.round((Date.now() - debut) / 1000)} s`);
  }
} catch (e) {
  verifier('banc installé', false, e.stack);
  console.log(b.api.journal().slice(-3000));
}
await b.terminer('pannes.json');
