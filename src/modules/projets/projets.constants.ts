/**
 * Projet de cabinet : étapes, types et rattachements (27/12/2026). SANS AUCUN IMPORT : lu aussi par le plan de marquage et les schémas.
 */
export const STEPS = ['preparation', 'local', 'finance', 'design', 'formalities', 'build', 'equip', 'team', 'opening'] as const;
export type Step = (typeof STEPS)[number];
export const KINDS = ['creation', 'takeover', 'extension', 'equipment'] as const;
export type Kind = (typeof KINDS)[number];
export const PROJECT_STATUSES = ['active', 'paused', 'completed', 'archived'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];
/** Ce que la personne dit d'une étape : en cours, bloquée, réglée, pas concernée. */
export const MARKS = ['in_progress', 'blocked', 'done', 'skipped'] as const;
export type Mark = (typeof MARKS)[number];
/** Motifs proposés pour une étape bloquée ; le texte libre reste facultatif. */
export const BLOCK_MOTIVES = ['answer', 'document', 'budget', 'decision', 'other'] as const;
export type BlockMotive = (typeof BLOCK_MOTIVES)[number];

/** Étapes utiles à chaque type de projet ; les autres naissent « pas concerné », et se réactivent. */
export const USEFUL: Record<Kind, readonly Step[]> = {
  creation: STEPS,
  takeover: STEPS,
  extension: ['preparation', 'finance', 'design', 'formalities', 'build', 'equip', 'opening'],
  // Démarches gardées partout : les écarter d'office reviendrait à dire qu'il n'y en a aucune
  equipment: ['preparation', 'finance', 'equip', 'formalities'],
};

/** Ordre conseillé des neuf étapes selon le type : reprise, démarches avant d'aménager ; matériel, après le choix. */
export const ORDER: Record<Kind, readonly Step[]> = {
  creation: STEPS,
  takeover: ['preparation', 'local', 'finance', 'formalities', 'design', 'build', 'equip', 'team', 'opening'],
  extension: STEPS,
  equipment: ['preparation', 'local', 'finance', 'design', 'build', 'equip', 'formalities', 'team', 'opening'],
};
/** Étapes utiles d'un type, dans son ordre : la définition que le site lit par `GET /api/cabinet-projects/model`. */
export const usefulSteps = (kind: Kind): Step[] => ORDER[kind].filter((s) => USEFUL[kind].includes(s));

/** Étape d'une demande, d'après sa rubrique. Rubrique absente : la demande ne se rattache pas à un projet. */
export const RUBRIC_STEP: Partial<Record<string, Step>> = { immo: 'local', transfer: 'local', finance: 'finance', design: 'design', build: 'build', equip: 'equip', supply: 'equip', career: 'team' };

export const REF_KINDS = ['listing', 'product', 'professional', 'order', 'job_offer'] as const;
export type RefKind = (typeof REF_KINDS)[number];
export type ItemKind = RefKind | 'simulation';
/** Étapes possibles d'un élément ; la première est celle par défaut (professionnel : selon sa fiche). */
export const ITEM_STEPS: Record<ItemKind, readonly Step[]> = { listing: ['local'], product: ['equip'], professional: ['design', 'build'], order: ['equip'], job_offer: ['team'], simulation: ['finance'] };

export const MAX_OPEN_PROJECTS = 10;
export const MAX_ITEMS = 200;
