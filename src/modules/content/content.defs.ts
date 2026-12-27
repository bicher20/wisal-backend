/** Types et constructeurs des déclarations du dictionnaire (partagés par content.registry.ts et content.registry.more.ts). */

/** `hidden` : option masquée par défaut (listes « hideable ») ; l'équipe peut la réafficher dans l'admin. */
export type ListItemDefault = { value: string; label: string; description?: string; hidden?: boolean };
export type Base = {
  key: string;
  group: GroupKey;
  label: string;
  help?: string;
  /** page où le texte est visible (lien « Voir sur le site ») */
  path?: string;
  /** faux : texte utilisé seulement par l'API (erreurs, PDF), non servi au site par /api/content/dictionary */
  public?: boolean;
  /** Vide au départ, exprès : le site n'affiche rien tant que l'équipe ne l'a pas remplie (équipe, partenaires, témoignages…). */
  optional?: boolean;
};
export type TextDef = Base & { kind: 'text'; default: string; max: number; multiline?: boolean; vars?: string[] };
export type ListDef = Base & {
  kind: 'list';
  mode: 'labels' | 'hideable' | 'free';
  withDescription?: boolean;
  default: ListItemDefault[];
  maxItems?: number;
  /** Listes libres : format imposé des valeurs (ex. montant en chiffres) et message d'aide. */
  valuePattern?: { regex: string; message: string };
};
export type ContentDef = TextDef | ListDef;

export const GROUPS = {
  navigation: 'Menus et navigation',
  footer: 'Pied de page',
  rubrics: 'Rubriques',
  statuses: 'Statuts',
  options: 'Listes d’options',
  account: 'Inscription et compte',
  payment: 'Paiement',
  pages: 'Textes des pages de rubrique',
  search: 'Pages de recherche et listes',
  empty: 'États vides (aucun résultat)',
  documents: 'Documents PDF (reçus, devis, bons)',
  errors: 'Messages d’erreur',
  espace: 'Espace personnel',
  notifications: 'Notifications',
  emails: 'E-mails (morceaux de phrases)',
  forms: 'Formulaires et filtres',
  cities: 'Pages ville',
  history: 'Historiques (suivi des projets et des commandes)',
  fiches: 'Fiches, panier et parcours du site',
  api: 'Messages et documents de l’API (confirmations, exports, reçus)',
} as const;
export type GroupKey = keyof typeof GROUPS;

export const fromRecord = (r: Record<string, string>): ListItemDefault[] => Object.entries(r).map(([value, label]) => ({ value, label }));
export const withHints = (r: Record<string, [string, string?]>): ListItemDefault[] =>
  Object.entries(r).map(([value, [label, description]]) => (description ? { value, label, description } : { value, label }));

export const text = (key: string, group: GroupKey, label: string, def: string, opts: Partial<Pick<TextDef, 'max' | 'multiline' | 'vars' | 'help' | 'path' | 'public' | 'optional'>> = {}): TextDef => ({
  kind: 'text',
  key,
  group,
  label,
  default: def,
  max: opts.max ?? 300,
  ...opts,
});
export const list = (key: string, group: GroupKey, label: string, mode: ListDef['mode'], def: ListItemDefault[], opts: Partial<Pick<ListDef, 'withDescription' | 'help' | 'path' | 'maxItems' | 'valuePattern' | 'public' | 'optional'>> = {}): ListDef => ({
  kind: 'list',
  key,
  group,
  label,
  mode,
  default: def,
  ...opts,
});

