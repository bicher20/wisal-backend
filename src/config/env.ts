import 'dotenv/config';
import { z } from 'zod';

/**
 * Variables d'environnement validées au démarrage.
 * Une variable manquante ou invalide arrête le processus immédiatement.
 */
const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(4000),
    WEB_URL: z.url(),
    ADMIN_URL: z.url(),
    COOKIE_DOMAIN: z.string().optional().transform((v) => (v ? v : undefined)),
    /**
     * Jeton partagé avec le serveur du site (rendu côté serveur) : ses requêtes portent l'en-tête
     * X-Wisal-Internal et échappent à la limite globale (elles viennent toutes de la même IP).
     */
    API_INTERNAL_TOKEN: z.string().min(32, 'API_INTERNAL_TOKEN : 32 caractères minimum').optional().or(z.literal('').transform(() => undefined)),
    /**
     * Nombre de proxys de confiance devant l'API (Express « trust proxy »). Production : 1 (Caddy).
     * L'IP du visiteur est lue dans X-Forwarded-For uniquement au-delà de ces proxys.
     */
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
    /** Revalidation immédiate du site après publication d'un contenu (route /api/revalidate du site). */
    SITE_REVALIDATE_URL: z.url().optional().or(z.literal('').transform(() => undefined)),
    REVALIDATE_TOKEN: z.string().min(32, 'REVALIDATE_TOKEN : 32 caractères minimum').optional().or(z.literal('').transform(() => undefined)),

    DATABASE_URL: z.string().startsWith('postgres'),
    REDIS_URL: z.string().startsWith('redis'),

    JWT_SECRET: z.string().min(32, 'JWT_SECRET : 32 caractères minimum'),
    TOKEN_PEPPER: z.string().min(32, 'TOKEN_PEPPER : 32 caractères minimum'),

    RESEND_API_KEY: z.string().optional().transform((v) => (v ? v : undefined)),
    EMAIL_FROM: z.string().default('Wisal <noreply@mail.wisal.ma>'),

    OPENFGA_API_URL: z.url(),
    OPENFGA_API_TOKEN: z.string().optional().transform((v) => (v ? v : undefined)),
    OPENFGA_STORE_ID: z.string().optional().transform((v) => (v ? v : undefined)),
    OPENFGA_MODEL_ID: z.string().optional().transform((v) => (v ? v : undefined)),

    /** Antivirus ClamAV (démon clamd, port 3310). Obligatoire en production pour les documents privés. */
    CLAMAV_HOST: z.string().optional().transform((v) => (v ? v : undefined)),
    CLAMAV_PORT: z.coerce.number().int().default(3310),
    // Adresse publique de l API (rappels et retours de la banque CMI) — obligatoire pour activer le paiement par carte
    API_PUBLIC_URL: z.url().optional(),
    // Paiement CMI : identifiants fournis par le CMI au client (contrat). Sans eux, le paiement par carte est désactivé.
    CMI_CLIENT_ID: z.string().optional().transform((v) => (v ? v : undefined)),
    CMI_STORE_KEY: z.string().optional().transform((v) => (v ? v : undefined)),
    CMI_GATEWAY_URL: z.url().default('https://testpayment.cmi.co.ma/fim/est3Dgate'),
    CMI_TEST_MODE: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
    /** « POSTAUTH » (capture immédiate d'une pré-autorisation) ou « APPROVED » selon le contrat CMI. */
    CMI_CALLBACK_RESPONSE: z.enum(['POSTAUTH', 'APPROVED']).default('POSTAUTH'),
    /** Connexion Google : identifiant client OAuth (public). Sans lui, le bouton Google est désactivé. */
    GOOGLE_CLIENT_ID: z.string().optional().transform((v) => (v ? v : undefined)),
    GOOGLE_JWKS_URL: z.url().default('https://www.googleapis.com/oauth2/v3/certs'),
    STORAGE_DRIVER: z.enum(['local']).default('local'),
    STORAGE_LOCAL_ROOT: z.string().default('./storage'),
    MEDIA_PUBLIC_URL: z.url(),
  })
  .superRefine((v, ctx) => {
    if (v.NODE_ENV === 'production' && !v.RESEND_API_KEY) {
      ctx.addIssue({ code: 'custom', path: ['RESEND_API_KEY'], message: 'obligatoire en production' });
    }
    if (v.NODE_ENV === 'production' && !v.CLAMAV_HOST) {
      ctx.addIssue({ code: 'custom', path: ['CLAMAV_HOST'], message: 'obligatoire en production (antivirus des documents)' });
    }
  });

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  // Le logger dépend de cette config : sortie brute volontaire.
  process.stderr.write(`Configuration invalide :\n${z.prettifyError(parsed.error)}\n`);
  process.exit(1);
}

export const env = parsed.data;
export const isProd = env.NODE_ENV === 'production';
export const isTest = env.NODE_ENV === 'test';
