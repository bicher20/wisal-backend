/**
 * Signal de santé du worker (A09-4, décision du 23/12/2026). Le worker n'a aucune adresse : toutes les 15 secondes il évalue
 * sa progression et, seulement si tout avance, réécrit un fichier (sonde Docker : date de modification) et une clé Redis
 * (lue par /health/ready de l'API). Un worker bloqué ou coupé de ses dépendances cesse donc d'actualiser le témoin.
 *
 * Preuves de progression, jamais la seule présence du processus :
 * - outbox : fin d'une passe dont les transactions ont abouti, même avec des messages en échec ;
 * - file `leads` : tâche « battement » planifiée chaque minute et exécutée par le consommateur ;
 * - autres files : si des tâches attendent, l'une d'elles a commencé ou fini récemment. Une file vide est saine ;
 * - une tâche longue est un travail en cours. Au-delà de la durée maximale de sa file, elle est signalée au journal ; elle ne
 *   compte comme un blocage que si tous les emplacements sont dans ce cas : relancer couperait la tâche et la reprendrait.
 */
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { redis } from '../../shared/jobs/redis.js';
import { logger } from '../../shared/utils/logger.js';

/** `/tmp/worker-sante` dans le conteneur (tmpfs) : chemin attendu par la sonde du compose. */
export const FICHIER_TEMOIN = path.join(tmpdir(), 'worker-sante');
export const CLE_TEMOIN = 'wisal:worker:sante';
export const TEMOIN_EXPIRATION_S = 180;
const PERIODE_MS = 15_000;
/** Blocage confirmé depuis ce temps, base et Redis joignables : le worker s'arrête, Docker le relance. */
const RELANCE_MS = 15 * 60_000;

const MIN = 60_000;
export const SEUIL_OUTBOX_MS = 3 * MIN;
export type FileSuivie = { nom: string; concurrence: number; seuilMs: number; tacheMaxMs: number; battement?: boolean };

export type EtatWorker = 'demarrage' | 'ok' | 'bloque' | 'dependance' | 'arret';
export type Evaluation = { etat: EtatWorker; raisons: string[] };

type Suivi = { f: FileSuivie; actives: Map<number, { nom: string; depuis: number }>; progres: number; attenteDepuis: number | null };

/** Suivi en mémoire et évaluation (sans accès réseau : testable avec une horloge fictive). */
export class SuiviWorker {
  private readonly debutA: number;
  private outboxA: number | null = null;
  private battementA: number | null = null;
  private readonly files = new Map<string, Suivi>();
  private numero = 0;

  constructor(
    files: FileSuivie[],
    private readonly horloge: () => number = Date.now,
  ) {
    this.debutA = horloge();
    for (const f of files) this.files.set(f.nom, { f, actives: new Map(), progres: this.debutA, attenteDepuis: null });
  }

  passeOutbox(): void {
    this.outboxA = this.horloge();
  }

  battement(): void {
    this.battementA = this.horloge();
  }

  /** Enveloppe le traitement d'une file : début et fin de chaque tâche, quelle que soit son issue (report compris). */
  suivre<A extends unknown[], R>(nom: string, tache: (...a: A) => string, traiter: (...a: A) => Promise<R>): (...a: A) => Promise<R> {
    const s = this.files.get(nom)!;
    return async (...a: A) => {
      const id = ++this.numero;
      s.progres = this.horloge();
      s.actives.set(id, { nom: tache(...a), depuis: s.progres });
      try {
        return await traiter(...a);
      } finally {
        s.actives.delete(id);
        s.progres = this.horloge();
      }
    };
  }

  /** Tâches en cours (journal de l'arrêt forcé). */
  enCours(): string[] {
    return [...this.files.values()].flatMap((s) => [...s.actives.values()].map((t) => `${s.f.nom}:${t.nom}`));
  }

  private longues(s: Suivi): string[] {
    const t = this.horloge();
    return [...s.actives.values()].filter((a) => t - a.depuis > s.f.tacheMaxMs).map((a) => `${s.f.nom} : tâche « ${a.nom} » en cours depuis ${Math.round((t - a.depuis) / MIN)} min`);
  }

  /** Tâches au-delà de la durée prévue pour leur file. */
  tropLongues(): string[] {
    return [...this.files.values()].flatMap((s) => this.longues(s));
  }

  /** `enAttente` : nombre de tâches prêtes par file, lu dans Redis à l'instant. */
  evaluer(enAttente: Record<string, number>): Evaluation {
    const t = this.horloge();
    const raisons: string[] = [];
    if (t - (this.outboxA ?? this.debutA) > SEUIL_OUTBOX_MS) raisons.push('outbox : aucune passe terminée');
    for (const s of this.files.values()) {
      const longues = this.longues(s);
      if (longues.length >= s.f.concurrence) raisons.push(...longues);
      const occupee = s.actives.size >= s.f.concurrence;
      if (s.f.battement) {
        if (!occupee && t - (this.battementA ?? this.debutA) > s.f.seuilMs) raisons.push(`${s.f.nom} : battement non exécuté`);
        continue;
      }
      if (!enAttente[s.f.nom]) s.attenteDepuis = null;
      else {
        s.attenteDepuis ??= t;
        if (s.actives.size === 0 && t - Math.max(s.progres, s.attenteDepuis) > s.f.seuilMs) raisons.push(`${s.f.nom} : ${enAttente[s.f.nom]} tâche(s) en attente, aucune prise`);
      }
    }
    if (raisons.length) return { etat: 'bloque', raisons };
    const battementRequis = [...this.files.values()].some((s) => s.f.battement);
    return { etat: this.outboxA === null || (battementRequis && this.battementA === null) ? 'demarrage' : 'ok', raisons };
  }
}

