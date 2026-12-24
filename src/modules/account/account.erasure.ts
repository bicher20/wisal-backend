import { and, eq, inArray, isNotNull, isNull, notInArray, or, sql } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import { auditLogs, documents, jobApplications, leadConsents, leads, listings, users } from '../../db/schema.js';
import { storage } from '../../shared/storage/storage.js';
import { logger } from '../../shared/utils/logger.js';
import { audit } from '../audit/audit.service.js';
import { enqueueTuples, userRef } from '../authz/authz.service.js';
import { pourFichiersLibres, supprimerDocuments } from '../documents/documents.service.js';
import { notifText, notify } from '../notifications/notifications.service.js';

/**
 * Effacement des données d'un compte supprimé (A11-4, A04-7 ; politique de confidentialité, section 6).
 * Les lignes partent avec la suppression du compte, dans sa transaction ; les fichiers après sa validation. La liste des
 * fichiers à effacer est écrite au journal d'audit dans cette même transaction : un échec, ou un arrêt entre les deux, est
 * repris chaque nuit (`resumeErasures`).
 */

/** Dernière étape d'un bon de laboratoire : ses pièces restent jusque-là, le laboratoire en a besoin pour finir (décision du 23/12/2026). */
const LAB_CLOSED = ['delivered', 'cancelled'];

/**
 * Pièces déposées par un compte dans SES dossiers. Restent : ce qu'il a déposé dans le dossier d'un autre (PDF d'un devis,
 * pièce d'un laboratoire, document d'une cession qui appartient à sa structure ou attend une décision) et les bons de laboratoire en cours.
 */
const ownPieces = sql`(
  ${documents.contextType} in ('career_cv', 'career_application')
  or (${documents.contextType} = 'lead' and exists (select 1 from leads l where l.id = ${documents.contextId} and l.requester_id = ${documents.uploadedById}))
  or (${documents.contextType} = 'project_request' and exists (select 1 from project_requests p join leads l on l.id = p.lead_id where p.id = ${documents.contextId} and l.requester_id = ${documents.uploadedById}))
  or (${documents.contextType} = 'data_room' and exists (select 1 from listings o where o.id = ${documents.contextId} and o.owner_id = ${documents.uploadedById} and o.held_at is null))
  or (${documents.contextType} = 'lab_order' and exists (select 1 from lab_orders b where b.id = ${documents.contextId} and b.dentist_id = ${documents.uploadedById} and b.status::text in (${sql.join(LAB_CLOSED.map((s) => sql`${s}`), sql`, `)})))
)`;

/** Candidatures (lettre, étapes) effacées ; le recruteur d'une candidature ouverte ou retenue l'apprend, sans nom. */
async function eraseApplications(tx: DbOrTx, userId: string): Promise<number> {
  const gone = await tx.delete(jobApplications).where(eq(jobApplications.candidateId, userId)).returning({ listingId: jobApplications.listingId, status: jobApplications.status });
  const followed = gone.filter((g) => g.status !== 'rejected' && g.status !== 'withdrawn').map((g) => g.listingId);
  if (followed.length) {
    const offers = await tx.select({ id: listings.id, title: listings.title, ownerId: listings.ownerId }).from(listings).where(inArray(listings.id, followed));
    for (const o of offers.filter((x) => x.ownerId !== userId)) await notify(tx, { userId: o.ownerId, type: 'career.application_erased', ...(await notifText(tx, 'emploi_candidature_effacee', { offre: o.title })), link: `/espace/career/offres/${o.id}` });
  }
  return gone.length;
}

export type FilesToErase = { id: string; userId: string; keys: string[] };

/**
 * Lignes à effacer d'un compte supprimé, dans la transaction de l'appelant. `email` : adresse qu'avait le compte, pour les demandes
 * envoyées sans connexion et jamais rattachées. Adresse jamais confirmée : rien ne prouve que ces demandes sont les siennes, leurs
 * coordonnées restent et celles qui lui étaient rattachées sont détachées (S7). Renvoie les fichiers à effacer après validation (`eraseFiles`).
 */
