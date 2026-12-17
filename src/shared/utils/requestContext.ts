import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Contexte de la requête en cours (type de compte, double authentification), lisible partout sans le passer en paramètre.
 * Sert au contrôle de droits central : un membre de l'équipe sans double authentification ne garde aucun pouvoir « équipe ».
 */
export type RequestContext = { userId: string; kind: string; mfa: boolean };
export const requestContext = new AsyncLocalStorage<RequestContext>();