type Options = {
  suivi: SuiviWorker;
  /** Tâches prêtes par file ; doit rejeter si Redis ne répond pas. */
  enAttente: () => Promise<Record<string, number>>;
  /** Base et Redis répondent (avant une relance). */
  dependances: () => Promise<boolean>;
  /** Blocage confirmé : arrêt du processus. */
  relancer: (raisons: string[]) => void;
  fichier?: string;
  /** Tests : écriture retardée. */
  ecrire?: (fichier: string) => Promise<void>;
  publier?: (etat: EtatWorker) => Promise<unknown>;
  horloge?: () => number;
  relanceMs?: number;
};

const publierRedis = (etat: EtatWorker) => redis.set(CLE_TEMOIN, JSON.stringify({ etat, a: new Date().toISOString() }), 'EX', TEMOIN_EXPIRATION_S);

/** Écrit, retire et publie le témoin selon l'évaluation. */
export class TemoinWorker {
  private minuterie: NodeJS.Timeout | undefined;
  private dernier: EtatWorker | null = null;
  private bloqueDepuis: number | null = null;
  private arrete = false;
  private longues = 0;
  /** Fin de la passe en cours : les passes et l'arrêt attendent leur tour. */
  private enCours: Promise<unknown> = Promise.resolve();
  private readonly fichier: string;
  private readonly publier: (etat: EtatWorker) => Promise<unknown>;
  private readonly horloge: () => number;

  constructor(private readonly o: Options) {
    this.fichier = o.fichier ?? FICHIER_TEMOIN;
    this.publier = o.publier ?? publierRedis;
    this.horloge = o.horloge ?? Date.now;
  }

  /** Efface le témoin d'une exécution précédente, puis surveille. */
  async demarrer(): Promise<void> {
    await this.effacer();
    await this.annoncer('demarrage', []);
    const boucle = async () => {
      await this.passer().catch((err: unknown) => logger.error({ err }, 'Témoin du worker'));
      if (!this.arrete) this.minuterie = setTimeout(() => void boucle(), this.dernier === 'ok' ? PERIODE_MS : 2000);
    };
    void boucle();
  }

  /** Une passe à la fois : deux passes mêlées pourraient effacer le témoin que l'autre vient d'écrire. */
  passer(): Promise<EtatWorker> {
    const passe = this.enCours.then(() => this.unePasse());
    this.enCours = passe.catch(() => undefined);
    return passe;
  }

  private async unePasse(): Promise<EtatWorker> {
    if (this.arrete) return 'arret';
    let e: Evaluation;
    try {
      e = this.o.suivi.evaluer(await this.o.enAttente());
    } catch {
      // Redis ne répond pas : le worker ne peut rien consommer. Le témoin n'est plus actualisé, sans relance inutile
      e = { etat: 'dependance', raisons: ['Redis ne répond pas'] };
    }
    if (this.arrete) return 'arret';
    if (e.etat === 'ok') await (this.o.ecrire ?? ((f) => writeFile(f, new Date().toISOString())))(this.fichier).catch((err: unknown) => logger.error({ err }, 'Témoin du worker non écrit'));
    else if (e.etat !== 'dependance') await this.effacer();
    await this.annoncer(e.etat, e.raisons);
    const longues = this.o.suivi.tropLongues();
    if (longues.length > this.longues) logger.error({ longues }, 'Tâche plus longue que prévu');
    this.longues = longues.length;
    // Base ou Redis en panne : le blocage vient d'elles. Le délai repart de zéro à leur retour
    if (e.etat !== 'bloque' || !(await this.o.dependances())) this.bloqueDepuis = null;
    else {
      this.bloqueDepuis ??= this.horloge();
      if (this.horloge() - this.bloqueDepuis >= (this.o.relanceMs ?? RELANCE_MS)) this.o.relancer(e.raisons);
    }
    return e.etat;
  }

  /** Dès le signal d'arrêt : plus aucun témoin « sain », même si une passe était en train de l'écrire. */
  async arreter(): Promise<void> {
    this.arrete = true;
    clearTimeout(this.minuterie);
    await this.effacer(); // tout de suite, au cas où la passe en cours tarde
    await this.enCours;
    await this.effacer();
    await this.annoncer('arret', []);
  }

  private async effacer() {
    await rm(this.fichier, { force: true }).catch((err: unknown) => logger.error({ err }, 'Témoin du worker non effacé'));
  }

  private async annoncer(etat: EtatWorker, raisons: string[]) {
    if (etat !== this.dernier) logger[etat === 'bloque' || etat === 'dependance' ? 'error' : 'info']({ etat, avant: this.dernier, raisons }, 'Santé du worker');
    this.dernier = etat;
    let minuterie: NodeJS.Timeout | undefined;
    await Promise.race([this.publier(etat), new Promise((_r, rejeter) => (minuterie = setTimeout(() => rejeter(new Error('délai dépassé')), 2000)))])
      .catch((err: unknown) => logger.debug({ err }, 'Témoin du worker non publié'))
      .finally(() => clearTimeout(minuterie));
  }
}

/** Côté API : le worker s'est déclaré sain il y a moins de trois minutes. */
export async function workerSain(): Promise<boolean> {
  const brut = await redis.get(CLE_TEMOIN);
  return brut !== null && (JSON.parse(brut) as { etat?: string }).etat === 'ok';
}
