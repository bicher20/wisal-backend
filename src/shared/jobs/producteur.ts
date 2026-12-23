/**
 * Mise en file (côté producteur) : API, services et planifications. Une requête ne doit jamais attendre Redis.
 *
 * Les consommateurs (worker) gardent `bullConnection`, qui attend Redis sans limite. Les producteurs partagent une seule
 * connexion à échec rapide : pas de file hors ligne, chaque commande bornée, et un coupe-circuit qui fait échouer tout de
 * suite les mises en file suivantes (une demande envoie plusieurs e-mails : une seule attente au plus).
 * Une mise en file refusée lève `FileIndisponible` : à l'appelant de dire comment l'effet est repris (journal des e-mails,
 * balayage des délais, étiquettes gardées en mémoire…).
 */
import { Queue, type JobsOptions, type DefaultJobOptions } from 'bullmq';
import { Redis } from 'ioredis';
import { env } from '../../config/env.js';
import { logger } from '../utils/logger.js';

/** Délai maximal d'une mise en file, connexion comprise. */
export const DELAI_FILE_MS = 2000;
/** Après un échec, les mises en file échouent tout de suite pendant ce temps (sauf si Redis revient avant). */
const COUPURE_MS = 5000;

export class FileIndisponible extends Error {
  constructor(cause?: unknown) {
    super('File de tâches indisponible (Redis)', { cause });
    this.name = 'FileIndisponible';
  }
}

class DelaiDepasse extends Error {}

let connexion: Redis | undefined;
let coupeJusqua = 0;
let dernierJournal = 0;

function producteur(): Redis {
  if (connexion) return connexion;
  const c = new Redis(env.REDIS_URL, {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: DELAI_FILE_MS,
    commandTimeout: DELAI_FILE_MS,
    retryStrategy: (essai) => Math.min(essai * 200, 2000),
  });
  c.on('ready', () => (coupeJusqua = 0));
  c.on('error', (err) => {
    // Une ligne par minute au plus : la reconnexion échoue toutes les deux secondes pendant une panne
    if (Date.now() - dernierJournal < 60_000) return;
    dernierJournal = Date.now();
    logger.error({ err }, 'Redis injoignable : mises en file refusées');
  });
  return (connexion = c);
}

/** Attend une connexion prête, au plus `delaiMs`. */
async function pret(delaiMs: number): Promise<void> {
  const c = producteur();
  if (c.status === 'ready') return;
  await new Promise<void>((resolve, reject) => {
    const fini = (err?: Error) => {
      clearTimeout(minuterie);
      c.off('ready', ok);
      if (err) reject(err);
      else resolve();
    };
    const ok = () => fini();
    const minuterie = setTimeout(() => fini(new Error(`connexion non établie en ${delaiMs} ms`)), delaiMs);
    c.once('ready', ok);
    // « end » : connexion fermée par un arrêt précédent (tests) ; « wait » : jamais ouverte
    if (c.status === 'wait' || c.status === 'end') c.connect().catch(() => undefined);
  });
}

/** Attend `p` au plus le délai commun des mises en file (service qui reçoit sa mise en file en paramètre compris). */
export async function avantDelai<T>(p: Promise<T>, ms = DELAI_FILE_MS): Promise<T> {
  let minuterie: NodeJS.Timeout | undefined;
  const limite = new Promise<never>((_r, reject) => {
    minuterie = setTimeout(() => reject(new DelaiDepasse(`Mise en file : pas de réponse en ${ms} ms`)), ms);
  });
  return Promise.race([p, limite]).finally(() => clearTimeout(minuterie));
}

/** Redis répond, mais refuse tout travail (démarrage, mémoire pleine, lecture seule…). */
const REFUS_GENERAL = /^(LOADING|MASTERDOWN|CLUSTERDOWN|READONLY|OOM|MISCONF|BUSY|NOAUTH|WRONGPASS)\b/;
const PANNE_CONNEXION = /Command timed out|Connection is closed|Stream isn't writeable|max retries per request|ECONN|EPIPE|ETIMEDOUT|ENOTFOUND|EAI_AGAIN/i;

/** Vraie indisponibilité de Redis, à distinguer d'une erreur propre à la tâche (argument, identifiant, type de clé). */
function redisEnPanne(err: unknown): boolean {
  if (connexion?.status !== 'ready') return true;
  const e = err as { message?: string; code?: string };
  return err instanceof DelaiDepasse || REFUS_GENERAL.test(e?.message ?? '') || PANNE_CONNEXION.test(`${e?.code ?? ''} ${e?.message ?? ''}`);
}

/**
 * Exécute une action de file dans un délai borné ; lève `FileIndisponible` si Redis ne répond pas. Une erreur propre à
 * l'action est rendue telle quelle, sans couper les autres mises en file.
 */
export async function borner<T>(action: () => Promise<T>, delaiMs = DELAI_FILE_MS): Promise<T> {
  if (Date.now() < coupeJusqua) throw new FileIndisponible();
  const fin = Date.now() + delaiMs;
  try {
    await pret(delaiMs);
    return await avantDelai(action(), Math.max(1, fin - Date.now()));
  } catch (err) {
    if (!redisEnPanne(err)) throw err;
    coupeJusqua = Date.now() + COUPURE_MS;
    throw new FileIndisponible(err);
  }
}

/** File côté producteur, créée au premier usage. */
export class FileProductrice {
  private queue: Queue | undefined;
  constructor(
    private readonly nom: string,
    private readonly options: DefaultJobOptions,
  ) {}

  /** File BullMQ (lecture, planifications). Recréée si sa préparation a échoué : BullMQ garde sinon l'échec pour toujours. */
  get(): Queue {
    if (this.queue) return this.queue;
    const q = new Queue(this.nom, { connection: producteur(), defaultJobOptions: this.options });
    q.on('error', () => undefined); // déjà journalisé par la connexion partagée
    q.waitUntilReady().catch(() => {
      if (this.queue === q) this.queue = undefined;
    });
    return (this.queue = q);
  }

  /** Ajoute une tâche ; lève `FileIndisponible` en deux secondes au plus si Redis ne répond pas. */
  async ajouter(tache: string, data: unknown, opts: JobsOptions = {}): Promise<void> {
    await borner(() => this.get().add(tache, data, opts));
  }

  async fermer(): Promise<void> {
    const q = this.queue;
    this.queue = undefined;
    await q?.close().catch(() => undefined);
  }
}

/** À l'arrêt, après la fermeture des files. */
export function fermerProducteur(): void {
  connexion?.disconnect();
  connexion = undefined;
}
