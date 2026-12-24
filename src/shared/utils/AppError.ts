import { Msg } from './message.js';

/**
 * Erreur métier : son message est montré au client. Toute autre erreur devient « Erreur interne ».
 * Le texte par défaut (ou le gabarit `fmt(...)`) est la clé du dictionnaire des messages : l'équipe peut le reformuler
 * dans l'admin (le code d'erreur, lui, reste stable pour le site et les intégrations).
 */
export class AppError extends Error {
  /** Gabarit du message (texte par défaut) et variables, pour la traduction par le dictionnaire. */
  readonly template: string;
  readonly vars: Record<string, string | number> | undefined;
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string | Msg,
    public readonly details?: unknown,
  ) {
    super(String(message));
    this.name = 'AppError';
    this.template = message instanceof Msg ? message.template : message;
    this.vars = message instanceof Msg ? message.vars : undefined;
  }

  static badRequest(code: string, message: string | Msg, details?: unknown) {
    return new AppError(400, code, message, details);
  }
  static unauthorized(message: string | Msg = 'Authentification requise.') {
    return new AppError(401, 'UNAUTHORIZED', message);
  }
  static forbidden(message: string | Msg = 'Accès refusé.') {
    return new AppError(403, 'FORBIDDEN', message);
  }
  static notFound(message: string | Msg = 'Ressource introuvable.') {
    return new AppError(404, 'NOT_FOUND', message);
  }
  static conflict(code: string, message: string | Msg) {
    return new AppError(409, code, message);
  }
  static tooMany(message: string | Msg = 'Trop de tentatives. Réessayez plus tard.') {
    return new AppError(429, 'TOO_MANY_REQUESTS', message);
  }
}

/** Dépendance arrêtée (base, droits) : l'accès reste refusé, la session et la saisie restent en place. */
export const indisponible = () => new AppError(503, 'SERVICE_UNAVAILABLE', 'Service momentanément indisponible. Réessayez dans quelques instants.');
