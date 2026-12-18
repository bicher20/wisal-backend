import type { Request } from 'express';

/**
 * Vérification d'existence faite par le proxy du site avant le rendu (vrai 404, #42) : en-tête `X-Wisal-Probe: 1`.
 * Ne doit avoir aucun effet de bord (pas de vue comptée).
 */
export const isExistenceProbe = (req: Request) => req.get('x-wisal-probe') === '1';
