/**
 * Référentiels de Wisal Lab (types de travaux, matériaux, teintes, dents).
 * Inspirés des bons de travail des grands laboratoires et plateformes (Glidewell, 3Shape Communicate…) : voir docs/rubriques/lab.md.
 */

export const WORK_CATEGORIES = {
  fixed: 'Prothèse fixe',
  removable: 'Prothèse amovible',
  ortho: 'Orthodontie et gouttières',
  digital: 'Numérique (CFAO)',
  appliances: 'Appareils et gouttières de protection',
} as const;
export type WorkCategory = keyof typeof WORK_CATEGORIES;

/** Types de travaux proposés au lancement. `teeth` : sélection de dents requise ; `arch` : arcade entière. */
export const WORK_TYPES: Record<string, { label: string; category: WorkCategory; teeth: 'required' | 'optional' | 'none' }> = {
  couronne: { label: 'Couronne', category: 'fixed', teeth: 'required' },
  bridge: { label: 'Bridge', category: 'fixed', teeth: 'required' },
  inlay_onlay: { label: 'Inlay / onlay', category: 'fixed', teeth: 'required' },
  facette: { label: 'Facette', category: 'fixed', teeth: 'required' },
  couronne_implant: { label: 'Couronne sur implant', category: 'fixed', teeth: 'required' },
  pilier_personnalise: { label: 'Pilier implantaire personnalisé', category: 'fixed', teeth: 'required' },
  provisoire: { label: 'Provisoire', category: 'fixed', teeth: 'required' },
  inlay_core: { label: 'Inlay-core / faux moignon', category: 'fixed', teeth: 'required' },
  complete: { label: 'Prothèse complète', category: 'removable', teeth: 'optional' },
  partielle_metallique: { label: 'Partielle métallique (stellite)', category: 'removable', teeth: 'required' },
  partielle_flexible: { label: 'Partielle flexible', category: 'removable', teeth: 'required' },
  partielle_resine: { label: 'Partielle résine', category: 'removable', teeth: 'required' },
  prothese_implant: { label: 'Prothèse amovible sur implants', category: 'removable', teeth: 'optional' },
  reparation: { label: 'Réparation / adjonction / rebasage', category: 'removable', teeth: 'optional' },
  gouttieres_alignement: { label: 'Gouttières d’alignement', category: 'ortho', teeth: 'none' },
  contention: { label: 'Contention (fixe ou amovible)', category: 'ortho', teeth: 'optional' },
  appareil_amovible: { label: 'Appareil orthodontique amovible', category: 'ortho', teeth: 'none' },
  guide_chirurgical: { label: 'Guide chirurgical implantaire', category: 'digital', teeth: 'optional' },
  modele_imprime: { label: 'Modèle imprimé 3D', category: 'digital', teeth: 'none' },
  conception_cao: { label: 'Conception CAO seule (fichier)', category: 'digital', teeth: 'optional' },
  wax_up: { label: 'Wax-up / projet esthétique numérique', category: 'digital', teeth: 'optional' },
  gouttiere_occlusale: { label: 'Gouttière occlusale (bruxisme)', category: 'appliances', teeth: 'none' },
  gouttiere_blanchiment: { label: 'Gouttière de blanchiment', category: 'appliances', teeth: 'none' },
  protege_dents: { label: 'Protège-dents sportif', category: 'appliances', teeth: 'none' },
  orthese_ronflement: { label: 'Orthèse d’avancée mandibulaire', category: 'appliances', teeth: 'none' },
};

export const MATERIALS: Record<string, string> = {
  zircone: 'Zircone',
  zircone_multicouche: 'Zircone multicouche',
  disilicate_lithium: 'Disilicate de lithium (type e.max)',
  ceramo_metallique: 'Céramo-métallique',
  ceramique_feldspathique: 'Céramique feldspathique',
  metal_precieux: 'Alliage précieux',
  cobalt_chrome: 'Cobalt-chrome',
  titane: 'Titane',
  pmma: 'PMMA',
  composite: 'Composite',
  resine_acrylique: 'Résine acrylique',
  resine_imprimee: 'Résine imprimée 3D',
  nylon_flexible: 'Nylon flexible',
  peek: 'PEEK',
  autre: 'Autre (préciser dans les notes)',
};

export const SHADE_SYSTEMS = {
  vita_classical: { label: 'VITA classical', values: ['A1', 'A2', 'A3', 'A3.5', 'A4', 'B1', 'B2', 'B3', 'B4', 'C1', 'C2', 'C3', 'C4', 'D2', 'D3', 'D4'] },
  vita_3d_master: {
    label: 'VITA 3D-Master',
    values: ['0M1', '0M2', '0M3', '1M1', '1M2', '2L1.5', '2L2.5', '2M1', '2M2', '2M3', '2R1.5', '2R2.5', '3L1.5', '3L2.5', '3M1', '3M2', '3M3', '3R1.5', '3R2.5', '4L1.5', '4L2.5', '4M1', '4M2', '4M3', '4R1.5', '4R2.5', '5M1', '5M2', '5M3'],
  },
} as const;
export type ShadeSystem = keyof typeof SHADE_SYSTEMS;

/** Numérotation FDI : dents permanentes (11-48) et temporaires (51-85). */
export const PERMANENT_TEETH = [11, 12, 13, 14, 15, 16, 17, 18, 21, 22, 23, 24, 25, 26, 27, 28, 31, 32, 33, 34, 35, 36, 37, 38, 41, 42, 43, 44, 45, 46, 47, 48];
export const DECIDUOUS_TEETH = [51, 52, 53, 54, 55, 61, 62, 63, 64, 65, 71, 72, 73, 74, 75, 81, 82, 83, 84, 85];
export const ALL_TEETH = new Set([...PERMANENT_TEETH, ...DECIDUOUS_TEETH]);

export const ORDER_STATUSES = {
  sent: 'Envoyé',
  received: 'Reçu par le laboratoire',
  in_production: 'En fabrication',
  try_in: 'Essayage',
  shipped: 'Expédié',
  delivered: 'Livré',
  cancelled: 'Annulé',
} as const;
export type OrderStatus = keyof typeof ORDER_STATUSES;

/** Transitions autorisées pour le laboratoire (l'essayage peut revenir en fabrication). */
export const LAB_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  sent: ['received', 'cancelled'],
  received: ['in_production', 'cancelled'],
  in_production: ['try_in', 'shipped', 'cancelled'],
  try_in: ['in_production', 'shipped'],
  shipped: ['delivered'],
  delivered: [],
  cancelled: [],
};
/** Le praticien peut annuler tant que le laboratoire n'a pas commencé la fabrication. */
export const DENTIST_CANCELLABLE: OrderStatus[] = ['sent', 'received'];

export const MOROCCAN_CITIES = ['Casablanca', 'Rabat', 'Marrakech', 'Tanger', 'Fès', 'Agadir', 'Meknès', 'Oujda', 'Kénitra', 'Tétouan', 'Salé', 'Témara', 'Mohammédia', 'El Jadida', 'Béni Mellal', 'Nador', 'Safi', 'Laâyoune'];

/** Pièces jointes : empreintes optiques 3D (STL/PLY), photos, PDF. 50 Mo par fichier (une arcade STL fait typiquement 5 à 40 Mo). */
export const LAB_MAX_FILE_BYTES = 50 * 1024 * 1024;
export const LAB_MAX_FILES_PER_ORDER = 15;
