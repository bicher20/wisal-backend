import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { leads, leadStages } from '../src/db/schema.js';
import { closeLeadsQueue, leadsQueue } from '../src/modules/leads/leads.jobs.js';
import { SuiviWorker, TemoinWorker, type EtatWorker } from '../src/modules/health/worker.temoin.js';
import { arreterDans } from '../src/worker.arret.js';
import { garderPlanifications, toutes, traiterTache } from '../src/worker.jobs.js';
import { eq, sql } from 'drizzle-orm';
import { resetDb } from './helpers.js';
import { attendre, jusqua, mandataireRedis, redisReserve } from './tools/processus.js';
import { env } from '../src/config/env.js';

const MIN = 60_000;
const FILES = [
  { nom: 'leads', concurrence: 2, seuilMs: 5 * MIN, tacheMaxMs: 60 * MIN, battement: true },
  { nom: 'emails', concurrence: 2, seuilMs: 5 * MIN, tacheMaxMs: 10 * MIN },
  { nom: 'visuels', concurrence: 1, seuilMs: 15 * MIN, tacheMaxMs: 20 * MIN },
];

/** Horloge fictive : `avancer` fait passer le temps, les tâches en cours restent ouvertes tant qu'on ne les libère pas. */
function banc() {
  let t = 1_000_000;
  const suivi = new SuiviWorker(FILES, () => t);
  const lancerTache = (file: string, nom = 'tache') => {
    let finir!: () => void;
    const p = suivi.suivre(file, () => nom, () => new Promise<void>((r) => (finir = r)))();
    return async () => {
      finir();
      await p;
    };
  };
  const vivant = () => {
    suivi.passeOutbox();
    suivi.battement();
  };
  return { suivi, lancerTache, vivant, avancer: (ms: number) => void (t += ms), horloge: () => t };
}

describe('santé du worker : progression réelle (A09-4)', () => {
  it('démarrage, puis sain dès la première passe d’outbox et le premier battement', () => {
    const b = banc();
    expect(b.suivi.evaluer({}).etat).toBe('demarrage');
    b.suivi.passeOutbox();
    expect(b.suivi.evaluer({}).etat).toBe('demarrage');
    b.suivi.battement();
    expect(b.suivi.evaluer({}).etat).toBe('ok');
  });

  it('jamais démarré, boucle outbox arrêtée, consommateur `leads` arrêté : bloqué', () => {
    const jamais = banc();
    jamais.avancer(6 * MIN);
    expect(jamais.suivi.evaluer({}).etat).toBe('bloque');
    const b = banc();
    b.vivant();
    b.avancer(4 * MIN);
    b.suivi.battement();
    expect(b.suivi.evaluer({})).toEqual({ etat: 'bloque', raisons: ['outbox : aucune passe terminée'] });
    b.vivant();
    b.avancer(6 * MIN);
    b.suivi.passeOutbox();
    expect(b.suivi.evaluer({})).toEqual({ etat: 'bloque', raisons: ['leads : battement non exécuté'] });
  });

  it('files vides ou qui avancent : sain ; file pleine sans aucune prise : bloqué après le seuil', async () => {
    const b = banc();
    for (let i = 0; i < 10; i++) {
      b.avancer(4 * MIN);
      b.vivant();
      expect(b.suivi.evaluer({ emails: 0 }).etat).toBe('ok');
    }
    // Des tâches arrivent après une longue période vide : le délai compte à partir de leur arrivée
    expect(b.suivi.evaluer({ emails: 3 }).etat).toBe('ok');
    b.avancer(4 * MIN);
    b.vivant();
    await b.lancerTache('emails')();
    b.avancer(4 * MIN);
    b.vivant();
    expect(b.suivi.evaluer({ emails: 2 }).etat).toBe('ok');
    b.avancer(2 * MIN);
    b.vivant();
    expect(b.suivi.evaluer({ emails: 2 })).toEqual({ etat: 'bloque', raisons: ['emails : 2 tâche(s) en attente, aucune prise'] });
  });

  it('occupé par une longue tâche : sain ; au-delà de la durée maximale : bloqué', async () => {
    const b = banc();
    const finir = b.lancerTache('visuels', 'generer');
    b.avancer(19 * MIN);
    b.vivant();
    expect(b.suivi.evaluer({ visuels: 4 }).etat).toBe('ok');
    b.avancer(2 * MIN);
    b.vivant();
    expect(b.suivi.evaluer({ visuels: 4 }).raisons).toEqual(['visuels : tâche « generer » en cours depuis 21 min']);
    await finir();
    expect(b.suivi.evaluer({ visuels: 4 }).etat).toBe('ok');
  });

  it('tâche `leads` plus longue que prévu : signalée, sans relance tant que la file avance ; tous les emplacements bloqués : bloqué (E4)', async () => {
    const b = banc();
    const fins = [b.lancerTache('leads', 'db-vacuum')];
    b.avancer(3 * 60 * MIN);
    b.vivant();
    expect(b.suivi.evaluer({}).etat).toBe('ok');
    expect(b.suivi.tropLongues()).toEqual(['leads : tâche « db-vacuum » en cours depuis 180 min']);
    fins.push(b.lancerTache('leads', 'search-alerts'));
    b.avancer(61 * MIN);
    b.suivi.passeOutbox();
    expect(b.suivi.evaluer({})).toEqual({ etat: 'bloque', raisons: ['leads : tâche « db-vacuum » en cours depuis 241 min', 'leads : tâche « search-alerts » en cours depuis 61 min'] });
    for (const f of fins) await f();
    expect(b.suivi.tropLongues()).toEqual([]);
  });

  it('tous les emplacements `leads` occupés : le battement attend, le worker reste sain', async () => {
    const b = banc();
    b.vivant();
    const fins = [b.lancerTache('leads', 'search-alerts'), b.lancerTache('leads', 'automations-daily')];
    b.avancer(30 * MIN);
    b.suivi.passeOutbox();
    expect(b.suivi.evaluer({}).etat).toBe('ok');
    await fins[0]!();
    expect(b.suivi.evaluer({}).etat).toBe('bloque');
    b.suivi.battement();
    expect(b.suivi.evaluer({}).etat).toBe('ok');
    await fins[1]!();
  });
});

