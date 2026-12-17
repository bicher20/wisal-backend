import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { DbOrTx } from '../../db/client.js';
import { settings } from '../../db/schema.js';

/**
 * Réglages modifiables par l'équipe Wisal. Chaque clé a un schéma et une valeur par défaut :
 * une valeur absente en base = valeur par défaut. Ajouter une clé ici suffit à la rendre réglable.
 */
export const SETTINGS = {
  'credits.welcome': { schema: z.number().int().min(0).max(1000), default: 5 },
  'credits.referral.sponsor': { schema: z.number().int().min(0).max(1000), default: 3 },
  'credits.referral.referee': { schema: z.number().int().min(0).max(1000), default: 2 },
  'organizations.autoPublishAfterApproval': { schema: z.boolean(), default: true },
} as const;

export type SettingKey = keyof typeof SETTINGS;
export type SettingValue<K extends SettingKey> = z.infer<(typeof SETTINGS)[K]['schema']>;

export async function getSetting<K extends SettingKey>(db: DbOrTx, key: K): Promise<SettingValue<K>> {
  const def = SETTINGS[key];
  const [row] = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, key));
  if (!row) return def.default as SettingValue<K>;
  const parsed = def.schema.safeParse(row.value);
  return (parsed.success ? parsed.data : def.default) as SettingValue<K>;
}

export async function setSetting<K extends SettingKey>(
  db: DbOrTx,
  key: K,
  value: unknown,
  actorId: string,
): Promise<SettingValue<K>> {
  const parsed = SETTINGS[key].schema.parse(value) as SettingValue<K>;
  await db
    .insert(settings)
    .values({ key, value: parsed, updatedById: actorId })
    .onConflictDoUpdate({ target: settings.key, set: { value: parsed, updatedById: actorId } });
  return parsed;
}
