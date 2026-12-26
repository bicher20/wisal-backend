/**
 * Plans d'exécution réels (EXPLAIN ANALYZE, BUFFERS) des requêtes que l'API envoie à PostgreSQL, et utilité des index.
 *   npx tsx e2e/mesures/plans.mts        sur une base remplie par remplir.mjs ; voir README.md
 *
 * L'API est montée dans ce processus et interrogée sur les mêmes adresses que `api.mjs` ; chaque SELECT envoyé est relevé avec ses
 * paramètres, puis rejoué sous EXPLAIN. Le SQL n'est donc jamais recopié ici : il suit le code.
 * « Sans » et « avec » un index : DROP INDEX ou CREATE INDEX dans une transaction toujours annulée, la base reste intacte.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
// @ts-expect-error module JavaScript sans types
import { arrondi, centile, depuisApi, ouvrirBase, publier, SORTIE, tableau } from './commun.mjs';
// @ts-expect-error module JavaScript sans types
import { hasard, lireContexte, routes } from './routes.mjs';
// @ts-expect-error module JavaScript sans types
import { environnement } from './pile.mjs';

type Releve = { text: string; values: unknown[] };
type Noeud = { 'Node Type': string; 'Relation Name'?: string; 'Index Name'?: string; 'Rows Removed by Filter'?: number; 'Actual Rows': number; 'Actual Loops': number; Plans?: Noeud[] };
type Plan = { Plan: Noeud & Record<string, number>; 'Planning Time': number; 'Execution Time': number; JIT?: { Timing: { Total: number } } };
type Mesure = { ms: number; jit: number; blocs: number; acces: string[] };

const bruts = mkdtempSync(path.join(tmpdir(), 'wisal-plans-'));
Object.assign(process.env, environnement({ bruts, api: 'http://localhost:4000', site: 'http://localhost:3000', admin: 'http://localhost:3200' }), { NODE_ENV: 'test' });

const base = await ouvrirBase();
const ctx = await lireContexte(base);
const pg = depuisApi('pg');

// ---------------------------------------------------------------- Relevé des requêtes de l'API
let releves: Releve[] | null = null;
const origine = pg.Client.prototype.query;
pg.Client.prototype.query = function (this: unknown, config: unknown, values?: unknown, ...reste: unknown[]) {
  if (releves && this !== base) {
    const c = config as { text?: string; values?: unknown[] } | string;
    const text = typeof c === 'string' ? c : (c.text ?? '');
    if (/^\s*(select|with|\()/i.test(text)) releves.push({ text, values: (Array.isArray(values) ? values : typeof c === 'object' ? c.values : undefined) ?? [] });
  }
  return origine.call(this, config, values, ...reste);
};

const { createApp } = await import('../../src/app.js');
const { db, pool } = await import('../../src/db/client.js');
const { refreshCache } = await import('../../src/modules/taxonomy/taxonomy.service.js');
const crm = await import('../../src/modules/leads/leads.service.js');
const stats = await import('../../src/modules/stats/stats.service.js');
const accueil = await import('../../src/modules/admin/admin.service.js');
const comptes = await import('../../src/modules/admin-content/admin-accounts.service.js');
const emails = await import('../../src/modules/emails/emails.service.js');
await refreshCache(db);
const serveur = createApp().listen(0, '127.0.0.1');
await new Promise((ok) => serveur.once('listening', ok));
const adresse = `http://127.0.0.1:${(serveur.address() as AddressInfo).port}`;

// ---------------------------------------------------------------- Scénarios
type Scenario = { nom: string; jouer: () => Promise<unknown> };
type Route = { nom: string; equipe?: boolean; methode?: string; url: (r: () => number) => string };
const lire = (url: string) => async () => {
  const r = await fetch(adresse + url);
  if (!r.ok) throw new Error(`${url} : ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
};
const jour = 86_400_000;
// Écrans de l'équipe : appelés par leur service, sans ouvrir de session
const scenarios: Scenario[] = [
  ...(routes(ctx) as Route[]).filter((x) => !x.equipe && !x.methode).map((x) => ({ nom: x.nom, jouer: lire(x.url(hasard(7))) })),
  { nom: 'CRM : pipeline (100 demandes)', jouer: () => crm.listLeads(db, { limit: 100, offset: 0 }) },
  { nom: 'CRM : recherche par nom', jouer: () => crm.listLeads(db, { q: 'Talmouqi', limit: 20, offset: 0 }) },
  { nom: 'CRM : tri par délai de réponse', jouer: () => crm.listLeads(db, { sort: 'first_response_desc', limit: 20, offset: 0 }) },
  { nom: 'CRM : fiche', jouer: () => crm.getLead(db, ctx.demandes[0]) },
  { nom: 'CRM : indicateurs (30 jours)', jouer: () => crm.leadStats(db, new Date(Date.now() - 30 * jour), new Date()) },
  { nom: 'Statistiques : entonnoirs', jouer: () => stats.funnels(db, { from: new Date(Date.now() - 30 * jour).toISOString().slice(0, 10), to: new Date().toISOString().slice(0, 10), compare: 'prev' }) },
  { nom: 'Admin : accueil', jouer: () => accueil.overview(db) },
  { nom: 'Admin : comptes', jouer: () => comptes.listUsers(db, comptes.usersQuery.parse({ limit: 20 })) },
  { nom: 'Admin : journal des e-mails', jouer: () => emails.listAllDeliveries(db, { limit: 30, offset: 0 }) },
  {
    nom: 'Demande envoyée sans compte',
    jouer: () =>
      crm.createLead(db, { name: 'Visiteur Test', email: `plan.${Date.now()}@mesures.wisal.test`, phone: '+212600000000' }, { rubric: 'immo', type: 'contact_annonce', subjectType: 'listing', subjectId: ctx.aContacter[0], city: 'Casablanca', message: 'Message fictif des mesures.', data: {}, source: {}, partnerConsent: false }),
  },
];

// ---------------------------------------------------------------- EXPLAIN
const parcourir = (n: Noeud, f: (n: Noeud) => void) => { f(n); n.Plans?.forEach((p) => parcourir(p, f)); };
async function expliquer(r: Releve): Promise<Mesure> {
  const passages: { ms: number; plan: Plan }[] = [];
  for (let i = 0; i < 3; i++) {
    const { rows } = await base.query(`explain (analyze, buffers, format json) ${r.text}`, r.values);
    const plan = (rows[0]['QUERY PLAN'] as Plan[])[0]!;
    passages.push({ ms: plan['Planning Time'] + plan['Execution Time'], plan });
  }
  const { ms, plan } = passages.sort((a, b) => a.ms - b.ms)[1]!;
  const acces = new Set<string>();
  parcourir(plan.Plan, (n) => {
    if (n['Index Name']) acces.add(n['Index Name']);
    else if (n['Node Type'] === 'Seq Scan' && n['Actual Loops'] * (n['Actual Rows'] + (n['Rows Removed by Filter'] ?? 0)) > 500) acces.add(`${n['Relation Name']} lue en entier`);
  });
  return { ms, jit: plan.JIT?.Timing.Total ?? 0, blocs: (plan.Plan['Shared Hit Blocks'] ?? 0) + (plan.Plan['Shared Read Blocks'] ?? 0), acces: [...acces] };
}
const annulee = async <T,>(preparation: string[], faire: () => Promise<T>): Promise<T> => {
  await base.query('begin');
  try {
    for (const s of preparation) await base.query(s);
    return await faire();
  } finally {
    await base.query('rollback');
  }
};

const resultats: { nom: string; requetes: (Releve & Mesure)[]; total: number }[] = [];
for (const s of scenarios) {
  await s.jouer(); // caches de l'API (réglages, libellés)
  releves = [];
  await s.jouer();
  const vues = releves;
  releves = null;
  const requetes: (Releve & Mesure)[] = [];
  await annulee([], async () => { for (const r of vues) requetes.push({ ...r, ...(await expliquer(r)) }); });
  resultats.push({ nom: s.nom, requetes, total: requetes.reduce((t, x) => t + x.ms, 0) });
}

// ---------------------------------------------------------------- Avec et sans index
const TEXTE = ['drop index listings_search_vector_gin', 'drop index listings_search_text_trgm'];
type Variante = { titre: string; routes: string[]; sql: string[] };
const variantes: Variante[] = [
  { titre: 'SANS les deux index de recherche des annonces', routes: ['Immobilier : texte avec accents', 'Immobilier : texte sans accents', 'Immobilier : texte avec faute', 'Suggestions de recherche', 'Emploi : texte'], sql: TEXTE },
  { titre: 'SANS l’index trigramme (plein texte gardé)', routes: ['Immobilier : texte sans accents', 'Immobilier : texte avec faute', 'Suggestions de recherche'], sql: ['drop index listings_search_text_trgm'] },
  { titre: 'SANS l’index plein texte (trigramme gardé)', routes: ['Immobilier : texte sans accents', 'Emploi : texte'], sql: ['drop index listings_search_vector_gin'] },
  { titre: 'SANS les index trigrammes des catalogues', routes: ['Fournitures : texte', 'Équipement : texte et prix'], sql: ['drop index supply_products_search_text_trgm', 'drop index supply_variants_sku_trgm', 'drop index products_search_text_trgm'] },
  { titre: 'SANS les index géographiques', routes: ['Immobilier : rayon de 3 km', 'Immobilier : zone de la carte'], sql: ['drop index listings_location_public_gist'] },
  { titre: 'SANS jit', routes: resultats.map((r) => r.nom), sql: ['set local jit = off'] },
  // Pistes : essayées ici, jamais créées. Une migration demande un accord.
  { titre: 'PISTE : annonces en ligne par rubrique et date', routes: ['Immobilier : liste récente', 'Immobilier : ville et filtres', 'Emploi : ville et métier', 'Cession : recherche', 'Suggestions de recherche'], sql: ["create index piste_a on listings (rubric, published_at desc, id desc) where status = 'published'"] },
  { titre: 'PISTE : annonces en ligne par rubrique, lower(ville) et date', routes: ['Immobilier : ville et filtres', 'Emploi : ville et métier', 'Cession : recherche'], sql: ["create index piste_b on listings (rubric, lower(city), published_at desc, id desc) where status = 'published'", 'analyze listings'] },
  { titre: 'PISTE : demandes par date', routes: ['CRM : pipeline (100 demandes)', 'CRM : indicateurs (30 jours)', 'Statistiques : entonnoirs', 'Admin : accueil'], sql: ['create index piste_c on leads (created_at desc, id desc)'] },
  { titre: 'PISTE : compte par adresse exacte', routes: ['Demande envoyée sans compte'], sql: ['create index piste_d on users (email)'] },
  { titre: 'PISTE : comptes par date', routes: ['Admin : comptes'], sql: ['create index piste_e on users (created_at desc)'] },
];
const comparaisons: { titre: string; nom: string; avant: number; apres: number; acces: string[] }[] = [];
/** Temps total des requêtes d'un écran, dans l'état courant de la transaction. */
async function rejouer(nom: string) {
  const r = resultats.find((x) => x.nom === nom);
  if (!r) throw new Error(`Scénario inconnu : ${nom}`);
  let ms = 0;
  const acces = new Set<string>();
  for (const x of r.requetes) { const m = await expliquer(x); ms += m.ms; m.acces.forEach((a) => acces.add(a)); }
  return { ms, acces: [...acces] };
}
// L'état actuel est mesuré de nouveau juste avant chaque essai : une dérive de la machine ne passe pas pour un gain
for (const v of variantes)
  for (const nom of v.routes) {
    const avant = await annulee([], () => rejouer(nom));
    const apres = await annulee(v.sql, () => rejouer(nom));
    comparaisons.push({ titre: v.titre, nom, avant: avant.ms, apres: apres.ms, acces: apres.acces });
  }

