import { describe, expect, it } from 'vitest';
import { CONTENT_INDEX } from '../src/modules/content/content.registry.js';
import { nextActions, progressOf, stepStates, waitingFor, type Facts, type ItemFact, type LeadFact } from '../src/modules/projets/projets.steps.js';
import { KINDS, ORDER, STEPS, usefulSteps, type Step } from '../src/modules/projets/projets.constants.js';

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
    const marks = { local: 'done', finance: 'done', formalities: 'skipped', design: 'skipped', build: 'skipped', equip: 'done', team: 'skipped' } as const;
    expect(etat(facts({ marks }), 'opening')).toBe('active');
    expect(etat(facts({ marks: { ...marks, equip: null } }), 'opening')).toBe('todo');
    expect(progressOf(stepStates(facts({ marks })))).toEqual({ done: 4, total: 5 });
  });
});

describe('prochaines actions', () => {
  it('ce qui attend une réponse d’abord, puis les étapes dans l’ordre, trois au plus', () => {
    const f = facts({ leads: [lead('design', { id: 'l1', requestId: 'r1', quotes: 2 }), lead('equip', { id: 'l2', consentAsked: true })] });
    expect(nextActions(f)).toEqual([
      { key: 'comparer_devis', step: 'design', href: '/espace/projets/demandes/r1', vars: { total: 2 }, reason: 'comparer_devis' },
      { key: 'repondre_accord', step: 'equip', href: '/espace/demandes/l2', vars: {}, reason: 'repondre_accord' },
      { key: 'chercher_local', step: 'local', href: '/immo?city=Marrakech&projet=p1', vars: { ville: 'Marrakech' }, reason: 'chercher_local' },
    ]);
  });

  it('chaque étape propose ce que ses données permettent', () => {
    const seul = (step: Step, over: Partial<Facts> = {}) => nextActions(facts({ ...over, marks: Object.fromEntries((['local', 'finance', 'design', 'formalities', 'build', 'equip', 'team'] as Step[]).filter((s) => s !== step).map((s) => [s, 'skipped'])) }))[0];
    expect(seul('local', { kind: 'takeover' })!.href).toBe('/transfer?city=Marrakech&projet=p1');
    expect(seul('local', { items: [item('local'), item('local'), item('local', { available: false })] })).toMatchObject({ key: 'comparer_locaux', vars: { total: 2 } });
    expect(seul('local', { items: [item('local')] })).toMatchObject({ key: 'comparer_locaux', reason: 'comparer_locaux_un' });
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
    const action = (step: Step, over: Partial<Facts>) => nextActions(facts({ ...over, marks: Object.fromEntries((['local', 'finance', 'design', 'formalities', 'build', 'equip', 'team'] as Step[]).filter((s) => s !== step).map((s) => [s, 'skipped'])) }))[0];
    const close = { requestId: 'r', closed: true, status: 'closed' };
    expect(action('design', { leads: [lead('design', { ...close, succeeded: true }), lead('design', close)] })).toEqual({ key: 'marquer_etape_reglee', step: 'design', href: '/espace/projets/p1', vars: {}, reason: 'marquer_etape_reglee' });
    expect(action('design', { leads: [lead('design', close)] })).toEqual({ key: 'relancer_demande', step: 'design', href: '/design/projet?ville=Marrakech&surface=90&projet=p1', vars: {}, reason: 'relancer_demande' });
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
    const vues = ['comparer_devis', 'repondre_accord', 'completer_projet', 'chercher_local', 'comparer_locaux', 'simuler_financement', 'envoyer_dossier_financement', 'decrire_amenagement', 'demander_devis_travaux', 'choisir_equipement', 'demander_devis_equipement', 'preparer_recrutement', 'preparer_ouverture', 'marquer_etape_reglee', 'relancer_demande', 'lire_reponse', 'deposer_pieces', 'suivre_demarches', 'mettre_a_jour_etape', 'debloquer_budget', 'debloquer_reponse', 'debloquer_document', 'debloquer_etape'];
    expect(vues.flatMap((k) => ['action', 'action_raison', 'action_bouton'].map((g) => `projet.${g}.${k}`)).filter((k) => !CONTENT_INDEX.has(k))).toEqual([]);
  });
});

