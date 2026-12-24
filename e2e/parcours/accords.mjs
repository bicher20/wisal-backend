// Accords par partenaire ou professionnel nommé (A06-1), invitations dans une structure (A07-7), corrections du site : l'API et le site les
// ont-ils ? Lu dans leurs fichiers, jamais déduit d'une erreur : une panne de l'accord nommé fait donc échouer les parcours 2 et 11. Seul cas toléré : API à jour, site pas encore.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** Pour chaque accord : sa route dans le contrat de l'API, et ce que le code d'un site qui le propose contient forcément. */
const ACCORDS = {
  partenaires: { route: '/api/consents/partners', site: /consents\/partners|\bpartnerConsents\b/ },
  professionnels: { route: '/api/consents/professionals', site: /consents\/professionals|\bprofessionalConsents\b/ },
  invitations: { route: '/api/invitations/accept', site: /api\/invitations\/accept/ },
};
/** Défauts du site signalés par un parcours, et la trace de leur correction : ensuite, ils font échouer. */
const CORRECTIONS = { focus: /\bfocusFirstError\b/ };

/** Code du site, sans ses tests. */
function codeDuSite(site) {
  const src = path.join(site, 'src');
  if (!existsSync(src)) throw new Error(`Code du site introuvable (${src}) : impossible de savoir ce qu'il propose`);
  return readdirSync(src, { recursive: true })
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
    .map((f) => readFileSync(path.join(src, f), 'utf8'));
}
export function correctionsDuSite(site) {
  const code = codeDuSite(site);
  return Object.fromEntries(Object.entries(CORRECTIONS).map(([nom, trace]) => [nom, code.some((t) => trace.test(t))]));
}

export function accordsNommes({ api, site }) {
  const { paths } = JSON.parse(readFileSync(path.join(api, 'api.contrat.json'), 'utf8'));
  const code = codeDuSite(site);
  return Object.fromEntries(Object.entries(ACCORDS).map(([nom, a]) => [nom, { api: a.route in paths, site: code.some((t) => a.site.test(t)) }]));
}
