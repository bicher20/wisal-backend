import { z } from 'zod';

const version = z.string().regex(/^[a-f0-9]{64}$/);

/**
 * Champs d'accord communs à tous les formulaires de demande : partenaires cochés et version du texte montré. Absents (ancien site) :
 * les accords déjà donnés ne changent pas. Liste vide : aucun accord.
 */
export const partnerShareFields = {
  partnerIds: z.array(z.uuid()).max(20).optional(),
  consentVersion: version.optional(),
};

export const grantSchema = z.strictObject({ partnerId: z.uuid(), consentVersion: version });
export const consentRequestSchema = z.strictObject({ partnerId: z.uuid() });

const token = z.string().trim().min(20).max(600);
export const linkSchema = z.strictObject({ token });
export const linkGrantSchema = z.strictObject({ token, partnerId: z.uuid(), consentVersion: version });
/** `partnerId` nul : tous les accords, ancien accord général compris. */
export const linkWithdrawSchema = z.strictObject({ token, partnerId: z.uuid().nullable() });