describe('ce que dit la personne et ce que disent ses demandes : le plus récent des deux', () => {
  const [avant, marque, apres] = [new Date('2026-12-10'), new Date('2026-12-15'), new Date('2026-12-20')];
  const devis = (answeredAt: Date) => lead('design', { requestId: 'r', quotes: 1, createdAt: avant, answeredAt });
  const avec = (mark: 'in_progress' | 'blocked' | 'done' | 'skipped', over: Partial<Facts> = {}) => facts({ marks: { design: mark }, marked: { design: { at: marque } }, ...over });
  const vue = (f: Facts) => stepStates(f).find((s) => s.key === 'design');

  it('en cours : l’état des demandes, plus précis, reste montré', () => {
    expect(vue(avec('in_progress'))).toEqual({ key: 'design', state: 'active' });
    expect(vue(avec('in_progress', { leads: [lead('design', { createdAt: avant })] }))).toEqual({ key: 'design', state: 'waiting' });
    expect(vue(avec('in_progress', { leads: [devis(avant)] }))).toEqual({ key: 'design', state: 'answered' });
  });

  it('une réponse arrivée après la marque n’est jamais cachée, quelle que soit la marque', () => {
    for (const m of ['in_progress', 'blocked', 'done', 'skipped'] as const) {
      const f = avec(m, { leads: [devis(apres)] });
      expect(vue(f), m).toEqual({ key: 'design', state: 'answered', outdated: true });
      expect(nextActions(f)[0], m).toMatchObject({ key: 'comparer_devis', since: apres });
    }
    const accord = avec('done', { leads: [lead('design', { createdAt: avant, consentAsked: true, consentAskedAt: apres })] });
    expect([vue(accord)!.state, nextActions(accord)[0]!.key]).toEqual(['waiting', 'repondre_accord']);
  });

  it('une réponse déjà là quand la personne a tranché : son choix tient, le blocage dit quand même la réponse', () => {
    expect(vue(avec('done', { leads: [devis(avant)] }))).toEqual({ key: 'design', state: 'done' });
    const bloque = avec('blocked', { leads: [devis(avant)] });
    expect(vue(bloque)).toEqual({ key: 'design', state: 'blocked', reply: true });
    expect(nextActions(bloque).filter((a) => a.step === 'design').map((a) => a.key)).toEqual(['comparer_devis']);
  });

  it('bloqué : une demande partie ensuite lève le blocage ; réglé : non. Réponse close : elle ne rouvre rien', () => {
    const partie = lead('design', { createdAt: apres });
    expect(vue(avec('blocked', { leads: [partie] }))!.state).toBe('waiting');
    expect(vue(avec('done', { leads: [partie] }))!.state).toBe('done');
    expect(vue(avec('done', { leads: [{ ...devis(apres), closed: true }] }))!.state).toBe('done');
  });
});

