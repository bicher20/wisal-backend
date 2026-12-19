/**
 * Pages catégories (#51, 19/12/2026) : phrases générées des pages /immo/type/…, /career/metier/…, /equip/categorie/…,
 * /academy/theme/… (groupe « Pages de recherche et listes »). Variables : {categorie} (nom de la catégorie, modifiable
 * dans l'écran « Catégories »), {nombre} (contenus publiés). Le titre et la description SEO d'une catégorie précise se
 * règlent sur la catégorie elle-même (écran « Catégories ») ; ces modèles servent quand ils sont vides.
 */
import { text, type ContentDef } from './content.defs.js';

const S = 'search' as const;
type Rubric = 'immo' | 'career' | 'equip' | 'academy';
const NAMES: Record<Rubric, string> = { immo: 'Immobilier', career: 'Emploi', equip: 'Équipement', academy: 'Formation' };
const PATHS: Record<Rubric, string> = { immo: '/immo/type/plateau-medical', career: '/career/metier/chirurgien-dentiste', equip: '/equip/categorie/radiologie', academy: '/academy/theme/implantologie' };

/** Textes par défaut (repris tels quels par le site en repli). */
export const CATEGORY_PAGE_TEXTS: Record<Rubric, { titre: string; aucune: string; une: string; plusieurs: string; seo: string }> = {
  immo: {
    titre: '{categorie} pour cabinet dentaire',
    aucune: 'Aucune annonce « {categorie} » n’est publiée pour le moment. Créez une alerte pour être prévenu de la prochaine.',
    une: 'Wisal.ma compte actuellement 1 annonce « {categorie} ». Chaque annonce est relue par l’équipe Wisal avant publication.',
    plusieurs: 'Wisal.ma compte actuellement {nombre} annonces « {categorie} ». Chaque annonce est relue par l’équipe Wisal avant publication.',
    seo: '{categorie} pour cabinet dentaire au Maroc : location, vente, cession de bail et partage de cabinet. Annonces vérifiées par Wisal.ma.',
  },
  career: {
    titre: 'Offres d’emploi : {categorie}',
    aucune: 'Aucune offre « {categorie} » n’est publiée pour le moment. Créez une alerte pour être prévenu de la prochaine.',
    une: 'Wisal.ma compte actuellement 1 offre d’emploi « {categorie} ». Chaque offre est relue par l’équipe Wisal avant publication.',
    plusieurs: 'Wisal.ma compte actuellement {nombre} offres d’emploi « {categorie} ». Chaque offre est relue par l’équipe Wisal avant publication.',
    seo: 'Offres d’emploi {categorie} dans les cabinets dentaires au Maroc : CDI, CDD, remplacements, stages. Candidature en ligne sur Wisal.ma.',
  },
  equip: {
    titre: '{categorie} : matériel dentaire',
    aucune: 'Aucun produit « {categorie} » n’est en ligne pour le moment. Demandez un devis : l’équipe Wisal vous répond.',
    une: '1 produit « {categorie} » neuf, de démonstration ou d’occasion vérifiée, sur devis ou à prix affiché.',
    plusieurs: '{nombre} produits « {categorie} » neufs, de démonstration ou d’occasion vérifiée, sur devis ou à prix affiché.',
    seo: '{categorie} pour cabinet dentaire : matériel neuf, de démonstration ou d’occasion vérifiée, devis gratuit sur Wisal.ma.',
  },
  academy: {
    titre: 'Formations : {categorie}',
    aucune: 'Aucune formation « {categorie} » n’est publiée pour le moment. Créez une alerte pour être prévenu de la prochaine.',
    une: '1 formation « {categorie} » pour les professionnels du dentaire, en présentiel ou en ligne.',
    plusieurs: '{nombre} formations « {categorie} » pour les professionnels du dentaire, en présentiel ou en ligne.',
    seo: 'Formations {categorie} pour chirurgiens-dentistes, assistant(e)s et prothésistes au Maroc : présentiel, en ligne, e-learning.',
  },
};

export const CATEGORY_PAGE_DEFS: ContentDef[] = [
  ...(Object.keys(CATEGORY_PAGE_TEXTS) as Rubric[]).flatMap((r) => {
    const d = CATEGORY_PAGE_TEXTS[r];
    const o = (vars: string[]) => ({ max: 300, vars, path: PATHS[r] });
    return [
      text(`categorie.${r}.titre`, S, `Page catégorie ${NAMES[r]} : titre (h1)`, d.titre, { max: 120, vars: ['categorie'], path: PATHS[r] }),
      text(`categorie.${r}.phrase_aucune`, S, `Page catégorie ${NAMES[r]} : phrase (aucun contenu)`, d.aucune, o(['categorie'])),
      text(`categorie.${r}.phrase_une`, S, `Page catégorie ${NAMES[r]} : phrase (un contenu)`, d.une, o(['categorie'])),
      text(`categorie.${r}.phrase_plusieurs`, S, `Page catégorie ${NAMES[r]} : phrase (plusieurs contenus)`, d.plusieurs, o(['categorie', 'nombre'])),
      text(`categorie.${r}.seo_description`, S, `Page catégorie ${NAMES[r]} : description SEO par défaut`, d.seo, { max: 170, vars: ['categorie'], path: PATHS[r] }),
    ];
  }),
  text('categorie.autres', S, 'Pages catégories : titre de la liste des autres catégories', 'Autres catégories', { max: 80, path: '/immo/type/plateau-medical' }),
  text('categorie.affiner', S, 'Pages catégories : lien vers la recherche avec filtres', 'Affiner la recherche', { max: 80, path: '/immo/type/plateau-medical' }),
];