export async function eraseAccountData(tx: DbOrTx, userId: string, actorId: string | null, email?: string): Promise<FilesToErase | null> {
  await eraseApplications(tx, userId);
  // Accords encore valables : retirés avec le compte, la preuve reste avec la demande
  await tx.update(leadConsents).set({ withdrawnAt: sql`greatest(now(), ${leadConsents.grantedAt})` }).where(and(isNull(leadConsents.withdrawnAt), inArray(leadConsents.leadId, tx.select({ id: leads.id }).from(leads).where(eq(leads.requesterId, userId)))));
  const [account] = await tx.select({ verifiedAt: users.emailVerifiedAt }).from(users).where(eq(users.id, userId));
  if (!account?.verifiedAt) {
    const detached = await tx.update(leads).set({ requesterId: null }).where(and(eq(leads.requesterId, userId), isNotNull(leads.guestEmail))).returning({ id: leads.id });
    for (const l of detached) await enqueueTuples(tx, { deletes: [{ user: userRef(userId), relation: 'requester', object: `lead:${l.id}` }] });
  }
  const blank = { guestName: null, guestPhone: null };
  await tx.update(leads).set({ ...blank, guestEmail: null }).where(and(eq(leads.requesterId, userId), or(isNotNull(leads.guestName), isNotNull(leads.guestEmail), isNotNull(leads.guestPhone))));
  // Une demande garde toujours un compte ou une adresse (contrainte) : adresse remplacée par celle du compte anonymisé
  if (email && account?.verifiedAt) await tx.update(leads).set({ ...blank, guestEmail: `supprime-${userId}@wisal.invalid` }).where(and(sql`${leads.requesterId} is null`, sql`lower(${leads.guestEmail}) = ${email.toLowerCase()}`));
  const docs = await supprimerDocuments(tx, and(eq(documents.uploadedById, userId), ownPieces), actorId);
  if (!docs.length) return null;
  const keys = [...new Set(docs.map((d) => d.storageKey))];
  const [row] = await tx.insert(auditLogs).values({ actorId, action: 'account.files_pending', targetType: 'user', targetId: userId, meta: { keys } }).returning({ id: auditLogs.id });
  return { id: row!.id, userId, keys };
}

/** Efface les fichiers que plus aucun document ne cite. Un échec n'arrête pas les autres : la liste reste à reprendre. */
export async function eraseFiles(db: Db, todo: FilesToErase): Promise<boolean> {
  let failed = 0;
  for (const key of todo.keys) {
    try {
      await pourFichiersLibres(db, [key], (k) => storage.delete('private', k));
    } catch (err) {
      failed++;
      logger.error({ err, userId: todo.userId, key }, 'Compte supprimé : fichier non effacé, nouvel essai cette nuit');
    }
  }
  if (failed) return false;
  await audit(db, { action: 'account.files_erased', targetType: 'user', targetId: todo.userId, meta: { pending: todo.id, files: todo.keys.length } });
  return true;
}

/**
 * Passage de la nuit : fichiers restés sur le disque, puis comptes supprimés à qui il reste quelque chose (bon de laboratoire
 * terminé depuis, compte supprimé avant cette règle). Un compte en erreur n'arrête pas les autres.
 */
export async function resumeErasures(db: Db): Promise<{ files: number; accounts: number; failed: number }> {
  const out = { files: 0, accounts: 0, failed: 0 };
  const done = db.select({ id: sql<string>`${auditLogs.meta}->>'pending'` }).from(auditLogs).where(eq(auditLogs.action, 'account.files_erased'));
  const pending = await db.select().from(auditLogs).where(and(eq(auditLogs.action, 'account.files_pending'), notInArray(sql`${auditLogs.id}::text`, done)));
  const erase = async (todo: FilesToErase) => {
    if (await eraseFiles(db, todo)) out.files += todo.keys.length;
    else out.failed++;
  };
  for (const p of pending) await erase({ id: p.id, userId: p.targetId!, keys: (p.meta as { keys: string[] }).keys });

  const left = await db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        isNotNull(users.deletionRequestedAt),
        or(
          sql`exists (select 1 from job_applications a where a.candidate_id = ${users.id})`,
          sql`exists (select 1 from leads l where l.requester_id = ${users.id} and num_nonnulls(l.guest_name, l.guest_email, l.guest_phone) > 0)`,
          inArray(users.id, db.select({ id: documents.uploadedById }).from(documents).where(ownPieces)),
        ),
      ),
    );
  for (const { id } of left) {
    try {
      const todo = await db.transaction((tx) => eraseAccountData(tx, id, null));
      out.accounts++;
      if (todo) await erase(todo);
    } catch (err) {
      out.failed++;
      logger.error({ err, userId: id }, 'Compte supprimé : effacement à reprendre');
    }
  }
  if (out.files || out.accounts || out.failed) logger.info(out, 'Comptes supprimés : effacements repris');
  return out;
}
