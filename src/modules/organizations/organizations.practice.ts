import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.js';
import { users } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { sameName } from '../../shared/validation/noms.js';
import { noticeIdentity, reportIdentityChange } from './organizations.identity.js';

/** Date de modification d'un compte gardée : elle est la version lue par l'équipe, et ne change qu'avec un champ qu'elle voit (Y2). */
export const KEEP_VERSION = { updatedAt: sql`${users.updatedAt}` };

/** Verrou d'un compte dont on change l'identité ; « no key » : un avis écrit à cette personne pendant ce temps n'attend pas (Y1). */
// rien-en-dur: mode de verrou PostgreSQL, jamais affiché
export const LOCK_PERSON = 'no key update' as const;

/** Relu sous verrou : le compte a pu être supprimé depuis sa lecture ; écrire par-dessus rétablirait des données effacées. */
export async function assertNotErased(tx: DbOrTx, id: string) {
  const [u] = await tx.select({ deletedAt: users.deletionRequestedAt }).from(users).where(eq(users.id, id)).for(LOCK_PERSON);
  if (!u || u.deletedAt) throw AppError.conflict('ERASED', 'Ce compte a été anonymisé.');
}

/** Ce que la vérification d'un praticien atteste. */
export const practitionerIdentity = (u: { firstName: string; lastName: string; professionalNumber: string | null }, city: string | null) => ({ firstName: u.firstName, lastName: u.lastName, professionalNumber: u.professionalNumber, city });
/** Ville d'exercice : celle du premier cabinet dont la personne est propriétaire. */
export const practiceCity = sql<string | null>`(select o.city from memberships m join organizations o on o.id = m.organization_id where m.user_id = "users"."id" and m.role = 'owner' and o.type = 'cabinet' order by m.created_at, o.id limit 1)`;
export const practiceCityOf = async (db: DbOrTx, userId: string) => (await db.select({ city: practiceCity }).from(users).where(eq(users.id, userId)))[0]?.city ?? null;

export const ownersOf = (orgId: string) => sql`exists (select 1 from memberships o where o.user_id = ${users.id} and o.organization_id = ${orgId} and o.role = 'owner')`;

type Practitioner = typeof users.$inferSelect;
/**
 * Praticiens vérifiés ou en cours de vérification, verrouillés avant un changement de cabinet : une décision attend. Ordre des verrous,
 * partout : personnes, puis partenaires de la structure (`lockPartnersOf`), puis structure, puis fiches. Verrou « no key » : un avis écrit à cette personne par une décision en cours sur une de
 * ses fiches n'attend pas, donc aucun interblocage (Y1).
 */
export const lockPractitioners = (tx: DbOrTx, who: SQL): Promise<Practitioner[]> => tx.select().from(users).where(and(who, inArray(users.professionalVerification, ['approved', 'pending']))).orderBy(users.id).for(LOCK_PERSON);

export type Practice = { u: Practitioner; city: string | null };
/** Leur ville d'exercice, à lire une fois la structure verrouillée. */
export async function practicesOf(tx: DbOrTx, people: Practitioner[]): Promise<Practice[]> {
  const out = [];
  for (const u of people) out.push({ u, city: await practiceCityOf(tx, u.id) });
  return out;
}

/**
 * Ville d'exercice changée avec le cabinet : vérification à refaire, ou nouvelle version si elle est en cours (X1). Première ville connue :
 * rien de vérifié n'a changé, l'équipe est avisée (X4). `byStaff` : une correction de l'équipe ne relance rien (Y3).
 */
export async function followPracticeCity(tx: DbOrTx, before: Practice[], byStaff = false): Promise<void> {
  for (const { u, city } of before) {
    const now = await practiceCityOf(tx, u.id);
    // Autre cabinet que le premier
    if (now === city) continue;
    if (u.professionalVerification === 'pending') await tx.update(users).set({ updatedAt: new Date() }).where(eq(users.id, u.id));
    else if (byStaff) continue;
    else if (city === null) await noticeIdentity(tx, 'userId', u.id);
    else if (!sameName(now, city)) {
      await tx.update(users).set({ professionalVerification: 'pending' }).where(eq(users.id, u.id));
      await reportIdentityChange(tx, 'userId', u.id, practitionerIdentity(u, city));
    }
  }
}