describe('étape bloquée, étape menée ailleurs, attente', () => {
  const at = new Date('2026-12-15');
  const bloque = (motive: 'answer' | 'document' | 'budget' | 'decision' | null, over: Partial<Facts> = {}, step: Step = 'build') => nextActions(facts({ marks: { [step]: 'blocked' }, marked: { [step]: { at, motive } }, ...over }))[0];
  const PIECES = ['Pièce d’identité', 'Diplôme'];

  it('l’action aide à lever le blocage, selon le motif et les demandes ; elle passe avant les étapes à faire', () => {
    expect(bloque('budget')).toEqual({ key: 'debloquer_budget', step: 'build', href: '/finance?montant=800000&projet=p1', vars: {}, reason: 'debloquer_budget', since: at });
    expect(bloque('decision')).toMatchObject({ key: 'debloquer_etape', href: '/espace/projets/p1' });
    expect(bloque('answer')).toMatchObject({ key: 'debloquer_etape' });
    expect(bloque('answer', { leads: [lead('build', { id: 'l7' })] })).toMatchObject({ key: 'debloquer_reponse', href: '/espace/demandes/l7' });
    // Le financement ne se débloque pas en renvoyant au financement
    expect(bloque('budget', {}, 'finance')).toMatchObject({ key: 'debloquer_etape' });
    expect(bloque('document', { leads: [lead('finance', { expected: PIECES, sent: 2 })] }, 'finance')).toMatchObject({ key: 'debloquer_document', prepare: PIECES });
  });

  it('pièces : celles que le financement demande, seulement si rien n’est déposé, et une seule action pour l’étape', () => {
    const f = (over: Partial<LeadFact>, marks: Facts['marks'] = {}) => facts({ leads: [lead('finance', { expected: PIECES, sent: 0, ...over })], marks, marked: { finance: { at } } });
    expect(nextActions(f({}))[0]).toEqual({ key: 'deposer_pieces', step: 'finance', href: '/espace/demandes/l1', vars: { total: 2 }, reason: 'deposer_pieces', prepare: PIECES });
    expect(nextActions(f({}, { finance: 'blocked' })).filter((a) => a.step === 'finance')).toHaveLength(1);
    for (const autre of [f({ sent: 1 }), f({ status: 'transferred' }), f({ closed: true, status: 'closed' }), f({ expected: undefined }), f({}, { finance: 'in_progress' }), f({}, { finance: 'done' })]) expect(cles(autre)).not.toContain('deposer_pieces');
  });

  it('menée hors de Wisal : on ne propose pas de tout recommencer, et elle vient en dernier', () => {
    const f = facts({ marks: { local: 'done', design: 'done', finance: 'in_progress', formalities: 'done', equip: 'done', team: 'done' }, marked: { finance: { at } } });
    expect(nextActions(f)).toMatchObject([{ key: 'demander_devis_travaux' }, { key: 'mettre_a_jour_etape', step: 'finance', since: at }]);
    // Démarche menée à bien ici : elle se propose à régler, même marquée en cours
    expect(nextActions({ ...f, leads: [lead('finance', { closed: true, succeeded: true })] })[0]).toMatchObject({ key: 'marquer_etape_reglee', step: 'finance' });
  });

  it('jamais une étape réglée ou écartée, pour les quatre types de projet', () => {
    for (const kind of KINDS)
      for (const mark of ['done', 'skipped'] as const)
        for (const step of STEPS) {
          const f = facts({ kind, marks: { [step]: mark }, leads: [lead(step, { quotes: 1, requestId: 'r', consentAsked: true, expected: PIECES, sent: 0 })] });
          expect(nextActions(f).map((a) => a.step), `${kind} ${mark}`).not.toContain(step);
        }
  });

  it('tout attend : depuis quand, sans délai ; dès qu’une action existe, plus d’attente', () => {
    const [vieux, recent] = [new Date('2026-12-01'), new Date('2026-12-20')];
    const marks = { local: 'done', design: 'done', formalities: 'done', team: 'done' } as const;
    const f = facts({ marks, leads: [lead('build', { id: 'b', createdAt: recent }), lead('finance', { id: 'f', createdAt: vieux, sent: 1, expected: PIECES })], items: [item('equip', { kind: 'order', orderStatus: 'shipped', orderedAt: new Date('2026-11-01'), href: '/supply/commande/C1' })] });
    expect(nextActions(f)).toEqual([]);
    expect(waitingFor(f)).toEqual({ key: 'reponse', step: 'finance', since: vieux, href: '/espace/demandes/f', total: 3 });
    expect(waitingFor({ ...f, leads: [] })).toBeNull(); // travaux et financement restent à faire
    expect(waitingFor({ ...f, status: 'paused' })).toBeNull();
    expect(waitingFor({ ...f, leads: [lead('build', { requestId: 'r', inProgress: true, createdAt: recent }), lead('finance', { inProgress: true, createdAt: vieux })] })).toMatchObject({ key: 'realisation' });
  });
});

describe('étapes par type de projet', () => {
  it('une seule définition : mêmes valeurs dans l’essai du site (src/lib/cabinet/etapes.test.ts)', () => {
    expect(Object.fromEntries(KINDS.map((k) => [k, usefulSteps(k).join(' ')]))).toEqual({
      creation: 'preparation local finance design formalities build equip team opening',
      takeover: 'preparation local finance formalities design build equip team opening',
      extension: 'preparation finance design formalities build equip opening',
      equipment: 'preparation finance equip formalities',
    });
    for (const k of KINDS) expect([...ORDER[k]].sort()).toEqual([...STEPS].sort());
  });

  it('démarches : liste non publiée, la raison le dit ; publiée, le nombre de points', () => {
    const marks = { local: 'done', finance: 'done', design: 'done', build: 'done', equip: 'done', team: 'done' } as const;
    expect(nextActions(facts({ marks }))[0]).toMatchObject({ key: 'suivre_demarches', step: 'formalities', reason: 'demarches_en_validation', vars: {} });
    expect(nextActions(facts({ marks, formalities: 4 }))[0]).toMatchObject({ reason: 'suivre_demarches', vars: { total: 4 } });
  });
});
