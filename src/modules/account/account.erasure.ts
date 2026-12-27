import { and, eq, inArray, isNotNull, isNull, ne, not, notInArray, or, sql } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import { accessRequests, auditLogs, cabinetProjects, creditTransactions, documents, idempotencyKeys, jobApplications, labProfilePhotos, leadConsents, leads, listingPhotos, listings, memberships, notifications, productPhotos, products, proPhotos, proProfiles, staffNotifications, users } from '../../db/schema.js';
import { storage } from '../../shared/storage/storage.js';
import { logger } from '../../shared/utils/logger.js';
import { audit } from '../audit/audit.service.js';
import { enqueueTuples, userRef } from '../authz/authz.service.js';
import { withdrawConsents } from '../consents/consents.service.js';
import { pourFichiersLibres, supprimerDocuments } from '../documents/documents.service.js';
import { notifText, notify } from '../notifications/notifications.service.js';
import { imageFileKeys } from '../uploads/images.js';
import { requestSiteRevalidation, RUBRIC_WRITE_TAGS } from '../../shared/revalidate.js';

/**
 * Effacement des données d'un compte supprimé (A11-4, A04-7 ; politique de confidentialité, section 6).
 * Les lignes partent avec la suppression du compte, dans sa transaction ; les fichiers après sa validation. La liste des
 * fichiers à effacer est écrite au journal d'audit dans cette même transaction : un échec, ou un arrêt entre les deux, est
 * repris chaque nuit (`resumeErasures`).
 */

/** Dernière étape d'un bon de laboratoire : ses pièces restent jusque-là, le laboratoire en a besoin pour finir (décision du 23/12/2026). */
const LAB_CLOSED = ['delivered', 'cancelled'];

/**
 * Compte à qui appartient le dossier d'une pièce, s'il doit partir avec lui. Dossier personnel (demande, projet, cession) : toutes ses
 * pièces, y compris celles ajoutées par l'équipe (T12). CV : ses propres dépôts. Bon de laboratoire terminé : les pièces du praticien,
 * celles du laboratoire restent à lui. Vide, donc gardé : cession d'une structure ou en attente, bon en cours, PDF d'un devis.
 */
const dossierOwner = sql<string | null>`(case ${documents.contextType}
  when 'career_cv' then ${documents.uploadedById}
  when 'career_application' then ${documents.uploadedById}
  when 'lead' then (select l.requester_id from leads l where l.id = ${documents.contextId})
  when 'project_request' then (select l.requester_id from project_requests p join leads l on l.id = p.lead_id where p.id = ${documents.contextId})
  when 'data_room' then (select o.owner_id from listings o where o.id = ${documents.contextId} and o.held_at is null)
  when 'lab_order' then (select b.dentist_id from lab_orders b where b.id = ${documents.contextId} and b.dentist_id = ${documents.uploadedById} and b.status::text in (${sql.join(LAB_CLOSED.map((s) => sql`${s}`), sql`, `)}))
end)`;

/** Structures que ce compte laisse sans personne : il en est le propriétaire et le seul membre. */
const seulMembre = (d: DbOrTx, userId: string) =>
  d
    .select({ id: memberships.organizationId })
    .from(memberships)
    .where(and(eq(memberships.userId, userId), eq(memberships.role, 'owner'), sql`not exists (select 1 from memberships m where m.organization_id = ${memberships.organizationId} and m.user_id <> ${userId})`));

/**
 * Annonce encore au nom d'une structure qu'il a quittée et qui a quelqu'un : départ d'avant la mise en attente (`aDecider` de
 * scripts/structures-reprise.ts). L'équipe peut encore l'attribuer à la structure. `a` : nom de la table des annonces dans la requête.
 */
const aDecider = (a: 'a' | 'listings') => {
  const t = sql.raw(a);
  return sql`(${t}.organization_id is not null and not exists (select 1 from memberships m where m.organization_id = ${t}.organization_id and m.user_id = ${t}.owner_id) and exists (select 1 from memberships m where m.organization_id = ${t}.organization_id))`;
};

/** Ses annonces, sauf celles qui attendent une décision entre lui et une structure : elles peuvent encore revenir à la structure. */
const sesAnnonces = (d: DbOrTx, userId: string) => d.select({ id: listings.id }).from(listings).where(and(eq(listings.ownerId, userId), isNull(listings.heldAt), not(aDecider('listings'))));
const sesReventes = (d: DbOrTx, userId: string) => d.select({ id: products.id }).from(products).where(and(eq(products.sellerId, userId), eq(products.sellerType, 'practitioner')));

/**
 * Photos publiques du compte : annonces, reventes, fiches (laboratoire, professionnel) des structures laissées sans personne. Des
 * photos de locaux restaient ouvertes à qui en connaissait l'adresse (CONF-06, décision du 26/12/2026). Ses reventes quittent le
 * site : plus personne n'y répond. Renvoie les clés de stockage, sans suffixe.
 */
