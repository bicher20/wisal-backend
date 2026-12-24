import { AsyncLocalStorage } from 'node:async_hooks';
import type { Db, DbOrTx } from '../db/client.js';

/** Transaction d'une écriture à clé d'envoi (envoi-unique.ts), lue par les services sans changer leurs paramètres. N'importe pas la base. */
export type Suite = { faire: (db: Db) => Promise<unknown>; obligatoire: boolean };
export type Courante = { tx: DbOrTx; suites: Suite[]; ouverte: boolean };
export const contexte = new AsyncLocalStorage<Courante>();

const courante = () => {
  const c = contexte.getStore();
  return c?.ouverte ? c : undefined;
};

/** Transaction en cours, si l'appelant s'exécute dans une écriture à clé. */
export const transactionEnvoi = (): DbOrTx | undefined => courante()?.tx;

/**
 * Exécute `faire` une fois l'écriture validée : tout de suite sans clé d'envoi, après la validation avec. Pour ce qui sort de la base
 * (file, site à rafraîchir) ou dont l'échec est toléré : une erreur SQL avalée annulerait sinon toute la transaction.
 * `obligatoire` : un échec est rendu à la personne et libère la clé ; seulement si refaire l'écriture est sans danger.
 */
export async function apresValidation(db: Db, faire: (db: Db) => Promise<unknown>, obligatoire = false): Promise<void> {
  const c = courante();
  if (c) c.suites.push({ faire, obligatoire });
  else await faire(db);
}

/** Même chose pour qui se sait déjà dans une écriture à clé (`transactionEnvoi` non vide). */
export const apresEnvoi = (faire: (db: Db) => Promise<unknown>, obligatoire: boolean): void => void courante()?.suites.push({ faire, obligatoire });
