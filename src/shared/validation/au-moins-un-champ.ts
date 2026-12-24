import { z } from 'zod';
import { vmsg } from './zod-fr.js';

/** Modification partielle : un corps sans aucun champ est refusé (400). La base, elle, échouerait faute de valeur à écrire (500). `updatedAt`, version lue, ne compte pas. */
export const auMoinsUnChamp = <S extends z.ZodType<object>>(schema: S) => schema.refine((v) => Object.entries(v).some(([k, x]) => k !== 'updatedAt' && x !== undefined), { error: () => vmsg('Aucune modification envoyée.') });
