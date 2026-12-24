/**
 * Contrat de l'API : api.contrat.json (OpenAPI 3.1, à la racine du dépôt), généré depuis les routes et les schémas Zod.
 *
 *   npx tsx scripts/api-contrat.ts                      → code 1 si le fichier n'est pas à jour
 *   npx tsx scripts/api-contrat.ts --write              → réécrit api.contrat.json
 *   npx tsx scripts/api-contrat.ts --ruptures <ancien>  → code 1 si le fichier casse un appel permis par <ancien>
 *
 * Une rupture voulue (le site et l'admin en ligne ne s'en servent plus) se déclare dans api.ruptures.json : texte exact de la
 * rupture → date et raison. Une dérogation qui ne sert plus fait échouer aussi. Aucune base, aucun Redis, aucun .env : les variables sont factices.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ruptures } from './contrat/ruptures.js';

const RACINE = join(dirname(fileURLToPath(import.meta.url)), '..');
export const FICHIER_CONTRAT = join(RACINE, 'api.contrat.json');
export const FICHIER_RUPTURES = join(RACINE, 'api.ruptures.json');
const lire = (f: string) => JSON.parse(readFileSync(f, 'utf8')) as Record<string, unknown>;

/** Ruptures non déclarées, et dérogations qui ne servent plus : gardées, elles laisseraient passer la même rupture plus tard. */
export function controlerRuptures(trouvees: string[], acceptees: Record<string, unknown>): { refusees: string[]; perimees: string[] } {
  return { refusees: trouvees.filter((r) => !Object.hasOwn(acceptees, r)), perimees: Object.keys(acceptees).filter((r) => !trouvees.includes(r)) };
}

export async function contratTexte(): Promise<string> {
  const { genererContrat } = await import('./contrat/generateur.js');
  return `${JSON.stringify(await genererContrat(), null, 1)}\n`;
}

async function principal(): Promise<number> {
  const i = process.argv.indexOf('--ruptures');
  if (i > 0) {
    const ancien = process.argv[i + 1];
    if (!ancien || !existsSync(ancien)) throw new Error('--ruptures attend le contrat de référence');
    const acceptees = existsSync(FICHIER_RUPTURES) ? lire(FICHIER_RUPTURES) : {};
    const trouvees = ruptures(lire(ancien), lire(FICHIER_CONTRAT));
    const { refusees, perimees } = controlerRuptures(trouvees, acceptees);
    for (const r of trouvees) process.stdout.write(`${refusees.includes(r) ? 'RUPTURE ' : 'acceptée'}  ${r}\n`);
    for (const r of perimees) process.stdout.write(`PÉRIMÉE   ${r}\n`);
    if (perimees.length) process.stderr.write(`${perimees.length} dérogation(s) sans objet : les retirer de api.ruptures.json.\n`);
    if (!refusees.length && !perimees.length) {
      process.stdout.write('CONTRAT_COMPATIBLE\n');
      return 0;
    }
    if (refusees.length) process.stderr.write(`${refusees.length} rupture(s) : un site ou un admin déjà en ligne peut casser. Garder l'ancienne forme, ou déclarer la rupture dans api.ruptures.json.\n`);
    return 1;
  }
  // Valeurs factices imposées : le contrat ne dépend ni du poste ni d'un .env, et rien n'est joint
  Object.assign(process.env, {
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    WEB_URL: 'http://localhost:3000',
    ADMIN_URL: 'http://localhost:3001',
    MEDIA_PUBLIC_URL: 'http://localhost:4000/media',
    DATABASE_URL: 'postgresql://contrat@127.0.0.1:1/contrat',
    REDIS_URL: 'redis://127.0.0.1:1',
    OPENFGA_API_URL: 'http://127.0.0.1:1',
    JWT_SECRET: 'contrat-contrat-contrat-contrat-contrat',
    TOKEN_PEPPER: 'contrat-contrat-contrat-contrat-contrat',
  });
  const attendu = await contratTexte();
  if (process.argv.includes('--write')) {
    writeFileSync(FICHIER_CONTRAT, attendu);
    process.stdout.write(`api.contrat.json écrit (${Object.keys((JSON.parse(attendu) as { paths: object }).paths).length} chemins)\n`);
    return 0;
  }
  if (!existsSync(FICHIER_CONTRAT) || readFileSync(FICHIER_CONTRAT, 'utf8') !== attendu) {
    process.stderr.write('api.contrat.json n’est pas à jour : lancer npx tsx scripts/api-contrat.ts --write\n');
    return 1;
  }
  process.stdout.write('CONTRAT_A_JOUR\n');
  return 0;
}

// L'import de l'application ouvre des connexions (Redis) : sortie explicite
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  principal().then(
    (code) => process.exit(code),
    (err: unknown) => {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    },
  );
}
