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
  /** Mode de contact par défaut des nouvelles annonces : via l'équipe Wisal ou direct (téléphone visible). */
  'listings.defaultContactMode': { schema: z.enum(['wisal', 'direct']), default: 'wisal' as 'wisal' | 'direct' },
  /** Délai de premier contact (minutes ouvrées) par rubrique. */
  'leads.slaMinutes': {
    schema: z.record(z.string(), z.number().int().min(5).max(10_080)),
    default: {
      finance: 60,
      transfer: 60,
      immo: 240,
      equip: 240,
      career: 480,
      academy: 480,
      design: 240,
      build: 240,
      supply: 240,
      campus: 480,
      lab: 240,
      media: 480,
    } as Record<string, number>,
  },
  /** Heures ouvrées de l'équipe Wisal (heure du Maroc) et jours fériés. */
  'leads.businessHours': {
    schema: z.object({
      days: z.record(z.enum(['1', '2', '3', '4', '5', '6', '7']), z.tuple([z.number().min(0).max(24), z.number().min(0).max(24)])),
      holidays: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
      timeZone: z.string(),
    }),
    default: {
      days: { '1': [9, 18], '2': [9, 18], '3': [9, 18], '4': [9, 18], '5': [9, 18], '6': [9, 13] },
      holidays: [
        '2027-01-01', '2027-01-11', '2027-01-14', '2027-05-01', '2027-07-30', '2027-08-14',
        '2027-08-20', '2027-08-21', '2027-11-06', '2027-11-18',
      ],
      timeZone: 'Africa/Casablanca',
    } as { days: Partial<Record<'1' | '2' | '3' | '4' | '5' | '6' | '7', [number, number]>>; holidays: string[]; timeZone: string },
  },
  /** Adresses de l'équipe qui reçoivent les alertes de nouveaux leads et le résumé quotidien. */
  'leads.teamEmails': { schema: z.array(z.email()).max(50), default: [] as string[] },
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
