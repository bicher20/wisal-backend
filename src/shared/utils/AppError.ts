/** Erreur métier : son message est montré au client. Toute autre erreur devient « Erreur interne ». */
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }

  static badRequest(code: string, message: string, details?: unknown) {
    return new AppError(400, code, message, details);
  }
  static unauthorized(message = 'Authentification requise.') {
    return new AppError(401, 'UNAUTHORIZED', message);
  }
  static forbidden(message = 'Accès refusé.') {
    return new AppError(403, 'FORBIDDEN', message);
  }
  static notFound(message = 'Ressource introuvable.') {
    return new AppError(404, 'NOT_FOUND', message);
  }
  static conflict(code: string, message: string) {
    return new AppError(409, code, message);
  }
  static tooMany(message = 'Trop de tentatives. Réessayez plus tard.') {
    return new AppError(429, 'TOO_MANY_REQUESTS', message);
  }
}
