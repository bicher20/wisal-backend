/**
 * Types de contenus ajoutés à la corbeille commune par ADMIN-CRUD-2 (produits Équipement et Fournitures,
 * événements Campus, fiches Aménagement / Travaux) : restauration et suppression définitive par type.
 */
import type { Db } from '../../db/client.js';
import type { contentTrash } from '../../db/schema.js';
import { catalogTrashHandlers } from './admin-content.catalog.js';
import { proTrashHandlers } from './admin-content.pros.js';

type Handler = {
  restore: (db: Db, id: string, actorId: string, ip?: string) => Promise<unknown>;
  purge: (db: Db, t: typeof contentTrash.$inferSelect, actorId: string | null, ip?: string) => Promise<void>;
};

export const MORE_TRASH_TYPES: Record<string, Handler> = { ...catalogTrashHandlers, ...proTrashHandlers };
