// Worker : débit de la file d'e-mails (faux envoi), reprise de 5 000 tâches après un arrêt brutal, priorité d'un code, outbox.
//   node mesures/worker.mjs            sur une base remplie par remplir.mjs ; voir README.md
// MESURES_TACHES : e-mails et messages d'outbox mis en attente (5 000). MESURES_DUREE_S : durée observée avant et après l'arrêt (60 au plus).
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { arrondi, depuisApi, ouvrirBase, publier, SORTIE, tableau, verifierBaseMesures } from './commun.mjs';
import { OBJECTIFS_WORKER, verdict } from './objectifs.mjs';

const TACHES = Number(process.env.MESURES_TACHES ?? 5000), DUREE = Math.min(60, Number(process.env.MESURES_DUREE_S ?? 60)) * 1000;
verifierBaseMesures(process.env.DATABASE_URL);
const { creerPile, LIMITES_MO } = await import('./pile.mjs');
const { attendre, masquer } = await import('../parcours/pile.mjs');
const bruts = mkdtempSync(path.join(os.tmpdir(), 'wisal-mesures-'));
const pile = creerPile({ bruts, journaux: path.join(SORTIE, 'journaux'), urls: { api: process.env.API ?? 'http://localhost:4000', site: process.env.SITE ?? 'http://localhost:3000', admin: process.env.ADMIN_URL ?? 'http://localhost:3200' } });
const file = (...args) => JSON.parse(/RESULTAT (.*)/.exec(pile.script('e2e/mesures/file-emails.mts', { args: args.map(String) }))[1]);
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));

