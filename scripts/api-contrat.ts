/**
 * Contrat de l'API : api.contrat.json (OpenAPI 3.1, à la racine du dépôt), généré depuis les routes et les schémas Zod.
 *
 *   npx tsx scripts/api-contrat.ts                      → code 1 si le fichier n'est pas à jour
 *   npx tsx scripts/api-contrat.ts --write              → réécrit api.contrat.json
 *   npx tsx scripts/api-contrat.ts --ruptures <ancien> [<dérogations de l'ancien>]
 *                                                       → code 1 si le fichier casse un appel permis par <ancien>
 *
 * Une rupture voulue (le site et l'admin en ligne ne s'en servent plus) se déclare dans api.ruptures.json : texte exact de la
 * rupture → date et raison. Elle ne sert qu'une fois : déjà présente dans la version comparée, elle est ignorée. Aucune base, aucun Redis, aucun .env : les variables sont factices.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ruptures } from './contrat/ruptures.js';

const RACINE = join(dirname(fileURLToPath(import.meta.url)), '..');
export const FICHIER_CONTRAT = join(RACINE, 'api.contrat.json');
export const FICHIER_RUPTURES = join(RACINE, 'api.ruptures.json');
const lire = (f: string) => JSON.parse(readFileSync(f, 'utf8')) as Record<string, unknown>;

/**
 * Ruptures non déclarées, et dérogations sans objet. Une dérogation déjà dans la version comparée (même texte, même raison) a déjà
 * servi : elle ne couvre pas une nouvelle rupture identique, et ne bloque pas une PR sans rapport.
 */
export function controlerRuptures(trouvees: string[], acceptees: Record<string, unknown>, avant: Record<string, unknown>): { refusees: string[]; sansObjet: string[] } {
  const couverte = (r: string) => Object.hasOwn(acceptees, r) && !(Object.hasOwn(avant, r) && avant[r] === acceptees[r]);
  return { refusees: trouvees.filter((r) => !couverte(r)), sansObjet: Object.keys(acceptees).filter((r) => !trouvees.includes(r)) };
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
    const avant = process.argv[i + 2];
    const { refusees, sansObjet } = controlerRuptures(trouvees, acceptees, avant && existsSync(avant) ? lire(avant) : {});
    for (const r of trouvees) process.stdout.write(`${refusees.includes(r) ? 'RUPTURE ' : 'acceptée'}  ${r}\n`);
    // Avis seulement (annotation GitHub) : la rupture est déjà dans main, ou n'existe pas
    for (const r of sansObjet) process.stdout.write(`::notice file=api.ruptures.json::Dérogation sans objet, à retirer à l'occasion : ${r}\n`);
    if (!refusees.length) {
      process.stdout.write('CONTRAT_COMPATIBLE\n');
      return 0;
    }
    process.stderr.write(`${refusees.length} rupture(s) : un site ou un admin déjà en ligne peut casser. Garder l'ancienne forme, ou déclarer la rupture dans api.ruptures.json.\n`);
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
