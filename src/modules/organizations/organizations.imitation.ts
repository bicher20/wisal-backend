import { and, eq, ne, sql, type SQL } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.js';
import { organizations } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';

/** Lettres acceptées dans un nom de structure, et la lettre simple à laquelle elles ressemblent. */
const FROM = 'αβγδεικλνορτυχωμηɛɣɔəɓɗɖƙɲƴıơư';
const TO = 'abydeiklvoptuxwuneyoebddknyiou';
const SPECIAL = new RegExp(`[${FROM}]`, 'iu');
const skeleton = (value: SQL | string) => sql`translate(wisal_unaccent(lower(${value})), ${FROM}, ${TO})`;

/**
 * Nom accepté avec un symbole ou une lettre rare (« α-Dent »), mais qui se lit comme celui d'une structure vérifiée (« A-Dent ») : refusé
 * (Z4). Un homonyme en lettres simples reste permis : la vérification les départage.
 */
export async function assertNotImitating(db: DbOrTx, name: string, exceptId?: string): Promise<void> {
  if (!SPECIAL.test(name)) return;
  const [twin] = await db
    .select({ id: organizations.id })
    .from(organizations)
    .where(and(eq(organizations.verificationStatus, 'approved'), sql`${skeleton(sql`${organizations.name}`)} = ${skeleton(name)}`, exceptId ? ne(organizations.id, exceptId) : undefined))
    .limit(1);
  if (twin) throw AppError.conflict('NAME_IMITATES', 'Ce nom se lit comme celui d’une structure déjà vérifiée : écrivez-le autrement.');
}
