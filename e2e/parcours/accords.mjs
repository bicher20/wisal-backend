// Accords par partenaire ou professionnel nommé (A06-1), invitations dans une structure (A07-7) : l'API et le site (ou
// l'admin) les
// ont-ils ? Lu dans leurs fichiers, jamais déduit d'une erreur : une panne de l'accord nommé fait donc échouer les parcours 2 et 11. Seul cas toléré : API à jour, site pas encore.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** Pour chaque accord : sa route dans le contrat de l'API, et ce que le code d'un site qui le propose contient forcément. */
const ACCORDS = {
  partenaires: { route: '/api/consents/partners', site: /consents\/partners|\bpartnerConsents\b/ },
  professionnels: { route: '/api/consents/professionals', site: /consents\/professionals|\bprofessionalConsents\b/ },
  // Montré par l'admin, pas par le site : choisir à quel partenaire transmettre, et la liste des partenaires
  transmission: { route: '/api/admin/partners', admin: /\/api\/admin\/partners/ },
  invitations: { route: '/api/invitations/accept', site: /api\/invitations\/accept/ },
};
/** Retire les commentaires : une route citée dans une explication n'est pas une fonction du site. « image/* » n'en ouvre pas un. */
const sansCommentaires = (t) => t.replace(/(^|[\s{(,;=])\/\*[\s\S]*?\*\//g, '$1').replace(/(^|[\s{(,;])\/\/.*$/gm, '$1');
/** Code du site ou de l'admin, sans ses tests ni ses commentaires. */
function codeDe(quoi, dossier) {
  const src = path.join(dossier, 'src');
  if (!existsSync(src)) throw new Error(`Code ${quoi} introuvable (${src}) : impossible de savoir ce qu'il propose`);
  return readdirSync(src, { recursive: true })
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
    .map((f) => sansCommentaires(readFileSync(path.join(src, f), 'utf8')));
}
/** Pour chaque fonction : l'API l'a-t-elle (`api`), et l'écran qui la montre (`site`, vrai aussi pour un écran de l'admin) ? */
export function accordsNommes({ api, site, admin }) {
  const { paths } = JSON.parse(readFileSync(path.join(api, 'api.contrat.json'), 'utf8'));
  const code = { site: codeDe('du site', site), admin: codeDe('de l’admin', admin) };
  const montre = (a) => (a.admin ? code.admin.some((t) => a.admin.test(t)) : code.site.some((t) => a.site.test(t)));
  return Object.fromEntries(Object.entries(ACCORDS).map(([nom, a]) => [nom, { api: a.route in paths, site: montre(a) }]));
}
