/**
 * États des étapes et prochaines actions d'un projet de cabinet : fonctions pures, calculées à chaque lecture, jamais stockées.
 * Rien n'est supposé : un état vient d'une marque du praticien, d'une demande réelle ou d'un élément gardé.
 */
import { ORDER, type BlockMotive, type ItemKind, type Kind, type Mark, type ProjectStatus, type Step } from './projets.constants.js';

export type StepState = 'todo' | 'active' | 'waiting' | 'answered' | 'blocked' | 'done' | 'skipped';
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
  /** Proposition retenue ou chantier commencé : rien n'est attendu, le travail avance. */
  inProgress: boolean;
  /** Close et menée à bien, par opposition à annulée ou sans suite. */
  succeeded: boolean;
  /** L'équipe attend l'accord du client pour un partenaire. */
  consentAsked: boolean;
  createdAt?: Date;
  /** Dernière réponse reçue (devis, offre de l'équipe) et dernière demande d'accord : comparées à la date des marques. */
  answeredAt?: Date | null;
  consentAskedAt?: Date | null;
  /** Dossier de financement : pièces demandées par ce module pour cette situation, et nombre de pièces déposées. */
  expected?: readonly string[];
  sent?: number;
};
export type ItemFact = { kind: ItemKind; step: Step; available: boolean; href: string | null; orderStatus?: string | undefined; orderedAt?: Date | undefined; simulation?: { amountMad: number; months: number; mode: string } | undefined };
export type Facts = {
  id: string;
  kind: Kind;
  status: ProjectStatus;
  city: string | null;
  chairs: number | null;
  surfaceM2: number | null;
  budgetMad: number | null;
  marks: Partial<Record<Step, Mark | null>>;
  /** Date des marques et motif d'un blocage. Sans date, une marque tient toujours. */
  marked?: Partial<Record<Step, { at: Date | null; motive?: BlockMotive | null }>>;
  leads: LeadFact[];
  items: ItemFact[];
  /** Points publiés de l'étape « Démarches et autorisations » qui s'appliquent à ce projet. */
  formalities?: number;
};
/**
 * `reason` : clé de la raison (`projet.action_raison.<clé>`), choisie sur des faits. `since` : date du fait. `prepare` : pièces réellement
 * demandées par le module concerné, absentes s'il n'en demande pas.
 */
export type NextAction = { key: string; step: Step; href: string; vars: Record<string, string | number>; reason: string; since?: Date; prepare?: readonly string[] };
type Move = Omit<NextAction, 'step' | 'reason'> & { reason?: string };

const ORDER_OPEN = ['pending', 'confirmed', 'shipped'];
/** Une réponse attend le praticien : devis sans proposition retenue ni chantier commencé, ou offre envoyée par l'équipe. */
const answered = (l: LeadFact) => !l.closed && !l.inProgress && (l.quotes > 0 || l.status === 'answered');
/** Céder son cabinet n'avance pas la recherche d'un local : la demande est montrée, sans changer l'état. */
const counts = (l: LeadFact) => l.type !== 'cession_cabinet';

function prepared(f: Facts): StepState {
  const size = f.surfaceM2 ?? f.chairs ?? f.budgetMad;
  if (f.city && size !== null) return 'done';
  return f.city || size !== null ? 'active' : 'todo';
}

const leadsOn = (f: Facts, step: Step) => f.leads.filter((l) => l.step === step && counts(l));

/**
 * Priorité entre ce que dit la personne et ce que disent ses demandes : le plus récent des deux. Une réponse ou une demande d'accord arrivée
 * après la marque passe devant, même devant « réglé » ou « pas concerné ». Un blocage tombe aussi quand une demande part ensuite.
 */
function overtaken(f: Facts, step: Step): boolean {
  const at = f.marks[step] && f.marked?.[step]?.at;
  if (!at) return false;
  const after = (d: Date | null | undefined) => !!d && d > at;
  return leadsOn(f, step).some((l) => !l.closed && ((answered(l) && after(l.answeredAt)) || (l.consentAsked && after(l.consentAskedAt)) || (f.marks[step] === 'blocked' && after(l.createdAt))));
}

function reached(f: Facts, step: Step): StepState {
  const mark = overtaken(f, step) ? null : f.marks[step];
  if (mark && mark !== 'in_progress') return mark;
  const state = observed(f, step);
  // « En cours » ne dit pas plus que les demandes : leur état, plus précis, reste montré
  return mark && state === 'todo' ? 'active' : state;
}

function observed(f: Facts, step: Step): StepState {
  if (step === 'preparation') return prepared(f);
  const leads = leadsOn(f, step);
  const items = f.items.filter((i) => i.step === step);
  if (leads.some(answered)) return 'answered';
  if (leads.some((l) => !l.closed) || items.some((i) => ORDER_OPEN.includes(i.orderStatus ?? ''))) return 'waiting';
  return leads.length || items.length ? 'active' : 'todo';
}