async function erasePhotos(tx: DbOrTx, userId: string): Promise<string[]> {
  await tx.update(products).set({ status: 'archived' }).where(and(inArray(products.id, sesReventes(tx, userId)), ne(products.status, 'archived')));
  const orgs = seulMembre(tx, userId);
  const gone = [
    ...(await tx.delete(listingPhotos).where(inArray(listingPhotos.listingId, sesAnnonces(tx, userId))).returning({ key: listingPhotos.storageKey })),
    ...(await tx.delete(productPhotos).where(inArray(productPhotos.productId, sesReventes(tx, userId))).returning({ key: productPhotos.storageKey })),
    ...(await tx.delete(labProfilePhotos).where(inArray(labProfilePhotos.organizationId, orgs)).returning({ key: labProfilePhotos.storageKey })),
    ...(await tx.delete(proPhotos).where(inArray(proPhotos.profileId, tx.select({ id: proProfiles.id }).from(proProfiles).where(inArray(proProfiles.organizationId, orgs)))).returning({ key: proPhotos.storageKey })),
  ];
  return gone.map((g) => g.key);
}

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

/** `keys` : fichiers privés. `photos` : photos publiques, clés sans suffixe (chacune a plusieurs tailles). */
export type FilesToErase = { id: string; userId: string; keys: string[]; photos: string[] };

/**
 * Lignes à effacer d'un compte supprimé, dans la transaction de l'appelant. `email` : adresse qu'avait le compte, pour les demandes
 * envoyées sans connexion et jamais rattachées. Adresse jamais confirmée : rien ne prouve que ces demandes sont les siennes, leurs
 * coordonnées restent et celles qui lui étaient rattachées sont détachées (S7). Renvoie les fichiers à effacer après validation (`eraseFiles`).
 */
export async function eraseAccountData(tx: DbOrTx, userId: string, actorId: string | null, email?: string): Promise<FilesToErase | null> {
  // Projets de cabinet d'abord (projet puis demande, ordre commun des verrous) : étapes, éléments et historique partent avec eux
  await tx.delete(cabinetProjects).where(eq(cabinetProjects.ownerId, userId));
  await eraseApplications(tx, userId);
  await tx.delete(idempotencyKeys).where(eq(idempotencyKeys.userId, userId));
  // Titre de son profil, recopié dans l'historique des crédits de chaque recruteur qui l'a débloqué
  await tx.update(creditTransactions).set({ note: null }).where(and(eq(creditTransactions.referenceId, `cv_unlock:${userId}`), isNotNull(creditTransactions.note)));
  // Accords encore valables : retirés avec le compte, la preuve reste avec la demande
  // Même chemin que le retrait par le client : l'équipe est chargée de prévenir chaque partenaire déjà servi (E5)
  const shared = await tx.select().from(leads).where(and(eq(leads.requesterId, userId), sql`exists (select 1 from ${leadConsents} where ${leadConsents.leadId} = ${leads.id} and ${leadConsents.withdrawnAt} is null)`)).orderBy(leads.id).for('update');
  for (const lead of shared) await withdrawConsents(tx, { ...lead, partnerConsentAt: null }, { origin: 'space', userId });
  await tx.update(accessRequests).set({ shareWithdrawnAt: sql`now()` }).where(and(eq(accessRequests.buyerId, userId), isNotNull(accessRequests.shareConsentAt), isNull(accessRequests.shareWithdrawnAt)));
  const [account] = await tx.select({ verifiedAt: users.emailVerifiedAt }).from(users).where(eq(users.id, userId));
  if (!account?.verifiedAt) {
    const detached = await tx.update(leads).set({ requesterId: null }).where(and(eq(leads.requesterId, userId), isNotNull(leads.guestEmail))).returning({ id: leads.id });
    for (const l of detached) await enqueueTuples(tx, { deletes: [{ user: userRef(userId), relation: 'requester', object: `lead:${l.id}` }] });
  }
  const blank = { guestName: null, guestPhone: null };
  await tx.update(leads).set({ ...blank, guestEmail: null }).where(and(eq(leads.requesterId, userId), or(isNotNull(leads.guestName), isNotNull(leads.guestEmail), isNotNull(leads.guestPhone))));
  // Une demande garde toujours un compte ou une adresse (contrainte) : adresse remplacée par celle du compte anonymisé
  if (email && account?.verifiedAt) await tx.update(leads).set({ ...blank, guestEmail: `supprime-${userId}@wisal.invalid` }).where(and(sql`${leads.requesterId} is null`, sql`lower(${leads.guestEmail}) = ${email.toLowerCase()}`));
  // Avis déjà envoyés à l'équipe sur ses demandes : la ligne où figure son nom, actuel ou ancien, est vidée (U8). Titre et lien restent
  const mine = tx.select({ id: sql<string>`${leads.id}::text` }).from(leads).where(or(eq(leads.requesterId, userId), eq(leads.guestEmail, `supprime-${userId}@wisal.invalid`)));
  await tx.update(staffNotifications).set({ summary: null }).where(and(isNotNull(staffNotifications.summary), sql`${staffNotifications.payload} ? 'hasAccount'`, inArray(sql`${staffNotifications.payload}->>'leadId'`, mine)));
  await tx.update(notifications).set({ body: null }).where(and(eq(notifications.type, 'lead.assigned'), isNotNull(notifications.body), inArray(sql`replace(${notifications.link}, '/crm/leads/', '')`, mine)));
  // Identité d'avant un changement, gardée pour la vérification (H1)
  await tx.update(staffNotifications).set({ payload: sql`${staffNotifications.payload} - 'before'` }).where(and(sql`${staffNotifications.payload}->>'userId' = ${userId}`, sql`${staffNotifications.payload} ? 'before'`));
  // Invitation acceptée : « … a rejoint votre structure », écrite dans la même transaction que l'entrée au journal
  await tx.update(notifications).set({ body: null }).where(and(eq(notifications.type, 'organization.invitation_accepted'), isNotNull(notifications.body), sql`exists (select 1 from audit_logs a where a.action = 'organization.member_added' and a.meta->>'memberId' = ${userId} and a.created_at = ${notifications.createdAt})`));
  const docs = await supprimerDocuments(tx, eq(dossierOwner, userId), actorId);
  const photos = await erasePhotos(tx, userId);
  if (!docs.length && !photos.length) return null;
  const keys = [...new Set(docs.map((d) => d.storageKey))];
  const [row] = await tx.insert(auditLogs).values({ actorId, action: 'account.files_pending', targetType: 'user', targetId: userId, meta: { keys, photos } }).returning({ id: auditLogs.id });
  return { id: row!.id, userId, keys, photos };
}

