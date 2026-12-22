/**
 * Contrat des variables d'environnement de l'API et du worker : env.schema.json (à la racine du dépôt).
 *
 * Lu par le dépôt de déploiement bicher20/wisal-deploy (tests/verifier-env-api.py), qui vérifie à chaque CI, pour la
 * version de l'API notée dans versions.env, que le compose de production fournit chaque variable obligatoire et
 * n'en invente aucune. Le fichier est généré depuis le schéma Zod (src/config/env.schema.ts) : il ne peut pas
 * diverger du code (tests/env-schema.test.ts échoue tant qu'il n'est pas régénéré).
 *
 *   npx tsx scripts/env-schema.ts           → affiche les différences, code 1 si le fichier n'est pas à jour
 *   npx tsx scripts/env-schema.ts --write   → réécrit env.schema.json
 *
 * Contenu : JSON Schema (forme « entrée » : ce que l'on saisit, avant transformation), plus deux extensions :
 * - x-wisal-requises-en-production : facultatives en développement, obligatoires en production (contrôle au démarrage) ;
 * - x-wisal-variables-directes : variables lues directement par process.env hors schéma (src/ et scripts/, ex. chemins
 *   d'outils, données d'exemple), pour que le compose puisse les fournir sans être signalé comme faute de frappe.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { z } from 'zod';

import { envObjet, REQUISES_EN_PRODUCTION } from '../src/config/env.schema.js';

const RACINE = join(dirname(fileURLToPath(import.meta.url)), '..');
export const FICHIER_SCHEMA_ENV = join(RACINE, 'env.schema.json');

/** Variables lues par process.env.<NOM> (ou process.env[<NOM>]) dans src/ et scripts/ et absentes du schéma Zod. */
function variablesDirectes(connues: Set<string>): string[] {
  const trouvees = new Set<string>();
  for (const dossier of ['src', 'scripts']) {
    for (const f of readdirSync(join(RACINE, dossier), { recursive: true, encoding: 'utf8' })) {
      if (!/\.(ts|mts|js|mjs)$/.test(f)) continue;
      const texte = readFileSync(join(RACINE, dossier, f), 'utf8');
      for (const m of texte.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) if (m[1]) trouvees.add(m[1]);
      for (const m of texte.matchAll(/process\.env\[['"]([A-Z][A-Z0-9_]*)['"]\]/g)) if (m[1]) trouvees.add(m[1]);
    }
  }
  return [...trouvees].filter((v) => !connues.has(v)).sort();
}

export function genererSchemaEnv(): string {
  const schema = z.toJSONSchema(envObjet, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown> & {
    properties: Record<string, unknown>;
    required?: string[];
  };
  const proprietes = Object.fromEntries(Object.keys(schema.properties).sort().map((k) => [k, schema.properties[k]]));
  const contrat = {
    $schema: schema.$schema,
    title: "Variables d'environnement de l'API et du worker Wisal (généré par scripts/env-schema.ts, ne pas modifier)",
    type: 'object',
    properties: proprietes,
    required: [...(schema.required ?? [])].sort(),
    'x-wisal-requises-en-production': Object.keys(REQUISES_EN_PRODUCTION).sort(),
    'x-wisal-variables-directes': variablesDirectes(new Set(Object.keys(proprietes))),
  };
  return `${JSON.stringify(contrat, null, 2)}\n`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const attendu = genererSchemaEnv();
  let actuel = '';
  try {
    actuel = readFileSync(FICHIER_SCHEMA_ENV, 'utf8');
  } catch {
    /* absent : à créer */
  }
  if (process.argv.includes('--write')) {
    writeFileSync(FICHIER_SCHEMA_ENV, attendu);
    process.stdout.write(`env.schema.json écrit (${Object.keys(JSON.parse(attendu).properties).length} variables)\n`);
  } else if (actuel !== attendu) {
    process.stderr.write('env.schema.json n’est pas à jour : lancer npx tsx scripts/env-schema.ts --write\n');
    process.exit(1);
  } else {
    process.stdout.write('ENV_SCHEMA_A_JOUR\n');
  }
}