describe('témoin : fichier et état publié', () => {
  const monter = (o: { dependances?: () => Promise<boolean> } = {}) => {
    const b = banc();
    const fichier = path.join(mkdtempSync(path.join(tmpdir(), 'temoin-')), 'worker-sante');
    const publies: EtatWorker[] = [];
    const relances: string[][] = [];
    let redisOk = true;
    const temoin = new TemoinWorker({
      suivi: b.suivi,
      enAttente: async () => {
        if (!redisOk) throw new Error('Redis coupé');
        return {};
      },
      dependances: o.dependances ?? (async () => true),
      relancer: (r) => relances.push(r),
      fichier,
      publier: async (e) => publies.push(e),
      horloge: b.horloge,
    });
    return { ...b, fichier, publies, relances, temoin, redis: (ok: boolean) => void (redisOk = ok) };
  };

  it('écrit seulement si tout avance ; retiré dès le blocage ; relance après quinze minutes de blocage', async () => {
    const m = monter();
    writeFileSync(m.fichier, 'ancien');
    await m.temoin.demarrer();
    expect(existsSync(m.fichier)).toBe(false); // témoin d'une exécution précédente
    m.vivant();
    expect(await m.temoin.passer()).toBe('ok');
    expect(existsSync(m.fichier)).toBe(true);
    m.avancer(6 * MIN);
    expect(await m.temoin.passer()).toBe('bloque');
    expect(existsSync(m.fichier)).toBe(false);
    m.avancer(14 * MIN);
    await m.temoin.passer();
    expect(m.relances).toEqual([]);
    m.avancer(MIN);
    await m.temoin.passer();
    expect(m.relances).toHaveLength(1);
    await m.temoin.arreter();
    expect(m.publies.at(-1)).toBe('arret');
  });

  /** Témoin dont l'écriture, ou la lecture des files, attend l'accord du test. */
  const retenir = (quoi: 'ecrire' | 'enAttente') => {
    const b = banc();
    b.vivant();
    const fichier = path.join(mkdtempSync(path.join(tmpdir(), 'temoin-')), 'worker-sante');
    const accords: (() => void)[] = [];
    const porte = () => new Promise<void>((r) => accords.push(r));
    const temoin = new TemoinWorker({
      suivi: b.suivi,
      enAttente: async () => {
        if (quoi === 'enAttente') await porte();
        return {};
      },
      dependances: async () => true,
      relancer: () => undefined,
      fichier,
      ecrire: async (f) => {
        if (quoi === 'ecrire') await porte();
        writeFileSync(f, 'sain');
      },
      publier: async () => undefined,
      horloge: b.horloge,
    });
    return { temoin, fichier, accords };
  };

  it('arrêt pendant l’écriture : aucun témoin « sain » ne reste après l’arrêt', async () => {
    const m = retenir('ecrire');
    const passe = m.temoin.passer();
    await jusqua('écriture commencée', () => m.accords.length === 1, 2000, 5);
    const arret = m.temoin.arreter();
    await Promise.race([arret, attendre(300)]); // l'effacement a eu le temps de se faire
    m.accords[0]!();
    await Promise.all([passe, arret]);
    expect(existsSync(m.fichier)).toBe(false);
  });

  it('deux passes demandées ensemble : l’une après l’autre', async () => {
    const m = retenir('enAttente');
    const passes = [m.temoin.passer(), m.temoin.passer()];
    await attendre(50);
    expect(m.accords).toHaveLength(1);
    m.accords[0]!();
    await jusqua('seconde passe commencée', () => m.accords.length === 2, 2000, 5);
    m.accords[1]!();
    expect(await Promise.all(passes)).toEqual(['ok', 'ok']);
    await m.temoin.arreter();
  });

  it('base ou Redis en panne : pas de témoin sain, mais pas de redémarrage inutile', async () => {
    const m = monter({ dependances: async () => false });
    m.redis(false);
    expect(await m.temoin.passer()).toBe('dependance');
    expect(existsSync(m.fichier)).toBe(false);
    m.redis(true);
    m.avancer(40 * MIN);
    await m.temoin.passer();
    m.avancer(20 * MIN);
    await m.temoin.passer();
    expect(m.relances).toEqual([]);
  });

  it('retour de la base après une longue panne : quinze minutes pour repartir, pas de relance immédiate (E2)', async () => {
    let base = false;
    const m = monter({ dependances: async () => base });
    m.vivant();
    m.avancer(4 * MIN);
    for (let i = 0; i < 20; i++) {
      m.avancer(MIN);
      expect(await m.temoin.passer()).toBe('bloque');
    }
    base = true;
    m.avancer(2000);
    await m.temoin.passer();
    expect(m.relances).toEqual([]);
    m.avancer(15 * MIN); // toujours bloqué alors que tout répond : là, relance
    await m.temoin.passer();
    expect(m.relances).toHaveLength(1);
  });
});

