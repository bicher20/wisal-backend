import { AsyncLocalStorage } from 'node:async_hooks';
import type { Db, DbOrTx } from '../db/client.js';

/** Transaction d'une écriture à clé d'envoi (envoi-unique.ts), lue par les services sans changer leurs paramètres. N'importe pas la base. */
/**
 * Échec d'une suite, une fois l'écriture validée. `journal` : seulement journalisé (la suite est reprise ailleurs, ou sans importance).
 * `refaire` : la réponse ne change pas, mais un second envoi de la même clé refait le geste. `obligatoire` : en plus, l'erreur est rendue.
 * Les deux derniers seulement si refaire l'écriture est sans danger (invitation, code).
 */
export type EchecSuite = 'journal' | 'refaire' | 'obligatoire';
export type Suite = { faire: (db: Db) => Promise<unknown>; echec: EchecSuite };
export type Courante = { tx: DbOrTx; suites: Suite[]; ouverte: boolean; reprise: boolean };
export const contexte = new AsyncLocalStorage<Courante>();

const courante = () => {
  const c = contexte.getStore();
  return c?.ouverte ? c : undefined;
};

/** Transaction en cours, si l'appelant s'exécute dans une écriture à clé. */
export const transactionEnvoi = (): DbOrTx | undefined => courante()?.tx;

/** Geste refait parce que son premier code ou lien n'est jamais parti : le délai entre deux codes ne s'applique pas. */
export const repriseEnvoi = (): boolean => courante()?.reprise ?? false;

/**
 * Exécute `faire` une fois l'écriture validée : tout de suite sans clé d'envoi, après la validation avec. Pour ce qui sort de la base
 * (file, site à rafraîchir) ou dont l'échec est toléré : une erreur SQL avalée annulerait sinon toute la transaction.
 */
export async function apresValidation(db: Db, faire: (db: Db) => Promise<unknown>, echec: EchecSuite = 'journal'): Promise<void> {
  const c = courante();
  if (c) c.suites.push({ faire, echec });
  else await faire(db);
}

/** Même chose pour qui se sait déjà dans une écriture à clé (`transactionEnvoi` non vide). */
export const apresEnvoi = (faire: (db: Db) => Promise<unknown>, echec: EchecSuite): void => void courante()?.suites.push({ faire, echec });
