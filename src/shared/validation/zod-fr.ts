/**
 * Messages de validation en français (constats parcours-09 et admin-07 du 19/12/2026) : plus aucun message Zod anglais
 * (« Too small: expected number to be >=1990 ») renvoyé au site ou à l'admin.
 *
 * - Un message écrit dans un schéma (`.min(3, '…')`, `.refine(…, '…')`) reste prioritaire ;
 * - sinon, message générique français ci-dessous, modifiable dans l'admin (groupe « Messages d'erreur » : chaque
 *   `vmsg('…')` est extrait par scripts/errors-extract.ts, code VALIDATION_ERROR) ;
 * - sinon, traduction française officielle de Zod (`z.locales.fr()`).
 * Installé une fois au démarrage de l'API, du worker et des scripts (import de ce module pour son effet).
 */
import { z } from 'zod';
import { errorMessage } from '../../modules/content/content.service.js';

/** Message de validation modifiable dans l'admin (gabarit + variables, comme fmt()). */
export function vmsg(template: string, vars?: Record<string, string | number>): string {
  try {
    return errorMessage(template, vars);
  } catch {
    return vars ? template.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : template;
  }
}

const num = (n: unknown) => (typeof n === 'number' || typeof n === 'bigint' ? new Intl.NumberFormat('fr-FR').format(n).replace(/\u202f/g, ' ') : String(n));
const day = (n: unknown) => new Date(Number(n)).toLocaleDateString('fr-FR', { timeZone: 'Africa/Casablanca' });

type Issue = z.core.$ZodRawIssue;

export function frenchMessage(iss: Issue): string | undefined {
  switch (iss.code) {
    case 'invalid_type':
      if (iss.input === undefined || iss.input === null) return vmsg('Champ obligatoire.');
      if (iss.expected === 'int') return vmsg('Nombre entier attendu.');
      if (iss.expected === 'number' || iss.expected === 'bigint') return vmsg('Nombre attendu.');
      if (iss.expected === 'date') return vmsg('Date invalide.');
      return vmsg('Valeur invalide.');
    case 'too_small': {
      const min = iss.minimum;
      if (iss.origin === 'string') return Number(min) <= 1 ? vmsg('Champ obligatoire.') : vmsg('Au moins {min} caractères.', { min: num(min) });
      if (iss.origin === 'array' || iss.origin === 'set') return vmsg('Au moins {min} élément(s).', { min: num(min) });
      if (iss.origin === 'date') return vmsg('La date doit être au plus tôt le {min}.', { min: day(min) });
      return iss.inclusive ? vmsg('La valeur doit être supérieure ou égale à {min}.', { min: num(min) }) : vmsg('La valeur doit être supérieure à {min}.', { min: num(min) });
    }
    case 'too_big': {
      const max = iss.maximum;
      if (iss.origin === 'string') return vmsg('{max} caractères au maximum.', { max: num(max) });
      if (iss.origin === 'array' || iss.origin === 'set') return vmsg('{max} élément(s) au maximum.', { max: num(max) });
      if (iss.origin === 'date') return vmsg('La date doit être au plus tard le {max}.', { max: day(max) });
      return iss.inclusive ? vmsg('La valeur doit être inférieure ou égale à {max}.', { max: num(max) }) : vmsg('La valeur doit être inférieure à {max}.', { max: num(max) });
    }
    case 'invalid_format':
      if (iss.format === 'email') return vmsg('Adresse e-mail invalide.');
      if (iss.format === 'url') return vmsg('Adresse web invalide.');
      if (iss.format === 'uuid' || iss.format === 'guid') return vmsg('Identifiant invalide.');
      if (iss.format === 'date' || iss.format === 'datetime' || iss.format === 'time') return vmsg('Date invalide.');
      return vmsg('Format invalide.');
    case 'invalid_value':
      if (iss.values.length === 1 && typeof iss.values[0] === 'string') return vmsg('Recopiez exactement : « {valeur} ».', { valeur: iss.values[0] });
      return vmsg('Choix non autorisé.');
    case 'unrecognized_keys':
      return vmsg('Champ non autorisé : {champs}.', { champs: iss.keys.join(', ') });
    case 'not_multiple_of':
      return vmsg('La valeur doit être un multiple de {pas}.', { pas: num(iss.divisor) });
    default:
      return undefined; // traduction française de Zod
  }
}

const fr = z.locales.fr();
z.config({ ...fr, customError: (iss) => frenchMessage(iss) });
