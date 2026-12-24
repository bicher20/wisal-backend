import { and, asc, eq, gte, inArray, lte, sql, type SQL } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import { auditLogs, emailDeliveries, users } from '../../db/schema.js';
import { CODE_TAGS, isBulk, normalizePriority } from '../../shared/email/policy.js';
import { AppError } from '../../shared/utils/AppError.js';

/**
 * E-mails d'un compte dans le journal. Une ligne ne porte qu'une adresse, et un visiteur peut avoir la même : accusé d'une
 * demande ou suivi d'une commande sans compte. Règle sûre par défaut : une ligne n'est rattachée à un compte que si son
 * modèle n'est envoyé qu'à des comptes (liste ci-dessous), ou si un lien en base le prouve (automatisation, commande, demande). Un
 * modèle absent de la liste reste donc à son adresse. Ajouter ici un nouveau modèle destiné aux seuls comptes. N'y sont pas : `consent_request`,
 * envoyé aussi à un visiteur (rattaché par la référence de la demande), et `organization_invite`, liée à l'adresse invitée, qui n'a parfois pas de compte.
 */
const MODELES_COMPTE = [
  ...CODE_TAGS,
  'otp_blocked',
  'lead_ack',
  'chat_reply',
  'search_alert',
  'career_application_new',
  'career_application_status',
  'career_application_reminder',
  'academy_registration',
  'academy_organizer_registration',
  'academy_promoted',
  'academy_session_cancelled',
  'academy_session_changed',
  'academy_registration_cancelled',
  'academy_reminder_d1',
  'academy_reminder_d7',
  'academy_moderation',
  'lab_order_received',
  'lab_order_status',
  'project_forwarded',
];

/** Ligne du journal qui concerne ce compte (l'adresse est à vérifier en plus). */
function duCompte(userId: string): SQL {
  const d = emailDeliveries;
  return sql`(${inArray(d.template, MODELES_COMPTE)}
    or exists (select 1 from automation_sends s where s.email_delivery_id = ${d.id} and s.user_id = ${userId})
    or (${d.template} like 'supply_order_%' and exists (
      select 1 from supply_orders o where o.user_id = ${userId}
        and (position(o.code in ${d.subject}) > 0 or position(o.code in coalesce(${d.payload}::text, '')) > 0)))
    or (${d.template} in ('project_quote', 'consent_request') and exists (
      select 1 from leads l where l.requester_id = ${userId}
        and (position(l.reference in ${d.subject}) > 0 or position(l.reference in coalesce(${d.payload}::text, '')) > 0))))`;
}
const aAdresse = (adresse: string) => sql`(cardinality(${emailDeliveries.recipients}) = 1 and lower(${emailDeliveries.recipients}[1]) = ${adresse.toLowerCase()})`;
const pourClient = eq(emailDeliveries.audience, 'user');

/**
 * Adresse d'un client changée par l'équipe : ses e-mails en attente (report, panne) ne partent plus à l'ancienne, qui peut
 * appartenir à quelqu'un d'autre. Le suivi (demandes, inscriptions, commandes) part à la nouvelle ; les codes et les relances
 * sont annulés (code sans valeur, lien de désinscription lié à l'ancienne adresse) et retirés de la file au passage de la
 * reprise. L'envoi lit le destinataire dans le journal (deliverMail).
 */
export async function suivreAdresse(tx: DbOrTx, userId: string, ancienne: string, nouvelle: string): Promise<void> {
  const enAttente = and(inArray(emailDeliveries.status, ['queued', 'deferred']), pourClient, aAdresse(ancienne), duCompte(userId));
  const annule = sql`(${inArray(emailDeliveries.template, [...CODE_TAGS])} or ${inArray(emailDeliveries.priority, ['engagement', 'marketing'])})`;
  await tx
    .update(emailDeliveries)
    .set({ status: 'suppressed', payload: null, lastError: 'Adresse du compte changée avant l’envoi', deferredUntil: new Date() })
    .where(and(enAttente, annule));
  await tx.update(emailDeliveries).set({ recipients: [nouvelle] }).where(enAttente);
}

