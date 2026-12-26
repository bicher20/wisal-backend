// Outils communs des mesures de performance : garde sur la base, statistiques, sorties (résumé GitHub et pièces jointes).
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const API_DIR = path.resolve(process.env.BACKEND_DIR ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..'));
/** Dépendances déjà installées de l'API (pg, ioredis) : les mesures n'en ajoutent aucune. */
export const depuisApi = createRequire(path.join(API_DIR, 'package.json'));

const LOCAUX = ['localhost', '127.0.0.1', '[::1]'];
/** Seules une base locale dont le nom contient « mesures » et une machine locale sont acceptées : la base est remplie, puis chargée. */
export function verifierBaseMesures(url) {
  const u = URL.canParse(url ?? '') ? new URL(url) : null;
  // « ?host= » et « ?port= » l'emportent sur l'adresse pour le client PostgreSQL ; une base nommée ailleurs que dans le chemin aussi
  if (!u || !LOCAUX.includes(u.hostname) || [...u.searchParams.keys()].length || !/^\/[a-z0-9_]*mesures[a-z0-9_]*$/.test(u.pathname))
    throw new Error(`Base refusée : ${u ? u.hostname + u.pathname : 'adresse absente ou illisible'} (il faut une base locale, sans paramètre, dont le nom contient « mesures »)`);
  return url;
}

export async function ouvrirBase() {
  const { Client } = depuisApi('pg');
  const base = new Client({ connectionString: verifierBaseMesures(process.env.DATABASE_URL), application_name: 'mesures' });
  await base.connect();
  return base;
}

/** Centile au rang le plus proche : valeur réellement mesurée, jamais interpolée. */
export function centile(valeurs, p) {
  if (!valeurs.length) return null;
  const t = [...valeurs].sort((a, b) => a - b);
  return t[Math.max(0, Math.ceil((p / 100) * t.length) - 1)];
}

const MINIMUM = { 50: 5, 95: 20, 99: 100 };
/** Un centile sans assez de mesures n'est que le maximum : null plutôt qu'un chiffre trompeur. */
export const centileSur = (valeurs, p) => (valeurs.length >= MINIMUM[p] ? centile(valeurs, p) : null);

export const arrondi = (n) => (n === null || n === undefined || Number.isNaN(n) ? '–' : n >= 100 ? String(Math.round(n)) : n.toFixed(1));
const cellule = (c) => String(c ?? '–').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');
export const tableau = (entetes, lignes) => [entetes, entetes.map(() => '---'), ...lignes].map((l) => `| ${l.map(cellule).join(' | ')} |`).join('\n');

export const SORTIE = path.resolve(process.env.MESURES_SORTIE ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'captures', 'mesures'));
/** Écrit `<nom>.md` et `<nom>.json` dans la sortie, et ajoute le texte au résumé du job GitHub. */
export function publier(nom, texte, donnees) {
  mkdirSync(SORTIE, { recursive: true });
  writeFileSync(path.join(SORTIE, `${nom}.md`), `${texte}\n`);
  if (donnees !== undefined) writeFileSync(path.join(SORTIE, `${nom}.json`), JSON.stringify(donnees, null, 1));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${texte}\n\n`);
  else console.log(texte);
}