const { Queue } = depuisApi('bullmq');
const emails = new Queue('emails', { connection: { url: process.env.REDIS_URL } });
const base = await ouvrirBase();
const nombre = async (sql) => (await base.query(sql)).rows[0].n;
const envoyes = () => nombre("select count(*)::int as n from email_deliveries where template = 'newsletter_issue' and status = 'sent'");
const ETATS = ['waiting', 'prioritized', 'active', 'delayed'];
const enFile = async () => Object.values(await emails.getJobCounts(...ETATS)).reduce((a, b) => a + b, 0);
/** E-mails de l'essai encore en file : d'autres messages du worker peuvent s'y trouver. */
const newsletterEnFile = async () => (await emails.getJobs(ETATS)).filter((j) => j?.data.tag === 'newsletter_issue').length;
let code = 0;
try {
  if (await enFile()) throw new Error('La file des e-mails n’est pas vide : base Redis à réserver aux mesures');
  await base.query("delete from email_deliveries where template in ('newsletter_issue', 'login_code')");
  // Les demandes synthétiques en retard feraient partir des centaines d'alertes à l'équipe, avant la newsletter : elles sont dites contactées
  await base.query('update leads set first_contact_at = created_at where first_contact_at is null');
  await pile.preparerDroits();

  // ---- 1. Capacité : la même file, sans la cadence imposée par Resend
  const mise = file('remplir', TACHES);
  const capacite = file('vider', 5);
  if (capacite.faits !== TACHES || (await envoyes()) !== TACHES) throw new Error(`Capacité : ${capacite.faits} tâches faites, ${await envoyes()} lignes envoyées, ${TACHES} attendues`);
  await emails.obliterate({ force: true });
  await base.query("delete from email_deliveries where template = 'newsletter_issue'");
  console.log(`capacité : ${TACHES} e-mails en ${capacite.ms} ms`);

  // ---- 2. Vrai worker, 5 000 e-mails en attente ; code de connexion, arrêt brutal, reprise
  file('remplir', TACHES);
  let memoire = 0;
  const relever = setInterval(() => { memoire = Math.max(memoire, pile.memoire('worker')?.actuelle ?? 0); }, 1000);
  await pile.demarrerWorker();
  await attendre('premier e-mail', async () => (await envoyes()) > 0);
  const observer = async (quoi) => {
    const [d, n] = [performance.now(), await envoyes()];
    await pause(DUREE);
    const cadence = ((await envoyes()) - n) / ((performance.now() - d) / 1000);
    console.log(`${quoi} : ${cadence.toFixed(2)} e-mails par seconde`);
    return cadence;
  };
  const avant = await observer('cadence');
  const { id } = file('code');
  const attenteCode = await attendre('code envoyé', async () => (await base.query("select extract(epoch from (sent_at - created_at)) * 1000 as ms from email_deliveries where id = $1 and status = 'sent'", [id])).rows[0]?.ms).then(Number);
  const resteAvant = TACHES - (await envoyes());
  await pile.tuer('worker');
  const [apresArret, panne] = [await envoyes(), performance.now()];
  await pile.demarrerWorker();
  await attendre('reprise', async () => (await envoyes()) > apresArret, { delai: 120_000 });
  const reprise = (performance.now() - panne) / 1000;
  const apres = await observer('cadence après l’arrêt');
  // Une tâche en cours pendant l'arrêt est rendue à la file par BullMQ après 30 secondes au moins
  await attendre('tâches interrompues reprises', async () => { const a = await envoyes(); return a + (await newsletterEnFile()) === TACHES && a === (await envoyes()); }, { delai: 90_000 });
  const doubles = await nombre("select count(*)::int as n from email_deliveries where template = 'newsletter_issue' and attempts > 1");
  const envoisFinis = await envoyes();
  await pile.tuer('worker');
  await emails.obliterate({ force: true });

  // ---- 3. Outbox : droits à écrire dans OpenFGA, un message par transaction
  await base.query("delete from outbox where status = 'pending'");
  await base.query(`insert into outbox (topic, payload) select 'authz.tuples', jsonb_build_object('writes', jsonb_build_array(
    jsonb_build_object('user', 'platform:wisal', 'relation', 'platform', 'object', 'lead:' || md5('outbox' || i)::uuid),
    jsonb_build_object('user', 'user:' || md5('compte' || i)::uuid, 'relation', 'requester', 'object', 'lead:' || md5('outbox' || i)::uuid)), 'deletes', '[]'::jsonb) from generate_series(1, $1::int) i`, [TACHES]);
  await pile.demarrerWorker();
  const attente = () => nombre("select count(*)::int as n from outbox where status = 'pending'");
  const [debut, premier] = [performance.now(), await attente()];
  await attendre('outbox vidée', async () => (await attente()) === 0, { delai: 600_000, pas: 200 });
  const dureeOutbox = (performance.now() - debut) / 1000;
  const refuses = await nombre("select count(*)::int as n from outbox where status = 'failed'");
  clearInterval(relever);

  const parSeconde = premier / dureeOutbox;
  const texte = [
    '### Worker',
    `Faux envoi : aucun e-mail ne part, le temps de réponse de Resend n'est pas compté. Conteneur de ${LIMITES_MO.worker} Mo en production.`,
    tableau(['Objectif', 'Résultat', 'Source'], [
      [OBJECTIFS_WORKER.code.texte, `${verdict(attenteCode, OBJECTIFS_WORKER.code.max)} : ${arrondi(attenteCode / 1000)} s`, OBJECTIFS_WORKER.code.source],
      [OBJECTIFS_WORKER.outbox.texte, `${verdict((dureeOutbox * 5000) / premier, OBJECTIFS_WORKER.outbox.max)} : ${arrondi(dureeOutbox)} s pour ${premier}`, OBJECTIFS_WORKER.outbox.source],
      [`Aucun e-mail perdu ni tenté deux fois après un arrêt brutal`, `${doubles ? 'à regarder' : 'atteint'} : ${envoisFinis} envoyés, le reste encore en file, ${doubles} tenté(s) plusieurs fois`, 'Proposition Wisal'],
      [`Mémoire ≤ ${LIMITES_MO.worker * 0.75} Mo`, memoire ? `${verdict(memoire, LIMITES_MO.worker * 0.75)} : ${Math.round(memoire)} Mo` : 'non mesuré', 'Proposition Wisal : 75 % de sa limite'],
    ]),
    tableau(['Mesure', 'Valeur'], [
      [`Mise en file de ${TACHES} e-mails (journal puis Redis, 20 à la fois)`, `${arrondi(mise.ms / 1000)} s`],
      [`Traitement de ${TACHES} e-mails sans cadence, 5 à la fois`, `${arrondi(capacite.ms / 1000)} s, soit ${arrondi((TACHES * 1000) / capacite.ms)} par seconde`],
      ['Cadence du vrai worker, avant puis après l’arrêt', `${avant.toFixed(2)} puis ${apres.toFixed(2)} par seconde`],
      [`Temps pour ${TACHES} e-mails à cette cadence (calculé, pas mesuré)`, `${arrondi(TACHES / avant / 60)} min`],
      ['Arrêt brutal, puis premier e-mail suivant (redémarrage compris)', `${arrondi(reprise)} s, avec ${resteAvant} en attente`],
      ['Outbox', `${arrondi(parSeconde)} messages par seconde ; ${refuses} refusé(s)`],
    ]),
  ].join('\n\n');
  publier('worker', texte, { taches: TACHES, mise, capacite, cadence: { avant, apres }, attenteCode, reprise, resteAvant, doubles, envoisFinis, outbox: { messages: premier, secondes: dureeOutbox, refuses }, memoire });
  if (refuses) { code = 1; console.error('Messages d’outbox refusés : débit inutilisable'); }
} catch (e) {
  code = 1;
  console.error(masquer(e.stack ?? e));
} finally {
  await emails.close();
  await base.end();
  await pile.arreter();
  rmSync(bruts, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(code);
