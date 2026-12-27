/**
 * Budget d'un projet de cabinet : quatre natures de montants, jamais additionnées entre elles. Fonction pure.
 * - déclaré : ce que la personne a écrit (budget total, montant prévu par étape) ;
 * - estimation : simulation gardée, prix affiché publiquement par une annonce ou un produit ;
 * - devis : montants des devis reçus, tant qu'aucun n'est retenu ;
 * - confirmé : devis retenu, commande passée.
 * Un prix de cession masqué par le cédant n'arrive jamais ici : la fiche publique (`publicCard`) ne le contient pas. Le compte des éléments
 * sans prix ne dit pas pourquoi il manque (masqué, sur devis, jamais donné).
 */
import type { LoadedItem, LoadedLead } from './projets.load.js';
import type { Step } from './projets.constants.js';
import type { StepView } from './projets.steps.js';

export type QuoteRow = { requestId: string; forwardId: string; amountMad: number | null };
type Estimate = { kind: 'listing' | 'product' | 'simulation'; title: string | null; href: string | null; amountMad: number; unit: string; monthlyMad?: number; months?: number };
type Quotes = { reference: string; href: string; total: number; minMad: number | null; maxMad: number | null };
type Confirmed = { source: 'quote' | 'order'; reference: string; href: string; amountMad: number | null };
export type BudgetStep = { step: Step; plannedMad: number | null; estimates: Estimate[]; unpriced: number; quotes: Quotes[]; confirmed: Confirmed[] };

const amounts = (rows: QuoteRow[]) => rows.flatMap((q) => q.amountMad ?? []);

function estimatesOf(items: LoadedItem[]) {
  const estimates: Estimate[] = [];
  let unpriced = 0;
  for (const i of items) {
    if (!i.card.available) continue;
    if (i.kind === 'simulation') {
      const s = i.data as { amountMad?: number; months?: number; monthlyMad?: number };
      if (s.amountMad) estimates.push({ kind: 'simulation', title: null, href: null, amountMad: s.amountMad, unit: 'total', ...(s.monthlyMad ? { monthlyMad: s.monthlyMad } : {}), ...(s.months ? { months: s.months } : {}) });
    } else if (i.kind === 'listing' || i.kind === 'product') {
      const { price, priceUnit } = (i.card.data ?? {}) as { price?: number | null; priceUnit?: string | null };
      if (typeof price === 'number') estimates.push({ kind: i.kind, title: i.card.title, href: i.card.href, amountMad: price, unit: priceUnit ?? 'total' });
      else unpriced += 1;
    }
  }
  return { estimates, unpriced };
}

export function budgetOf(p: { budgetMad: number | null }, steps: StepView[], planned: Map<string, number | null>, leads: LoadedLead[], items: LoadedItem[], quotes: QuoteRow[]) {
  const out = steps.flatMap(({ key, state }): BudgetStep[] => {
    const received: Quotes[] = [];
    const confirmed: Confirmed[] = [];
    for (const l of leads) {
      if (l.step !== key || !l.requestId || (l.closed && !l.succeeded)) continue;
      const mine = quotes.filter((q) => q.requestId === l.requestId);
      const kept = mine.find((q) => q.forwardId === l.chosenForwardId);
      if (kept) confirmed.push({ source: 'quote', reference: l.reference, href: l.href, amountMad: kept.amountMad });
      else if (mine.length && !l.closed) received.push({ reference: l.reference, href: l.href, total: mine.length, minMad: amounts(mine).length ? Math.min(...amounts(mine)) : null, maxMad: amounts(mine).length ? Math.max(...amounts(mine)) : null });
    }
    const here = items.filter((i) => i.step === key);
    for (const i of here) {
      const o = i.card.data as { status?: string; totalCents?: number } | undefined;
      if (i.kind === 'order' && i.card.available && o?.status !== 'cancelled' && o?.totalCents !== undefined) confirmed.push({ source: 'order', reference: i.card.title ?? '', href: i.card.href ?? '', amountMad: o.totalCents / 100 });
    }
    const line = { step: key, plannedMad: planned.get(key) ?? null, ...estimatesOf(here), quotes: received, confirmed };
    const empty = line.plannedMad === null && !line.estimates.length && !line.unpriced && !received.length && !confirmed.length;
    return empty || (state === 'skipped' && !confirmed.length) ? [] : [line];
  });
  const sum = (list: (number | null)[]) => (list.some((n) => n !== null) ? list.reduce<number>((n, x) => n + (x ?? 0), 0) : null);
  return {
    /** Déclaré : budget total du projet, et somme des montants prévus par étape. Deux déclarations de la même personne, comparables. */
    declaredMad: p.budgetMad,
    plannedMad: sum(out.map((s) => s.plannedMad)),
    /** Confirmé seulement : devis retenus et commandes. `partial` : l'un d'eux n'a pas de montant. */
    confirmedMad: sum(out.flatMap((s) => s.confirmed.map((c) => c.amountMad))),
    partial: out.some((s) => s.confirmed.some((c) => c.amountMad === null)),
    steps: out,
  };
}
