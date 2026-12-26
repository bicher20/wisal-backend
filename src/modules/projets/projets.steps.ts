/**
 * États des étapes et prochaines actions d'un projet de cabinet : fonctions pures, calculées à chaque lecture, jamais stockées.
 * Rien n'est supposé : un état vient d'une marque du praticien, d'une demande réelle ou d'un élément gardé.
 */
import { STEPS, type ItemKind, type Kind, type Mark, type ProjectStatus, type Step } from './projets.constants.js';

export type StepState = 'todo' | 'active' | 'waiting' | 'answered' | 'done' | 'skipped';
export type LeadFact = {
  id: string;
  step: Step;
  type: string;
  /** Étape publique de la demande, comme dans « Mes demandes ». */
  status: string;
  closed: boolean;
  /** Demande d'aménagement ou de travaux : son identifiant, ses devis reçus, une proposition retenue. */
  requestId: string | null;
  quotes: number;
  chosen: boolean;
  /** L'équipe attend l'accord du client pour un partenaire. */
  consentAsked: boolean;
};
export type ItemFact = { kind: ItemKind; step: Step; available: boolean; href: string | null; orderStatus?: string | undefined; simulation?: { amountMad: number; months: number; mode: string } | undefined };
export type Facts = {
  id: string;
  kind: Kind;
  status: ProjectStatus;
  city: string | null;
  chairs: number | null;
  surfaceM2: number | null;
  budgetMad: number | null;
  marks: Partial<Record<Step, Mark | null>>;
  leads: LeadFact[];
  items: ItemFact[];
};
export type NextAction = { key: string; step: Step; href: string; vars: Record<string, string | number> };

const ORDER_OPEN = ['pending', 'confirmed', 'shipped'];
/** Une réponse attend le praticien : devis sans proposition retenue, ou offre envoyée par l'équipe. */
const answered = (l: LeadFact) => !l.closed && !l.chosen && (l.quotes > 0 || l.status === 'answered');
/** Céder son cabinet n'avance pas la recherche d'un local : la demande est montrée, sans changer l'état. */
const counts = (l: LeadFact) => l.type !== 'cession_cabinet';

function prepared(f: Facts): StepState {
  const size = f.surfaceM2 ?? f.chairs ?? f.budgetMad;
  if (f.city && size !== null) return 'done';
  return f.city || size !== null ? 'active' : 'todo';
}

function reached(f: Facts, step: Step): StepState {
  const mark = f.marks[step];
  if (mark) return mark;
  if (step === 'preparation') return prepared(f);
  const leads = f.leads.filter((l) => l.step === step && counts(l));
  const items = f.items.filter((i) => i.step === step);
  if (leads.some(answered)) return 'answered';
  if (leads.some((l) => !l.closed) || items.some((i) => ORDER_OPEN.includes(i.orderStatus ?? ''))) return 'waiting';
  return leads.length || items.length ? 'active' : 'todo';
}

export function stepStates(f: Facts): { key: Step; state: StepState }[] {
  const out = STEPS.map((key) => ({ key, state: reached(f, key) }));
  const opening = out.at(-1)!;
  if (opening.state === 'todo' && out.slice(0, -1).every((s) => s.state === 'done' || s.state === 'skipped')) opening.state = 'active';
  return out;
}

/** Étapes réglées, sur celles qui concernent le projet. */
export const progressOf = (steps: { state: StepState }[]) => ({ done: steps.filter((s) => s.state === 'done').length, total: steps.filter((s) => s.state !== 'skipped').length });

/** Page du projet dans l'espace personnel. */
export const projectPage = (id: string) => `/espace/projets/${id}`;
/** Page de suivi d'une demande. */
export const leadPage = (l: { id: string; requestId: string | null }) => (l.requestId ? `/espace/projets/demandes/${l.requestId}` : `/espace/demandes/${l.id}`);

/** Adresse d'une page du site avec les seules données du projet utiles à cette page ; jamais de donnée personnelle. */
function page(f: Facts, path: string, params: Record<string, string | number | null | undefined> = {}): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== '') q.set(k, String(v));
  q.set('projet', f.id);
  return `${path}?${q.toString()}`;
}

/** Ce qu'il reste à faire pour une étape sans démarche en cours. */
function toDo(f: Facts, step: Step, state: StepState): Omit<NextAction, 'step'> | null {
  const kept = f.items.filter((i) => i.step === step && i.available);
  const place = { ville: f.city, surface: f.surfaceM2 };
  switch (step) {
    case 'preparation':
      return { key: 'completer_projet', href: projectPage(f.id), vars: {} };
    case 'local': {
      const listings = kept.filter((i) => i.kind === 'listing').length;
      if (listings > 1) return { key: 'comparer_locaux', href: projectPage(f.id), vars: { total: listings } };
      return f.city ? { key: 'chercher_local', href: page(f, f.kind === 'takeover' ? '/transfer' : '/immo', { city: f.city }), vars: { ville: f.city } } : null;
    }
    case 'finance': {
      const s = kept.find((i) => i.simulation)?.simulation;
      return s
        ? { key: 'envoyer_dossier_financement', href: page(f, '/finance/demande', { type: s.mode, montant: s.amountMad, duree: s.months }), vars: {} }
        : { key: 'simuler_financement', href: page(f, '/finance', { montant: f.budgetMad }), vars: {} };
    }
    case 'design':
      return { key: 'decrire_amenagement', href: page(f, '/design/projet', place), vars: {} };
    case 'build':
      return { key: 'demander_devis_travaux', href: page(f, '/build/devis', place), vars: {} };
    case 'equip': {
      const product = kept.find((i) => i.kind === 'product' && i.href);
      return product ? { key: 'demander_devis_equipement', href: page(f, product.href!, { ville: f.city }), vars: {} } : { key: 'choisir_equipement', href: page(f, '/equip'), vars: {} };
    }
    case 'team':
      return kept.length ? null : { key: 'preparer_recrutement', href: page(f, '/espace/career/offres/nouvelle', { ville: f.city }), vars: {} };
    case 'opening':
      return state === 'active' ? { key: 'preparer_ouverture', href: projectPage(f.id), vars: {} } : null;
  }
}

/** Trois actions au plus : ce qui attend une réponse du praticien, puis les étapes à faire, dans l'ordre du projet. */
export function nextActions(f: Facts, steps = stepStates(f)): NextAction[] {
  if (f.status !== 'active') return [];
  const open = new Map(steps.filter((s) => s.state !== 'done' && s.state !== 'skipped').map((s) => [s.key, s.state]));
  const leads = f.leads.filter((l) => open.has(l.step) && !l.closed);
  const out: NextAction[] = [
    ...leads.filter((l) => l.requestId && l.quotes > 0 && !l.chosen).map((l) => ({ key: 'comparer_devis', step: l.step, href: leadPage(l), vars: { total: l.quotes } })),
    ...leads.filter((l) => l.consentAsked).map((l) => ({ key: 'repondre_accord', step: l.step, href: leadPage(l), vars: {} })),
  ];
  for (const [step, state] of open) {
    const action = state === 'todo' || state === 'active' ? toDo(f, step, state) : null;
    if (action) out.push({ ...action, step });
  }
  return out.slice(0, 3);
}
