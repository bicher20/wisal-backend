/**
 * Registre des schémas de la taxonomie : rubrique, profondeur, règles et colonnes des contenus qui portent les codes
 * (compteurs d'usage et réaffectation lors d'une fusion). SQL fixe : jamais construit depuis une entrée.
 */
import { CONTRACT_TYPES, CAMPUS_EVENT_KINDS, PROFESSIONS } from '../career/career.schema.js';
import { THEMES } from '../academy/academy.schema.js';
import { IMMO_CATEGORIES, IMMO_TRANSACTIONS } from '../immo/immo.schema.js';
import { PRACTICE_TYPES, TRANSFER_TRANSACTIONS } from '../transfer/transfer.schema.js';
import { BUILD_TRADES, DESIGN_SERVICES } from '../designbuild/designbuild.schema.js';
import { FINANCE_OBJECTS } from '../finance/finance.schema.js';
import { WORK_CATEGORIES, WORK_TYPES } from '../lab/lab.constants.js';

/** Où un code est enregistré. `where` : filtre SQL fixe sur la table. */
export type Usage =
  | { kind: 'text'; table: string; column: string; where?: string; label: string }
  | { kind: 'text_array'; table: string; column: string; where?: string; label: string }
  | { kind: 'jsonb_array'; table: string; column: string; where?: string; label: string }
  | { kind: 'jsonb_key'; table: string; column: string; key: string; where?: string; label: string }
  | { kind: 'jsonb_key_array'; table: string; column: string; key: string; where?: string; label: string }
  /** La colonne porte l'identifiant (uuid) du terme, pas son code (catalogues Équipement, Fournitures, Actualités). */
  | { kind: 'uuid'; table: string; column: string; where?: string; label: string };

/** Champ propre à un schéma, enregistré dans `taxonomy_terms.extra` (ex. coefficient de prix). */
export type ExtraField = { key: string; label: string; type: 'number'; min: number; max: number; step?: number; help?: string };

export type SchemeDef = {
  rubric: string;
  label: string;
  /** 1 : liste simple ; 2 : catégorie → sous-catégorie. */
  depth: 1 | 2;
  /** L'équipe peut-elle ajouter des valeurs (sinon : renommer, réordonner, archiver). */
  allowCreate: boolean;
  /** Codes portant une règle métier. `'*'` : tous. */
  locked: string[] | '*';
  usages: Usage[];
  /** Valeurs historiques (graine de la migration et repli du cache). */
  legacy: { code: string; label: string; parent?: string }[];
  /** Champs supplémentaires modifiables dans l'admin. */
  fields?: ExtraField[];
  /** Étiquettes de cache du site à revalider après une modification (en plus de `taxonomy`). */
  siteTags?: string[];
};

const flat = (o: Record<string, string>) => Object.entries(o).map(([code, label]) => ({ code, label }));
const savedSearch = (rubric: string, key: string): Usage => ({ kind: 'jsonb_key', table: 'saved_searches', column: 'filters', key, where: `rubric = '${rubric}'`, label: 'Alertes' });

