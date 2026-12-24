// Accords par partenaire ou professionnel nommé (A06-1) : l'API et le site les proposent-ils ? Lu dans leurs fichiers, jamais déduit
// d'une erreur : une panne de l'accord nommé fait donc échouer les parcours 2 et 11. Seul cas toléré : API à jour, site pas encore.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** Pour chaque accord : sa route dans le contrat de l'API, et ce que le code d'un site qui le propose contient forcément. */
const ACCORDS = {
  partenaires: { route: '/api/consents/partners', site: /consents\/partners|\bpartnerConsents\b/ },
  professionnels: { route: '/api/consents/professionals', site: /consents\/professionals|\bprofessionalConsents\b/ },
};

export function accordsNommes({ api, site }) {
  const { paths } = JSON.parse(readFileSync(path.join(api, 'api.contrat.json'), 'utf8'));
  const src = path.join(site, 'src');
  if (!existsSync(src)) throw new Error(`Code du site introuvable (${src}) : impossible de savoir s'il propose les accords nommés`);
  const code = readdirSync(src, { recursive: true })
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
    .map((f) => readFileSync(path.join(src, f), 'utf8'));
  return Object.fromEntries(Object.entries(ACCORDS).map(([nom, a]) => [nom, { api: a.route in paths, site: code.some((t) => a.site.test(t)) }]));
}