const CHANGEMENT = 'user.updated_by_staff';
const avantChangement = sql<string | null>`${auditLogs.meta}->'before'->>'email'`;

/** Anciennes adresses d'un compte (journal d'audit), avec la période où il les a portées. */
async function anciennesAdresses(tx: DbOrTx, userId: string): Promise<{ adresse: string; du: Date | null; au: Date }[]> {
  const rows = await tx
    .select({ adresse: avantChangement, au: auditLogs.createdAt })
    .from(auditLogs)
    .where(and(eq(auditLogs.targetType, 'user'), eq(auditLogs.targetId, userId), eq(auditLogs.action, CHANGEMENT), sql`${avantChangement} is not null`))
    .orderBy(asc(auditLogs.createdAt));
  return rows.map((r, i) => ({ adresse: r.adresse!, du: rows[i - 1]?.au ?? null, au: r.au }));
}

/**
 * Suppression d'un compte : ses e-mails partis à une ancienne adresse sont anonymisés comme les autres. Seulement pendant la
 * période où il la portait, et seulement les siens : un visiteur ou un autre compte garde ses lignes.
 */
export async function effacerAnciennesAdresses(tx: DbOrTx, userId: string, anonyme: string): Promise<void> {
  for (const a of await anciennesAdresses(tx, userId)) {
    // Avis de changement envoyé à l'ancienne adresse juste après : il porte le prénom (W5). Jamais transféré ni renvoyé ailleurs
    await tx
      .update(emailDeliveries)
      .set({ recipients: [anonyme], payload: null })
      .where(and(eq(emailDeliveries.template, 'account_email_changed'), aAdresse(a.adresse), gte(emailDeliveries.createdAt, new Date(a.au.getTime() - 60_000)), lte(emailDeliveries.createdAt, new Date(a.au.getTime() + 10 * 60_000))));
    await tx
      .update(emailDeliveries)
      .set({ recipients: [anonyme], payload: null })
      .where(and(pourClient, aAdresse(a.adresse), duCompte(userId), a.du ? gte(emailDeliveries.createdAt, a.du) : undefined, lte(emailDeliveries.createdAt, a.au)));
  }
}

/**
 * Adresse d'un renvoi depuis l'admin. Si la ligne appartient à un compte qui a changé d'adresse depuis, le renvoi part à son
 * adresse actuelle : l'ancienne peut être celle d'une autre personne. Une relance ne se transfère pas (son lien de
 * désinscription vise l'ancienne adresse).
 */
export async function adresseDeRenvoi(db: Db, row: typeof emailDeliveries.$inferSelect): Promise<string> {
  const to = row.recipients[0]!;
  if (row.audience !== 'user') return to;
  // Le premier changement qui a quitté cette adresse après l'envoi désigne le compte qui la portait alors
  const [depart] = await db
    .select({ userId: auditLogs.targetId })
    .from(auditLogs)
    .where(and(eq(auditLogs.action, CHANGEMENT), sql`lower(${avantChangement}) = ${to.toLowerCase()}`, gte(auditLogs.createdAt, row.createdAt)))
    .orderBy(asc(auditLogs.createdAt))
    .limit(1);
  if (!depart?.userId) return to;
  const [sienne] = await db.select({ id: emailDeliveries.id }).from(emailDeliveries).where(and(eq(emailDeliveries.id, row.id), duCompte(depart.userId)));
  if (!sienne) return to;
  const [u] = await db.select({ email: users.email, supprime: users.deletionRequestedAt }).from(users).where(eq(users.id, depart.userId));
  if (!u || u.supprime) throw AppError.conflict('NOT_RESENDABLE', 'Renvoi impossible : ce compte a été supprimé.');
  if (u.email.toLowerCase() !== to.toLowerCase() && isBulk(normalizePriority(row.priority) ?? 'business', 'user')) {
    throw AppError.conflict('ADDRESS_CHANGED', 'L’adresse de ce compte a changé depuis : cette relance ne se renvoie pas.');
  }
  return u.email;
}
