import { isTest } from '../../config/env.js';

/**
 * Durée plancher des réponses publiques qui dépendent d'une adresse (B5, E6). Pour un compte existant, l'API lit la base et prépare
 * un e-mail ; pour une adresse inconnue, presque rien : la durée dirait si le compte existe. Le plancher dépasse largement le
 * travail habituel. `ms` à 0 en test.
 */
export const plancher = { ms: isTest ? 0 : 700 };

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** `succes: false` : seul un échec attend (un code juste n'a rien à cacher). */
export async function dureeUniforme<T>(travail: () => Promise<T>, opts: { succes: boolean } = { succes: true }): Promise<T> {
  const fin = Date.now() + plancher.ms;
  const attendre = async () => {
    const reste = fin - Date.now();
    if (reste > 0) await pause(reste);
  };
  let resultat: T;
  try {
    resultat = await travail();
  } catch (err) {
    await attendre();
    throw err;
  }
  if (opts.succes) await attendre();
  return resultat;
}