/** Efface les fichiers que plus aucun document ne cite. Un échec n'arrête pas les autres : la liste reste à reprendre. */
export async function eraseFiles(db: Db, todo: FilesToErase): Promise<boolean> {
  let failed = 0;
  const prives = todo.keys.map((key) => ({ key, effacer: () => pourFichiersLibres(db, [key], (k) => storage.delete('private', k)) }));
  const publics = todo.photos.flatMap(imageFileKeys).map((key) => ({ key, effacer: () => storage.delete('public', key) }));
  for (const { key, effacer } of [...prives, ...publics]) {
    try {
      await effacer();
    } catch (err) {
      failed++;
      logger.error({ err, userId: todo.userId, key }, 'Compte supprimé : fichier non effacé, nouvel essai cette nuit');
    }
  }
  if (failed) return false;
  await audit(db, { action: 'account.files_erased', targetType: 'user', targetId: todo.userId, meta: { pending: todo.id, files: todo.keys.length + todo.photos.length } });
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
    if (await eraseFiles(db, todo)) out.files += todo.keys.length + todo.photos.length;
    else out.failed++;
  };
  for (const p of pending) await erase({ id: p.id, userId: p.targetId!, keys: (p.meta as { keys: string[] }).keys, photos: (p.meta as { photos?: string[] }).photos ?? [] });

  const left = await db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        isNotNull(users.deletionRequestedAt),
        or(
          sql`exists (select 1 from job_applications a where a.candidate_id = ${users.id})`,
          sql`exists (select 1 from credit_transactions t where t.reference_id = 'cv_unlock:' || ${users.id} and t.note is not null)`,
          sql`exists (select 1 from leads l where l.requester_id = ${users.id} and num_nonnulls(l.guest_name, l.guest_email, l.guest_phone) > 0)`,
          sql`exists (select 1 from ${documents} where ${dossierOwner} = "users"."id")`,
          sql`exists (select 1 from listings a join listing_photos p on p.listing_id = a.id where a.owner_id = ${users.id} and a.held_at is null and not ${aDecider('a')})`,
          sql`exists (select 1 from products r where r.seller_id = ${users.id} and r.seller_type = 'practitioner' and (r.status <> 'archived' or exists (select 1 from product_photos p where p.product_id = r.id)))`,
          sql`exists (select 1 from memberships m where m.user_id = ${users.id} and m.role = 'owner' and not exists (select 1 from memberships x where x.organization_id = m.organization_id and x.user_id <> m.user_id)
            and (exists (select 1 from lab_profile_photos p where p.organization_id = m.organization_id) or exists (select 1 from pro_photos p join pro_profiles f on f.id = p.profile_id where f.organization_id = m.organization_id)))`,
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
  if (out.accounts) await requestSiteRevalidation([...RUBRIC_WRITE_TAGS.equip]);
  if (out.files || out.accounts || out.failed) logger.info(out, 'Comptes supprimés : effacements repris');
  return out;
}