export const SCHEMES: Record<string, SchemeDef> = {
  'career.profession': {
    rubric: 'career',
    label: 'Métiers',
    depth: 1,
    allowCreate: true,
    locked: [],
    usages: [
      { kind: 'text', table: 'listings', column: 'category', where: `rubric = 'career'`, label: 'Offres' },
      { kind: 'text', table: 'candidate_profiles', column: 'profession', label: 'Profils candidats' },
      savedSearch('career', 'category'),
    ],
    legacy: flat(PROFESSIONS),
  },
  'career.contract': {
    rubric: 'career',
    label: 'Types de contrat',
    depth: 1,
    allowCreate: true,
    locked: ['internship'],
    usages: [
      { kind: 'text', table: 'listings', column: 'transaction', where: `rubric = 'career'`, label: 'Offres' },
      { kind: 'jsonb_array', table: 'candidate_profiles', column: 'contract_types', label: 'Profils candidats' },
      savedSearch('career', 'transaction'),
    ],
    legacy: flat(CONTRACT_TYPES),
  },
  'campus.event_kind': {
    rubric: 'campus',
    label: "Types d'événements Campus",
    depth: 1,
    allowCreate: true,
    locked: [],
    usages: [{ kind: 'text', table: 'campus_events', column: 'kind', label: 'Événements' }],
    legacy: flat(CAMPUS_EVENT_KINDS),
  },
  'academy.theme': {
    rubric: 'academy',
    label: 'Thèmes de formation',
    depth: 1,
    allowCreate: true,
    locked: [],
    usages: [{ kind: 'text', table: 'academy_courses', column: 'theme', label: 'Formations' }],
    legacy: flat(THEMES),
  },
  'immo.category': {
    rubric: 'immo',
    label: 'Types de biens',
    depth: 1,
    allowCreate: true,
    locked: [],
    usages: [{ kind: 'text', table: 'listings', column: 'category', where: `rubric = 'immo'`, label: 'Annonces' }, savedSearch('immo', 'category')],
    legacy: flat(IMMO_CATEGORIES),
  },
  'immo.transaction': {
    rubric: 'immo',
    label: "Types d'annonce (vente, location…)",
    depth: 1,
    allowCreate: false,
    locked: '*',
    usages: [{ kind: 'text', table: 'listings', column: 'transaction', where: `rubric = 'immo'`, label: 'Annonces' }, savedSearch('immo', 'transaction')],
    legacy: flat(IMMO_TRANSACTIONS),
  },
  'transfer.practice': {
    rubric: 'transfer',
    label: "Types d'activité cédée",
    depth: 1,
    allowCreate: true,
    locked: [],
    usages: [{ kind: 'text', table: 'listings', column: 'category', where: `rubric = 'transfer'`, label: 'Annonces' }, savedSearch('transfer', 'category')],
    legacy: flat(PRACTICE_TYPES),
  },
  'transfer.transaction': {
    rubric: 'transfer',
    label: 'Types de cession',
    depth: 1,
    allowCreate: false,
    locked: '*',
    usages: [{ kind: 'text', table: 'listings', column: 'transaction', where: `rubric = 'transfer'`, label: 'Annonces' }, savedSearch('transfer', 'transaction')],
    legacy: flat(TRANSFER_TRANSACTIONS),
  },
  'design.service': {
    rubric: 'design',
    label: "Prestations d'aménagement",
    depth: 1,
    allowCreate: true,
    locked: [],
    usages: [
      { kind: 'text_array', table: 'pro_profiles', column: 'services', where: `'design' = any(rubrics)`, label: 'Professionnels' },
      { kind: 'jsonb_key_array', table: 'project_requests', column: 'details', key: 'services', where: `rubric = 'design'`, label: 'Demandes de projet' },
    ],
    legacy: flat(DESIGN_SERVICES),
  },
  'build.trade': {
    rubric: 'build',
    label: 'Corps de métier (travaux)',
    depth: 1,
    allowCreate: true,
    locked: [],
    usages: [
      { kind: 'text_array', table: 'pro_profiles', column: 'services', where: `'build' = any(rubrics)`, label: 'Professionnels' },
      { kind: 'jsonb_key_array', table: 'project_requests', column: 'details', key: 'trades', where: `rubric = 'build'`, label: 'Demandes de projet' },
    ],
    legacy: flat(BUILD_TRADES),
  },
  'finance.object': {
    rubric: 'finance',
    label: 'Objets de financement',
    depth: 1,
    allowCreate: true,
    locked: [],
    usages: [{ kind: 'jsonb_key', table: 'leads', column: 'data', key: 'object', where: `rubric = 'finance'`, label: 'Demandes de financement' }],
    legacy: flat(FINANCE_OBJECTS),
  },
  'lab.work': {
    rubric: 'lab',
    label: 'Types de travaux (catégorie → type)',
    depth: 2,
    // Chaque type porte une règle (dents à sélectionner) : pas d'ajout sans développement
    allowCreate: false,
    locked: '*',
    usages: [
      { kind: 'text', table: 'lab_orders', column: 'work_type', label: 'Bons de travail' },
      { kind: 'text_array', table: 'lab_profiles', column: 'work_types', label: 'Laboratoires' },
    ],
    legacy: [...flat(WORK_CATEGORIES), ...Object.entries(WORK_TYPES).map(([code, w]) => ({ code, label: w.label, parent: w.category }))],
  },
  // #50 (19/12/2026) : anciennes tables dédiées fusionnées dans la taxonomie, identifiants et adresses conservés
  'equip.category': {
    rubric: 'equip',
    label: 'Équipement : catégories du catalogue',
    depth: 2,
    allowCreate: true,
    locked: [],
    usages: [{ kind: 'uuid', table: 'products', column: 'category_id', label: 'Produits' }],
    legacy: [],
    siteTags: ['equip-products', 'equip-meta'],
    fields: [{ key: 'coefficient', label: 'Coefficient de prix', type: 'number', min: 0.1, max: 10, step: 0.01, help: 'Prix affiché = prix de base × coefficient (produit, sinon catégorie, sinon sous-catégorie parente, sinon réglage global). Vide = hérité.' }],
  },
  'supply.category': {
    rubric: 'supply',
    label: 'Fournitures : catégories du catalogue',
    depth: 2,
    allowCreate: true,
    locked: [],
    usages: [{ kind: 'uuid', table: 'supply_products', column: 'category_id', label: 'Produits' }],
    legacy: [],
    siteTags: ['supply-meta', 'supply-products'],
  },
  'media.category': {
    rubric: 'media',
    label: 'Actualités : rubriques éditoriales',
    depth: 1,
    allowCreate: true,
    locked: [],
    usages: [{ kind: 'uuid', table: 'media_article_meta', column: 'category_id', label: 'Articles et guides' }],
    legacy: [],
    siteTags: ['media-categories', 'media-articles'],
  },
};

export const SCHEME_KEYS = Object.keys(SCHEMES) as [string, ...string[]];

/** Plus aucune table de catégories dédiée depuis #50 (19/12/2026) : tout est dans la taxonomie. */
export const DEDICATED_CATEGORY_TABLES: { rubric: string; label: string; adminPath: string }[] = [];

export const isLockedCode = (def: SchemeDef, code: string) => def.locked === '*' || def.locked.includes(code);

/** Icônes autorisées (Phosphor) : liste fermée pour que l'admin ne puisse rien injecter. */
export const ICONS = [
  'Tooth', 'Stethoscope', 'FirstAid', 'Syringe', 'Briefcase', 'GraduationCap', 'Student', 'BookOpen', 'Buildings', 'House', 'Storefront', 'Wrench',
  'Hammer', 'PaintRoller', 'Ruler', 'Armchair', 'Package', 'Flask', 'Cube', 'Scan', 'Monitor', 'Money', 'Bank', 'ChartLine', 'Users', 'UserCircle',
  'Calendar', 'MapPin', 'Lightning', 'ShieldCheck', 'Sparkle', 'Heart', 'Baby', 'Smiley', 'Microscope', 'Lightbulb',
] as const;