/** Étape en attente où rien n'est à répondre : propositions retenues, chantiers ou commandes en route. « En cours », pas « réponse attendue ». */
function underway(f: Facts, step: Step): boolean {
  return leadsOn(f, step).every((l) => l.closed || l.inProgress);
}

/** `reply` : étape bloquée, mais une réponse déjà reçue attend aussi. `outdated` : la marque enregistrée ne compte plus, un fait plus récent l'a dépassée. */
export type StepView = { key: Step; state: StepState; inProgress?: true; reply?: true; outdated?: true };
export function stepStates(f: Facts): StepView[] {
  const out = ORDER[f.kind].map((key): StepView => {
    const state = reached(f, key);
    return {
      key,
      state,
      ...(state === 'waiting' && underway(f, key) ? { inProgress: true as const } : {}),
      ...(state === 'blocked' && leadsOn(f, key).some(answered) ? { reply: true as const } : {}),
      ...(overtaken(f, key) ? { outdated: true as const } : {}),
    };
  });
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

/**
 * Étape sans démarche en cours. Une demande menée à bien, ou une commande livrée : il reste à la dire réglée. Une demande close sans suite, ou
 * une commande annulée : la démarche se propose de nouveau, sans prétendre que rien n'a été envoyé.
 */
function toDo(f: Facts, step: Step, state: StepState): Move | null {
  const past = f.leads.filter((l) => l.step === step && counts(l));
  const orders = f.items.filter((i) => i.step === step && i.kind === 'order');
  if (past.some((l) => l.succeeded) || orders.some((o) => o.orderStatus === 'delivered')) return { key: 'marquer_etape_reglee', href: projectPage(f.id), vars: {} };
  const action = firstMove(f, step, state);
  return action && action.key !== 'comparer_locaux' && (past.length || orders.length) ? { ...action, key: 'relancer_demande', vars: {} } : action;
}

function firstMove(f: Facts, step: Step, state: StepState): Move | null {
  const kept = f.items.filter((i) => i.step === step && i.available);
  const place = { ville: f.city, surface: f.surfaceM2 };
  switch (step) {
    case 'preparation':
      return { key: 'completer_projet', href: projectPage(f.id), vars: {} };
    case 'local': {
      const listings = kept.filter((i) => i.kind === 'listing').length;
      if (listings) return { key: 'comparer_locaux', href: projectPage(f.id), vars: { total: listings } };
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
    case 'formalities':
      return { key: 'suivre_demarches', href: projectPage(f.id), vars: f.formalities ? { total: f.formalities } : {}, reason: f.formalities ? 'suivre_demarches' : 'demarches_en_validation' };
    case 'build':
      return { key: 'demander_devis_travaux', href: page(f, '/build/devis', place), vars: {} };
    case 'equip': {
      const product = kept.find((i) => i.kind === 'product' && i.href);
      return product ? { key: 'demander_devis_equipement', href: page(f, product.href!, { ville: f.city }), vars: {} } : { key: 'choisir_equipement', href: page(f, '/equip'), vars: {} };
    }
    case 'team':
      // Une offre existe déjà, même en brouillon ou expirée : elle se suit dans « Mes offres »
      return f.items.some((i) => i.kind === 'job_offer') ? null : { key: 'preparer_recrutement', href: page(f, '/espace/career/offres/nouvelle', { ville: f.city }), vars: {} };
    case 'opening':
      return state === 'active' ? { key: 'preparer_ouverture', href: projectPage(f.id), vars: {} } : null;
  }
}

/** Raisons « rien pour l'instant » : fausses dès que l'étape est commencée. */
const NOTHING_YET = ['chercher_local', 'decrire_amenagement', 'demander_devis_travaux', 'choisir_equipement'];

/** Clé de la raison, choisie sur les faits : une seule chose, un cabinet à reprendre, une étape déjà commencée. */
function reasonOf(f: Facts, m: Move, state: StepState): string {
  if (m.reason) return m.reason;
  if (state === 'active' && NOTHING_YET.includes(m.key)) return 'commencee';
  if (m.vars.total === 1) return `${m.key}_un`;
  return m.key === 'chercher_local' && f.kind === 'takeover' ? 'chercher_local_reprise' : m.key;
}

/** Dossier de financement ouvert, sans aucune pièce : elles ne se nomment pas, donc rien n'est dit « manquant » dès qu'il y en a une. */
const withoutPieces = (l: LeadFact) => !l.closed && ['received', 'in_progress'].includes(l.status) && !!l.expected?.length && l.sent === 0;
const sendPieces = (l: LeadFact): Move => ({ key: 'deposer_pieces', href: leadPage(l), vars: { total: l.expected!.length }, reason: 'deposer_pieces', prepare: l.expected! });

/** Étape bloquée : ce qui peut lever le blocage, d'après le motif donné et les demandes en cours. */
function unblock(f: Facts, step: Step): Move {
  const { at, motive } = f.marked?.[step] ?? { at: null };
  const since = at ? { since: at } : {};
  const lead = leadsOn(f, step).find((l) => !l.closed);
  if (motive === 'budget' && step !== 'finance') return { key: 'debloquer_budget', href: page(f, '/finance', { montant: f.budgetMad }), vars: {}, ...since };
  if (motive === 'answer' && lead) return { key: 'debloquer_reponse', href: leadPage(lead), vars: {}, ...since };
  if (motive === 'document' && lead?.expected?.length) return { key: 'debloquer_document', href: leadPage(lead), vars: {}, prepare: lead.expected, ...since };
  return { key: 'debloquer_etape', href: projectPage(f.id), vars: {}, ...since };
}

/**
 * Trois actions au plus, toujours dans cet ordre : ce qui attend une réponse de la personne, les pièces d'un dossier déjà envoyé, une étape
 * bloquée, les étapes à faire dans l'ordre du projet, puis les étapes qu'elle dit mener elle-même. Jamais une étape réglée ou écartée.
 */
export function nextActions(f: Facts, steps = stepStates(f)): NextAction[] {
  if (f.status !== 'active') return [];
  const open = steps.filter((s) => s.state !== 'done' && s.state !== 'skipped');
  const leads = f.leads.filter((l) => !l.closed && open.some((s) => s.key === l.step));
  const out: NextAction[] = [];
  const add = (step: Step, state: StepState, m: Move | null) => {
    if (m) out.push({ ...m, step, reason: reasonOf(f, m, state) });
  };
  const dated = (d: Date | null | undefined) => (d ? { since: d } : {});
  for (const l of leads) if (answered(l) && l.requestId && l.quotes > 0) add(l.step, 'answered', { key: 'comparer_devis', href: leadPage(l), vars: { total: l.quotes }, ...dated(l.answeredAt) });
  for (const l of leads) if (answered(l) && !(l.requestId && l.quotes > 0)) add(l.step, 'answered', { key: 'lire_reponse', href: leadPage(l), vars: {}, ...dated(l.answeredAt) });
  for (const l of leads) if (l.consentAsked) add(l.step, 'waiting', { key: 'repondre_accord', href: leadPage(l), vars: {}, ...dated(l.consentAskedAt) });
  for (const l of leads) if (withoutPieces(l) && f.marks[l.step] !== 'in_progress') add(l.step, 'waiting', sendPieces(l));
  const served = new Set(out.map((a) => a.step));
  for (const s of open) if (s.state === 'blocked' && !served.has(s.key)) add(s.key, s.state, unblock(f, s.key));
  // Menée hors de Wisal : la personne la dit en cours, aucune démarche d'ici ne le montre
  const own = (s: StepView) => f.marks[s.key] === 'in_progress' && observed(f, s.key) === 'todo';
  for (const s of open) if ((s.state === 'todo' || s.state === 'active') && !own(s)) add(s.key, s.state, toDo(f, s.key, s.state));
  for (const s of open) if (own(s)) add(s.key, s.state, { key: 'mettre_a_jour_etape', href: projectPage(f.id), vars: {}, ...dated(f.marked?.[s.key]?.at) });
  return out.slice(0, 3);
}

/** Rien à faire pour l'instant : la plus ancienne démarche en cours et sa date réelle. Aucun délai de réponse n'est annoncé. */
export type Waiting = { key: 'reponse' | 'realisation'; step: Step; since: Date | null; href: string; total: number };
export function waitingFor(f: Facts, steps = stepStates(f), actions = nextActions(f, steps)): Waiting | null {
  if (f.status !== 'active' || actions.length) return null;
  const on = new Set(steps.filter((s) => s.state === 'waiting').map((s) => s.key));
  const running = [
    ...f.leads.filter((l) => on.has(l.step) && counts(l) && !l.closed).map((l) => ({ key: l.inProgress ? ('realisation' as const) : ('reponse' as const), step: l.step, since: l.createdAt ?? null, href: leadPage(l) })),
    ...f.items.filter((i) => on.has(i.step) && ORDER_OPEN.includes(i.orderStatus ?? '')).map((i) => ({ key: 'realisation' as const, step: i.step, since: i.orderedAt ?? null, href: i.href ?? projectPage(f.id) })),
  ].sort((a, b) => Number(a.key === 'realisation') - Number(b.key === 'realisation') || (a.since?.getTime() ?? 0) - (b.since?.getTime() ?? 0));
  return running[0] ? { ...running[0], total: running.length } : null;
}
