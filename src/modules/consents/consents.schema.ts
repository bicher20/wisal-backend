import { z } from 'zod';

const version = z.string().regex(/^[a-f0-9]{64}$/);

/** `consentVersion` : empreinte du texte et du nom affichés pour CE partenaire, rendue avec eux par l'API. */
export const grantSchema = z.strictObject({ partnerId: z.uuid(), consentVersion: version });

/**
 * Champ d'accord commun à tous les formulaires de demande : partenaires cochés, chacun avec l'empreinte de ce qui a été lu. Absent (ancien
 * site) : les accords déjà donnés ne changent pas. Liste vide : aucun accord.
 */
export const partnerShareFields = { partnerConsents: z.array(grantSchema).max(20).optional() };

/** Projet de cabinet auquel rattacher la demande : celui du compte connecté, non archivé ; sinon 404 et rien n'est créé. */
export const cabinetProjectField = { cabinetProjectId: z.uuid().optional() };

/** Professionnels souhaités (Aménagement, Travaux) acceptés dès le formulaire. */
export const professionalConsentSchema = z.strictObject({ profileId: z.uuid(), consentVersion: version });
const ids = z.array(z.uuid()).min(1).max(3);
export const professionalsQuery = z.object({ profileId: z.preprocess((v) => (Array.isArray(v) ? v : [v]), ids) });
export const consentRequestSchema = z.strictObject({ partnerId: z.uuid() });

const token = z.string().trim().min(20).max(600);
export const linkSchema = z.strictObject({ token });
export const linkGrantSchema = z.strictObject({ token, partnerId: z.uuid(), consentVersion: version });
/** `partnerId` nul : tous les accords, ancien accord général compris. */
export const linkWithdrawSchema = z.strictObject({ token, partnerId: z.uuid().nullable() });
