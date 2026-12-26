// Migrations jouées avec la commande de production (e2e/README.md) : base vide, base à la version 0060 remplie puis 0061, contrôle avant
// durcissement avec et sans ligne fautive, arrêt brutal en route, deux démarrages ensemble, retour prévu.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import * as b from './banc.mjs';
import { noter, sql, verifier } from './banc.mjs';

const { entries } = JSON.parse(readFileSync(path.join(b.RACINE, 'drizzle/meta/_journal.json'), 'utf8'));
const RANG = entries.findIndex((e) => e.tag.startsWith('0061_'));
/** L'application avec seulement les migrations jusqu'à la 0060, comme la version précédente. */
const ANCIENNE = path.join(b.TRAVAIL, 'ancienne');
mkdirSync(ANCIENNE);
for (const d of ['dist', 'package.json', 'drizzle']) cpSync(path.join(b.RACINE, d), path.join(ANCIENNE, d), { recursive: true });
symlinkSync(path.join(b.RACINE, 'node_modules'), path.join(ANCIENNE, 'node_modules'));
writeFileSync(path.join(ANCIENNE, 'drizzle/meta/_journal.json'), JSON.stringify({ version: '7', dialect: 'postgresql', entries: entries.slice(0, RANG) }));

const envDe = (base) => ({ ...b.env, DATABASE_URL: b.urlBase(base) });
const dire = (r) => ({ code: r.status, sortie: (r.stdout + r.stderr).trim() });
const migrer = (base, dossier = b.RACINE) => {
  const debut = Date.now();
  // Le contrôle de la nouvelle version refuse les lignes fautives d'emblée : l'ancienne n'a pas à le passer
  const r = dire(spawnSync('node', ['dist/src/db/migrate.js'], { cwd: dossier, env: envDe(base), encoding: 'utf8' }));
  return { ...r, ms: Date.now() - debut };
};
const migrerEnFond = (base) => new Promise((ok) => {
  const p = spawn('node', ['dist/src/db/migrate.js'], { cwd: b.RACINE, env: envDe(base) });
  let sortie = '';
  for (const f of [p.stdout, p.stderr]) f.on('data', (d) => (sortie += d));
  p.on('exit', (code, signal) => ok({ code, signal, sortie: sortie.slice(0, 600) }));
  migrerEnFond.p = p;
});
const controler = (base) => dire(spawnSync('node', ['dist/scripts/controle-durcissement.js'], { cwd: b.RACINE, env: envDe(base), encoding: 'utf8' }));
const schema = (base) => execFileSync('pg_dump', ['-s', '--no-owner', b.urlBase(base)], { encoding: 'utf8', maxBuffer: 1e9 }).split('\n').filter((l) => !/^\\(un)?restrict /.test(l)).join('\n');
const posees = async (base) => (await sql('select count(*)::int n from drizzle.__drizzle_migrations', [], base))[0].n;
/** Empreinte du contenu de chaque table, colonnes communes seulement (la 0061 en ajoute une). */
async function empreintes(base) {
  const out = {};
  for (const { t } of await sql("select table_name t from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' and table_name not in ('idempotency_keys', 'spatial_ref_sys') order by 1", [], base)) {
    out[t] = (await sql(`select count(*)::int || ':' || coalesce(sum(hashtextextended((to_jsonb(x) - 'user_id')::text, 0)), 0)::text e from "${t}" x`, [], base))[0].e;
  }
  return out;
}
const differences = (x, y) => Object.keys({ ...x, ...y }).filter((k) => x[k] !== y[k]);
const copier = async (de, vers) => (await sql(`drop database if exists ${vers}`, [], 'postgres'), sql(`create database ${vers} template ${de}`, [], 'postgres'));