// ---------------------------------------------------------------- Accents : la recherche rend-elle la même chose, et que rendrait-elle sans unaccent ?
const accents: (string | number)[][] = [];
for (const [avec, sans] of [['cabinet équipé', 'cabinet equipe'], ['Maârif', 'maarif'], ['prothésiste', 'prothesiste']] as const) {
  const total = async (q: string) => ((await lire(`/api/${q.toLowerCase().startsWith('proth') ? 'career/jobs' : 'immo/listings'}?q=${encodeURIComponent(q)}`)()) as { total: number }).total;
  const brut = async (q: string) => (await base.query(`select count(*)::int as n from listings where rubric = $2 and status = 'published' and expires_at > now() and (title || ' ' || coalesce(district, '') || ' ' || city) ilike '%' || $1 || '%'`, [q, q.toLowerCase().startsWith('proth') ? 'career' : 'immo'])).rows[0].n as number;
  accents.push([avec, await total(avec), await total(sans), await brut(avec), await brut(sans)]);
}

// ---------------------------------------------------------------- Résultats
const requetes = resultats.flatMap((r) => r.requetes.map((x, i) => ({ ...x, scenario: r.nom, numero: i + 1 }))).sort((a, b) => b.ms - a.ms);
const court = (t: string) => t.replace(/"/g, '').replace(/\s+/g, ' ').replace(/^(select|with) .*? from /i, 'select … from ').slice(0, 200);
const texte = [
  '### Base : plans des requêtes de l’API',
  'Chaque requête est jouée trois fois, seule, données déjà en mémoire ; temps médian, préparation comprise.',
  tableau(['Écran', 'Requêtes', 'Total (ms)', 'Dont JIT', 'La plus lente (ms)', 'Blocs lus', 'Accès'], resultats.map((r) => [r.nom, r.requetes.length, arrondi(r.total), arrondi(r.requetes.reduce((t, x) => t + x.jit, 0)), arrondi(centile(r.requetes.map((x) => x.ms), 100)), r.requetes.reduce((t, x) => t + x.blocs, 0), [...new Set(r.requetes.flatMap((x) => x.acces))].join(', ')])),
  '#### Avec et sans index',
  '« SANS » : l’index actuel est retiré le temps de la mesure. « PISTE » : index essayé puis annulé, à créer seulement avec un accord.',
  tableau(['Essai', 'Écran', 'Actuel (ms)', 'Essai (ms)', 'Rapport', 'Accès pendant l’essai'], comparaisons.filter((c) => c.titre !== 'SANS jit' || Math.abs(c.avant - c.apres) > 20).map((c) => [c.titre, c.nom, arrondi(c.avant), arrondi(c.apres), c.avant ? `× ${(c.apres / c.avant).toFixed(2)}` : '–', c.acces.join(', ')])),
  '#### Accents',
  tableau(['Recherche', 'Résultats avec accents', 'Résultats sans accents', 'Par ILIKE simple, avec', 'Par ILIKE simple, sans'], accents),
  '<details><summary>Les 15 requêtes les plus lentes</summary>\n',
  tableau(['ms', 'Écran', 'Blocs', 'Accès', 'Requête'], requetes.slice(0, 15).map((x) => [arrondi(x.ms), x.scenario, x.blocs, x.acces.join(', '), court(x.text)])),
  '\n</details>',
].join('\n\n');
publier('plans', texte, { resultats, comparaisons, accents });

let detail = '';
for (const x of requetes.slice(0, 15)) {
  const { rows } = await base.query(`explain (analyze, buffers, settings) ${x.text}`, x.values as unknown[]);
  detail += `===== ${x.scenario}, requête ${x.numero} : ${arrondi(x.ms)} ms\n${x.text}\nParamètres : ${JSON.stringify(x.values)}\n\n${rows.map((l: Record<string, string>) => l['QUERY PLAN']).join('\n')}\n\n`;
}
writeFileSync(path.join(SORTIE, 'plans-detail.txt'), detail);

serveur.close();
await base.end();
await pool.end();
rmSync(bruts, { recursive: true, force: true, maxRetries: 5 });
process.exit(0);
