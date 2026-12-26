/** Codes d'une base injoignable, qui redémarre, saturée ou trop lente (PostgreSQL et réseau). */
const CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'EHOSTUNREACH', 'ENOTFOUND', 'EAI_AGAIN', '57P01', '57P02', '57P03', '57014', '53300', '55000', '08000', '08001', '08003', '08004', '08006']);
/** Erreurs du pilote `pg`, sans code. */
const MESSAGES = /^(Query read timeout|timeout exceeded when trying to connect|Connection terminated|Client has encountered a connection error|Client was closed)/;

/**
 * Vrai si l'erreur vient d'une panne de la base, et non de la requête : la personne reçoit 503 « réessayez », pas une erreur interne (T4).
 * La cause est cherchée sous l'erreur de Drizzle. 55000 : base qui n'accepte plus de connexion (restauration, coupure voulue).
 */
export function panneBase(err: unknown): boolean {
  for (let e = err, i = 0; e instanceof Error && i < 4; e = e.cause, i++) {
    if (CODES.has(String((e as { code?: unknown }).code)) || MESSAGES.test(e.message)) return true;
  }
  return false;
}
