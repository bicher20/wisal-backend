import { describe, expect, it } from 'vitest';
import { CONTENT_INDEX } from '../src/modules/content/content.registry.js';
import { nextActions, progressOf, stepStates, type Facts, type ItemFact, type LeadFact } from '../src/modules/projets/projets.steps.js';
import type { Step } from '../src/modules/projets/projets.constants.js';

/** États des étapes et prochaines actions : fonctions pures, sans base. */
const facts = (over: Partial<Facts> = {}): Facts => ({ id: 'p1', kind: 'creation', status: 'active', city: 'Marrakech', chairs: 2, surfaceM2: 90, budgetMad: 800_000, marks: {}, leads: [], items: [], ...over });
const lead = (step: Step, over: Partial<LeadFact> = {}): LeadFact => ({ id: 'l1', step, type: 'demande_devis', status: 'received', closed: false, requestId: null, quotes: 0, chosen: false, inProgress: false, succeeded: false, consentAsked: false, ...over });
const item = (step: Step, over: Partial<ItemFact> = {}): ItemFact => ({ kind: 'listing', step, available: true, href: '/x', ...over });
const etat = (f: Facts, step: Step) => stepStates(f).find((s) => s.key === step)!.state;
const cles = (f: Facts) => nextActions(f).map((a) => a.key);

describe('état d’une étape', () => {
  it('à faire, commencée, en attente, réponse reçue, réglée, pas concernée', () => {
    expect(etat(facts(), 'design')).toBe('todo');
    expect(etat(facts({ items: [item('local')] }), 'local')).toBe('active');
    expect(etat(facts({ items: [item('local')], leads: [lead('local')] }), 'local')).toBe('waiting');
    expect(etat(facts({ leads: [lead('design', { requestId: 'r', quotes: 1 })] }), 'design')).toBe('answered');
    expect(etat(facts({ leads: [lead('finance', { status: 'answered' })] }), 'finance')).toBe('answered');
    expect(etat(facts({ leads: [lead('design', { requestId: 'r', quotes: 1 })], marks: { design: 'done' } }), 'design')).toBe('done');
    expect(etat(facts({ marks: { team: 'skipped' } }), 'team')).toBe('skipped');
  });

  it('devis retenu : plus de réponse à donner ; demande close : l’étape est commencée, pas réglée', () => {
    expect(etat(facts({ leads: [lead('build', { requestId: 'r', quotes: 2, chosen: true, inProgress: true, status: 'answered' })] }), 'build')).toBe('waiting');
    expect(etat(facts({ leads: [lead('build', { requestId: 'r', quotes: 2, closed: true, status: 'closed' })] }), 'build')).toBe('active');
  });

  it('en cours de réalisation se distingue de l’attente d’une réponse, même lancé sans choix', () => {
    const etape = (...leads: LeadFact[]) => stepStates(facts({ leads })).find((s) => s.key === 'build');
    const chantier = lead('build', { requestId: 'r', quotes: 2, inProgress: true });
    expect(etape(chantier)).toEqual({ key: 'build', state: 'waiting', inProgress: true });
    expect(etape(chantier, lead('build'))).toEqual({ key: 'build', state: 'waiting' });
    expect(cles(facts({ leads: [chantier] }))).not.toContain('comparer_devis');
  });

  it('commande en route : en attente ; livrée : commencée. Céder son cabinet ne fait pas avancer la recherche d’un local', () => {
    expect(etat(facts({ items: [item('equip', { kind: 'order', orderStatus: 'shipped' })] }), 'equip')).toBe('waiting');
    expect(etat(facts({ items: [item('equip', { kind: 'order', orderStatus: 'delivered' })] }), 'equip')).toBe('active');
    expect(etat(facts({ leads: [lead('local', { type: 'cession_cabinet' })] }), 'local')).toBe('todo');
  });

  it('préparation : ville et un chiffre suffisent, sans marque ; ouverture : quand tout le reste est réglé ou écarté', () => {
    const vide = { city: null, chairs: null, surfaceM2: null, budgetMad: null };
    expect(etat(facts(vide), 'preparation')).toBe('todo');
    expect(etat(facts({ ...vide, city: 'Rabat' }), 'preparation')).toBe('active');
    expect(etat(facts({ ...vide, city: 'Rabat', budgetMad: 1 }), 'preparation')).toBe('done');
    const marks = { local: 'done', finance: 'done', design: 'skipped', build: 'skipped', equip: 'done', team: 'skipped' } as const;
    expect(etat(facts({ marks }), 'opening')).toBe('active');
    expect(etat(facts({ marks: { ...marks, equip: null } }), 'opening')).toBe('todo');
    expect(progressOf(stepStates(facts({ marks })))).toEqual({ done: 4, total: 5 });
  });
});

