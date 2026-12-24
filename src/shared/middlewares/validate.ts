import type { RequestHandler } from 'express';
import type { z } from 'zod';

export type Schemas = { body?: z.ZodType; query?: z.ZodType; params?: z.ZodType };

/** Schémas d'un middleware `validate`, lus par le générateur du contrat d'API (scripts/api-contrat.ts). */
const declares = new WeakMap<object, Schemas>();
export const schemasDe = (middleware: object): Schemas | undefined => declares.get(middleware);

/**
 * Valide et remplace body / query / params par leur version nettoyée.
 * Les clés inconnues sont retirées (schémas stricts recommandés).
 */
export function validate(schemas: Schemas): RequestHandler {
  const middleware: RequestHandler = (req, _res, next) => {
    if (schemas.body) req.body = schemas.body.parse(req.body ?? {});
    if (schemas.params) req.params = schemas.params.parse(req.params) as typeof req.params;
    if (schemas.query) {
      // Express 5 : req.query est en lecture seule, on expose la version validée à part
      req.validatedQuery = schemas.query.parse(req.query);
    }
    next();
  };
  declares.set(middleware, schemas);
  return middleware;
}