try {
  await b.installerPostgres();
  b.debutScenario('base vide');
  await sql('create database vide', [], 'postgres');
  const r = migrer('vide');
  verifier('toutes les migrations passent', r.code === 0 && (await posees('vide')) === entries.length, { code: r.code, posees: await posees('vide'), ms: r.ms, sortie: r.sortie.slice(0, 300) });
  const neuf = schema('vide');
  const encore = migrer('vide');
  verifier('relancée : rien ne change', encore.code === 0 && schema('vide') === neuf, `${encore.ms} ms`);
  verifier('contrôle sur base neuve : code 0', controler('vide').code === 0);

  b.debutScenario('version 0060 remplie, puis 0061');
  await sql('create database mesures_avant', [], 'postgres');
  const a = migrer('mesures_avant', ANCIENNE);
  verifier('version 0060', a.code === 0 && (await posees('mesures_avant')) === RANG, { posees: await posees('mesures_avant'), sortie: a.sortie.slice(0, 300) });
  execFileSync('node', ['e2e/mesures/remplir.mjs', process.env.PANNES_ECHELLE ?? '1'], { cwd: b.RACINE, env: { ...envDe('mesures_avant'), MESURES_SORTIE: b.TRAVAIL }, stdio: ['ignore', 'ignore', 'inherit'] });
  const schema60 = schema('mesures_avant');
  const c = controler('mesures_avant');
  verifier('contrôle sans ligne fautive : code 0, total 0', c.code === 0 && JSON.parse(c.sortie).total === 0, c.sortie.slice(0, 60));
  await copier('mesures_avant', 'mesures_apres');
  const avant = await empreintes('mesures_apres');
  const m = migrer('mesures_apres');
  verifier('0061 appliquée', m.code === 0 && (await posees('mesures_apres')) === entries.length, { ms: m.ms, sortie: m.sortie.slice(0, 300) });
  verifier('aucune donnée changée', !differences(avant, await empreintes('mesures_apres')).length, `${Object.keys(avant).length} tables`);
  verifier('même schéma qu’une base neuve', trier(schema('mesures_apres')) === trier(neuf));

  b.debutScenario('lignes fautives');
  const [{ id: u }] = await sql('select id from users limit 1', [], 'mesures_avant');
  const FAUTES = {
    supply_flash_sales_discount_ck: "insert into supply_flash_sales (name, discount_percent, starts_at, ends_at) values ('x', 95, now(), now() + interval '1 day') returning id",
    supply_flash_sales_dates_ck: "insert into supply_flash_sales (name, discount_percent, starts_at, ends_at) values ('x', 10, now(), now() - interval '1 day') returning id",
    supply_promo_codes_value_ck: "insert into supply_promo_codes (code, kind, value) values ('ZERO', 'percent', 0) returning id",
    supply_promo_codes_percent_ck: "insert into supply_promo_codes (code, kind, value) values ('CENT', 'percent', 95) returning id",
    supply_promo_codes_dates_ck: "insert into supply_promo_codes (code, kind, value, starts_at, expires_at) values ('DATE', 'percent', 5, now(), now() - interval '1 day') returning id",
    supply_promo_codes_min_ck: "insert into supply_promo_codes (code, kind, value, min_subtotal_cents) values ('MIN', 'percent', 5, -1) returning id",
    listings_price_ck: 'update listings set price = -5 where id = (select id from listings order by id limit 1) returning id',
    listings_surface_ck: 'update listings set surface_m2 = -5 where id = (select id from listings order by id limit 1) returning id',
    credit_pack_orders_credits_ck: `insert into credit_pack_orders (user_id, pack_key, label, credits, price_cents) values ('${u}', 'x', 'x', 0, 100) returning id`,
    credit_pack_orders_price_ck: `insert into credit_pack_orders (user_id, pack_key, label, credits, price_cents) values ('${u}', 'x', 'x', 5, -1) returning id`,
    credit_pack_orders_status_ck: `insert into credit_pack_orders (user_id, pack_key, label, credits, price_cents, status) values ('${u}', 'x', 'x', 5, 100, 'perdu') returning id`,
    payments_currency_ck: "insert into payments (reference, payable_type, payable_id, payer_email, amount_cents, currency, expires_at) values ('ESSAI-EUR', (enum_range(null::payable_type))[1], 'x', 'x@parcours.test', 100, 'EUR', now()) returning id",
  };
  for (const [regle, faute] of Object.entries(FAUTES)) {
    await copier('mesures_avant', 'mesures_faute');
    const [{ id }] = await sql(faute, [], 'mesures_faute');
    const k = controler('mesures_faute');
    const vues = JSON.parse(k.sortie).regles.filter((x) => x.fautives);
    const refus = migrer('mesures_faute');
    const ok = k.code === 1 && vues.length === 1 && vues[0].nom === regle && vues[0].exemples[0] === id && refus.code === 1 && refus.sortie.includes(regle) && refus.sortie.includes(id) && (await posees('mesures_faute')) === RANG && schema('mesures_faute') === schema60;
    verifier(`${regle} : contrôle en échec, migration refusée, rien de modifié`, ok, ok ? '' : { controle: k.code, vues, migration: refus.code, sortie: refus.sortie.slice(0, 500) });
    if (regle === 'payments_currency_ck') {
      noter('message', refus.sortie);
      await sql('delete from payments where id = $1', [id], 'mesures_faute');
      verifier('ligne corrigée : la migration passe', migrer('mesures_faute').code === 0 && (await posees('mesures_faute')) === entries.length);
    }
  }

  b.debutScenario('arrêt brutal et démarrages simultanés');
  for (const quoi of ['migration tuée', 'PostgreSQL tué']) {
    let entier = 0, rien = 0, melange = 0;
    for (const ms of [500, 700, 900, 1100, 1300, 1600, 2000]) {
      await copier('mesures_avant', 'mesures_coupe');
      const fin = migrerEnFond('mesures_coupe');
      await b.pause(ms);
      if (quoi === 'migration tuée') migrerEnFond.p.kill('SIGKILL');
      else await b.postgres.arreter('SIGQUIT');
      await fin;
      await b.postgres.demarrer();
      await b.pause(300);
      const n = await posees('mesures_coupe');
      if (n === RANG && schema('mesures_coupe') === schema60) rien++;
      else if (n === entries.length) entier++;
      else melange++;
      if (migrer('mesures_coupe').code !== 0 || (await posees('mesures_coupe')) !== entries.length) melange++;
    }
    verifier(`${quoi} à sept instants : tout ou rien, et la relance finit`, melange === 0, { rien, entier, melange });
  }
  for (const [nom, base] of [['base vide', 'deux_vide'], ['base 0060', 'mesures_deux']]) {
    if (nom === 'base vide') await sql(`create database ${base}`, [], 'postgres');
    else await copier('mesures_avant', base);
    const deux = await Promise.all([migrerEnFond(base), migrerEnFond(base)]);
    const relance = migrer(base);
    noter(`${nom} : deux démarrages ensemble`, deux.map((x) => ({ code: x.code, sortie: x.sortie.slice(0, 250) })));
    verifier(`${nom} : après relance, chaque migration une seule fois`, relance.code === 0 && (await posees(base)) === entries.length && trier(schema(base)) === trier(neuf), await posees(base));
  }

  b.debutScenario('retour prévu');
  const retour = () => dire(spawnSync('psql', [b.urlBase('mesures_apres'), '-q', '-v', 'ON_ERROR_STOP=1', '-v', `when_0061=${entries[RANG].when}`, '-f', path.join(b.RACINE, 'drizzle/rollback/0061_durcissement_envois.down.sql')], { encoding: 'utf8' }));
  const d = retour();
  verifier('le script de retour passe', d.code === 0, d.sortie.slice(0, 300));
  verifier('schéma de la 0060', trier(schema('mesures_apres')) === trier(schema60));
  verifier('aucune donnée changée', !differences(avant, await empreintes('mesures_apres')).length);
  verifier('relancé : refusé avec un message clair', (() => { const x = retour(); return x.code !== 0 && x.sortie.includes('Retour arrière refusé'); })());
  verifier('0061 de nouveau applicable', migrer('mesures_apres').code === 0 && trier(schema('mesures_apres')) === trier(neuf));
} catch (e) {
  verifier('joué jusqu’au bout', false, e.stack);
}
/** L'ordre des colonnes et des index dépend du chemin suivi : seul le contenu compte. */
function trier(t) {
  return t.split('\n').map((l) => l.replace(/,$/, '')).filter((l) => l && !l.startsWith('--')).sort().join('\n');
}
await b.terminer('migrations.json');