describe('prochaines actions', () => {
  it('ce qui attend une réponse d’abord, puis les étapes dans l’ordre, trois au plus', () => {
    const f = facts({ leads: [lead('design', { id: 'l1', requestId: 'r1', quotes: 2 }), lead('equip', { id: 'l2', consentAsked: true })] });
    expect(nextActions(f)).toEqual([
      { key: 'comparer_devis', step: 'design', href: '/espace/projets/demandes/r1', vars: { total: 2 } },
      { key: 'repondre_accord', step: 'equip', href: '/espace/demandes/l2', vars: {} },
      { key: 'chercher_local', step: 'local', href: '/immo?city=Marrakech&projet=p1', vars: { ville: 'Marrakech' } },
    ]);
  });

  it('chaque étape propose ce que ses données permettent', () => {
    const seul = (step: Step, over: Partial<Facts> = {}) => nextActions(facts({ ...over, marks: Object.fromEntries((['local', 'finance', 'design', 'build', 'equip', 'team'] as Step[]).filter((s) => s !== step).map((s) => [s, 'skipped'])) }))[0];
    expect(seul('local', { kind: 'takeover' })!.href).toBe('/transfer?city=Marrakech&projet=p1');
    expect(seul('local', { items: [item('local'), item('local'), item('local', { available: false })] })).toMatchObject({ key: 'comparer_locaux', vars: { total: 2 } });
    expect(seul('finance')).toMatchObject({ key: 'simuler_financement', href: '/finance?montant=800000&projet=p1' });
    expect(seul('finance', { items: [item('finance', { kind: 'simulation', simulation: { amountMad: 500_000, months: 60, mode: 'leasing' } })] })).toMatchObject({ key: 'envoyer_dossier_financement', href: '/finance/demande?type=leasing&montant=500000&duree=60&projet=p1' });
    expect(seul('design')!.href).toBe('/design/projet?ville=Marrakech&surface=90&projet=p1');
    expect(seul('build')!.key).toBe('demander_devis_travaux');
    expect(seul('equip')!.key).toBe('choisir_equipement');
    expect(seul('equip', { items: [item('equip', { kind: 'product', href: '/equip/fauteuil' })] })).toMatchObject({ key: 'demander_devis_equipement', href: '/equip/fauteuil?ville=Marrakech&projet=p1' });
    expect(seul('team')!.key).toBe('preparer_recrutement');
    expect(seul('opening')!.key).toBe('preparer_ouverture');
  });

  it('démarche menée à bien : à marquer réglée ; close sans suite : reproposée sans raison fausse', () => {
    const action = (step: Step, over: Partial<Facts>) => nextActions(facts({ ...over, marks: Object.fromEntries((['local', 'finance', 'design', 'build', 'equip', 'team'] as Step[]).filter((s) => s !== step).map((s) => [s, 'skipped'])) }))[0];
    const close = { requestId: 'r', closed: true, status: 'closed' };
    expect(action('design', { leads: [lead('design', { ...close, succeeded: true }), lead('design', close)] })).toEqual({ key: 'marquer_etape_reglee', step: 'design', href: '/espace/projets/p1', vars: {} });
    expect(action('design', { leads: [lead('design', close)] })).toEqual({ key: 'relancer_demande', step: 'design', href: '/design/projet?ville=Marrakech&surface=90&projet=p1', vars: {} });
    expect(action('equip', { items: [item('equip', { kind: 'order', orderStatus: 'delivered' })] })!.key).toBe('marquer_etape_reglee');
    expect(action('equip', { items: [item('equip', { kind: 'order', orderStatus: 'cancelled' })] })!.key).toBe('relancer_demande');
    // Offre d'emploi déjà là, même expirée : on ne dit pas qu'il n'y en a aucune
    expect(action('team', { items: [item('team', { kind: 'job_offer', available: false })] })).toBeUndefined();
  });

  it('sans ville : compléter le projet, aucune recherche inventée ; étape réglée ou projet en pause : rien', () => {
    expect(cles(facts({ city: null }))).toEqual(['completer_projet', 'simuler_financement', 'decrire_amenagement']);
    expect(cles(facts({ marks: { design: 'done' }, leads: [lead('design', { requestId: 'r', quotes: 1 })] }))).not.toContain('comparer_devis');
    expect(cles(facts({ status: 'paused' }))).toEqual([]);
  });

  it('chaque clé possible a sa phrase dans le dictionnaire', () => {
    const vues = ['comparer_devis', 'repondre_accord', 'completer_projet', 'chercher_local', 'comparer_locaux', 'simuler_financement', 'envoyer_dossier_financement', 'decrire_amenagement', 'demander_devis_travaux', 'choisir_equipement', 'demander_devis_equipement', 'preparer_recrutement', 'preparer_ouverture', 'marquer_etape_reglee', 'relancer_demande'];
    expect(vues.flatMap((k) => ['action', 'action_raison', 'action_bouton'].map((g) => `projet.${g}.${k}`)).filter((k) => !CONTENT_INDEX.has(k))).toEqual([]);
  });
});
