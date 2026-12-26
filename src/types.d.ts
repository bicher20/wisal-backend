import 'express';

declare global {
  namespace Express {
    interface Request {
      /** Utilisateur authentifié (middleware requireAuth) */
      auth?: { userId: string; sessionId: string; kind: 'customer' | 'staff'; mfa: boolean };
      validatedQuery?: unknown;
      /** Clé d'envoi (middleware cleEnvoi) ; `null` : absente. */
      cleEnvoi?: string | null;
    }
  }
}
export {};