describe('arrêt du worker (A09-12)', () => {
  it('une tâche trop longue n’empêche pas la sortie', async () => {
    const codes: number[] = [];
    const debut = Date.now();
    void arreterDans([() => new Promise(() => undefined)], { maxMs: 200, sortir: (c) => codes.push(c) });
    await jusqua('sortie forcée', () => codes.length > 0, 2000, 20);
    expect(codes).toEqual([1]);
    expect(Date.now() - debut).toBeLessThan(1500);
  });
  it('sortie normale dès que tout est fini, même si une étape échoue', async () => {
    const codes: number[] = [];
    const faites: string[] = [];
    await arreterDans([async () => void faites.push('files'), () => Promise.reject(new Error('x')), async () => void faites.push('base')], { maxMs: 5000, sortir: (c) => codes.push(c) });
    expect([codes, faites]).toEqual([[0], ['files', 'base']]);
  });
});

describe('balayages : une erreur n’arrête pas les suivants (A09-7)', () => {
  it('étape en erreur au milieu : les autres sont faites, la tâche reste en échec', async () => {
    const faites: number[] = [];
    await expect(toutes('t', [1, 2, 3].map((i) => async () => (i === 2 ? Promise.reject(new Error('deux')) : void faites.push(i))))).rejects.toThrow('deux');
    expect(faites).toEqual([1, 3]);
  });

  it('contrôle des délais : trois demandes en retard, celle du milieu en erreur', async () => {
    await resetDb();
    const [stage] = await db.select().from(leadStages).where(eq(leadStages.key, 'new'));
    const hier = Date.now() - 86_400_000;
    await db.insert(leads).values(['A', 'B', 'C'].map((reference, i) => ({ reference, rubric: 'immo', type: 'contact_annonce', guestName: 'V', guestEmail: 'v@example.ma', data: {}, source: {}, stageId: stage!.id, slaDueAt: new Date(hier + i * 1000) })) as never);
    await db.execute(sql.raw(`create or replace function test_panne_b() returns trigger language plpgsql as $$ begin raise exception 'panne simulée'; end $$`));
    await db.execute(sql.raw(`create trigger test_panne_b before update on leads for each row when (old.reference = 'B') execute function test_panne_b()`));
    try {
      await expect(traiterTache(db, 'sla-sweep', {})).rejects.toThrow();
    } finally {
      await db.execute(sql.raw(`drop trigger test_panne_b on leads`));
    }
    const escalades = async () => (await db.select().from(leads)).filter((l) => l.escalatedAt).map((l) => l.reference).sort();
    expect(await escalades()).toEqual(['A', 'C']);
    await traiterTache(db, 'sla-sweep', {});
    expect(await escalades()).toEqual(['A', 'B', 'C']);
  });
});

describe('planifications (A09-10)', () => {
  it('Redis absent au démarrage, puis vidé en marche : elles reviennent', async () => {
    const url = await redisReserve(14);
    const redis = await mandataireRedis(url);
    const avant = env.REDIS_URL;
    const { fermerProducteur } = await import('../src/shared/jobs/producteur.js');
    await closeLeadsQueue();
    fermerProducteur();
    (env as { REDIS_URL: string }).REDIS_URL = redis.url;
    await redis.couper();
    const arreter = garderPlanifications({ reprise: 200, controle: 200 });
    try {
      await attendre(1500);
      await redis.retablir();
      const nombre = () => leadsQueue().getJobSchedulersCount().catch(() => 0);
      await jusqua('planifications enregistrées', async () => (await nombre()) >= 20, 30_000);
      const total = await nombre();
      await redisReserve(14); // Redis vidé
      await jusqua('planifications revenues', async () => (await nombre()) === total, 15_000);
    } finally {
      arreter();
      await closeLeadsQueue();
      fermerProducteur();
      (env as { REDIS_URL: string }).REDIS_URL = avant;
      await redis.fermer();
    }
  }, 90_000);
});
