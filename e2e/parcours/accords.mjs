// Accords par partenaire ou professionnel nommé (A06-1), invitations dans une structure (A07-7) : l'API et le site (ou
// l'admin) les
// ont-ils ? Lu dans leurs fichiers, jamais déduit d'une erreur : une panne de l'accord nommé fait donc échouer les parcours 2 et 11. Seul cas toléré : API à jour, site pas encore.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Pour chaque fonction : sa route dans le contrat de l'API, et ce que le code d'un site qui la propose contient forcément.
 * `exige: true`, une fois la fonction dans les main : elle est jouée et obligatoire, quoi que contienne le code. Un commit par application.
 */
export const FONCTIONS = {
  // ---- Site des accords
  partenaires: {
    exige: true,
    route: '/api/consents/partners',
    site: /consents\/partners|\bpartnerConsents\b/,
  },
  professionnels: {
    exige: true,
    route: '/api/consents/professionals',
    site: /consents\/professionals|\bprofessionalConsents\b/,
  },
  invitations: {
    exige: true,
    route: '/api/invitations/accept',
    site: /api\/invitations\/accept/,
  },
  // ---- Projet de cabinet (27/12/2026)
  projets: {
    exige: true,
    route: '/api/cabinet-projects',
    site: /\/api\/cabinet-projects/,
  },
  // ---- Étape « en cours » ou « bloquée », dite par la personne
  etats: {
    exige: false,
    route: '/api/cabinet-projects/model',
    site: /\bblockMotive\b/,
  },
  // ---- Proposition retenue par le client : sur le site, puis lue par l'équipe dans la fiche du CRM
  choix: {
    exige: true,
    route: '/api/projects/mine/{id}/choose',
    site: /\/api\/projects\/mine\/\$\{\w+\}\/choose/,
  },
  choixEquipe: {
    exige: true,
    route: '/api/projects/mine/{id}/choose',
    admin: /Retenue par le client/,
  },
  // ---- Admin des accords : choisir à quel partenaire transmettre, et la liste des partenaires
  transmission: {
    exige: true,
    route: '/api/admin/partners',
    admin: /\/api\/admin\/partners/,
  },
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
export function accordsNommes({ api, site, admin }, fonctions = FONCTIONS) {
  const { paths } = JSON.parse(readFileSync(path.join(api, 'api.contrat.json'), 'utf8'));
  const code = { site: codeDe('du site', site), admin: codeDe('de l’admin', admin) };
  const montre = (a) => (a.admin ? code.admin.some((t) => a.admin.test(t)) : code.site.some((t) => a.site.test(t)));
  return Object.fromEntries(Object.entries(fonctions).map(([nom, a]) => [nom, a.exige ? { api: true, site: true, exige: true } : { api: a.route in paths, site: montre(a) }]));
}
