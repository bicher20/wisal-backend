/**
 * Lien entre une demande d'aménagement ou de travaux et sa fiche CRM (décision du 27/12/2026) : une seule vérité, écrite dans la même
 * transaction. Verrous toujours dans cet ordre : la demande (`leads`), puis le projet (`project_requests`), puis ses transmissions.
 */
import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import { documents, leads, memberships, organizations, projectEvents, projectForwards, projectQuotes, projectRequests, proProfiles, users, type Lead } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { acceptedAtSql } from '../consents/consents.service.js';
import type { HistoryMessage } from '../content/content.registry.historiques.js';
import { textOf } from '../content/content.service.js';
import { notifText, notify } from '../notifications/notifications.service.js';

type Request = typeof projectRequests.$inferSelect;
export const isClosed = (status: Request['status']) => status === 'completed' || status === 'cancelled';

/** Évènement du suivi : texte du dictionnaire (`historique.projet.*`, composé à la lecture) ou note saisie par l'équipe. */
export async function addEvent(db: DbOrTx, requestId: string, type: string, actorId: string | null, message: HistoryMessage | { note: string }) {
  await db.insert(projectEvents).values({ requestId, type, actorId, ...('note' in message ? { note: message.note } : { messageKey: message.key, messageVars: message.vars ?? null }) });
}

/** Demande puis projet, verrouillés et relus. */
export async function lockProject(tx: DbOrTx, requestId: string): Promise<{ lead: Lead; request: Request }> {
  const leadId = tx.select({ id: projectRequests.leadId }).from(projectRequests).where(eq(projectRequests.id, requestId));
  const [lead] = await tx.select().from(leads).where(inArray(leads.id, leadId)).for('update');
  const [request] = await tx.select().from(projectRequests).where(eq(projectRequests.id, requestId)).for('update');
  if (!lead || !request) throw AppError.notFound('Demande introuvable.');
  return { lead, request };
}

/** Projet annulé, plus aucun devis attendu : les professionnels sollicités (sauf ceux qui ont décliné) et le commercial le savent (A04-11). */
export async function notifyCancelled(tx: DbOrTx, lead: Lead, requestId: string, name: 'projet_annule' | 'projet_annule_equipe', actorId: string | null) {
  const pros = await tx
    .select({ userId: memberships.userId, forwardId: projectForwards.id })
    .from(projectForwards)
    .innerJoin(proProfiles, eq(proProfiles.id, projectForwards.profileId))
    .innerJoin(memberships, eq(memberships.organizationId, proProfiles.organizationId))
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(projectForwards.requestId, requestId), ne(projectForwards.status, 'declined'), ne(proProfiles.status, 'suspended'), eq(users.status, 'active')));
  const text = await notifText(tx, name, { reference: lead.reference });
  await notify(tx, [
    ...pros.map((p) => ({ userId: p.userId, type: 'project.cancelled', ...text, link: `/espace/pro/demandes/${p.forwardId}` })),
    ...(lead.assigneeId && lead.assigneeId !== actorId ? [{ userId: lead.assigneeId, type: 'project.cancelled', ...text, link: `/crm/leads/${lead.id}` }] : []),
  ]);
}

/** Dernière annulation faite par le demandeur lui-même. */
async function cancelledByClient(tx: DbOrTx, request: Request, lead: Lead): Promise<boolean> {
  if (request.status !== 'cancelled' || !lead.requesterId) return false;
  const [last] = await tx.select({ actorId: projectEvents.actorId }).from(projectEvents).where(and(eq(projectEvents.requestId, request.id), eq(projectEvents.type, 'cancelled'))).orderBy(desc(projectEvents.createdAt)).limit(1);
  return last?.actorId === lead.requesterId;
}

/** Demande que son auteur a annulée : ni relance, ni réouverture. */
export async function closedByClient(tx: DbOrTx, lead: Lead): Promise<boolean> {
  const [request] = await tx.select().from(projectRequests).where(eq(projectRequests.leadId, lead.id)).for('update');
  return request !== undefined && cancelledByClient(tx, request, lead);
}

/** Étape d'un projet rouvert, d'après ce qui existe déjà. */
async function resumedStatus(tx: DbOrTx, request: Request): Promise<Request['status']> {
  if (request.chosenForwardId) return 'in_progress';
  const forwards = await tx.select({ status: projectForwards.status }).from(projectForwards).where(eq(projectForwards.requestId, request.id));
  return forwards.some((f) => f.status === 'quoted') ? 'quoted' : forwards.length ? 'forwarded' : 'received';
}

/**
 * Le CRM change d'étape (demande déjà verrouillée, pas encore modifiée) : perdue = projet annulé, gagnée = projet terminé, rouverte = projet
 * rouvert. Refus plutôt que deux issues différentes. Sans projet : rien.
 */
export async function syncProject(tx: DbOrTx, lead: Lead, kind: 'open' | 'won' | 'lost', actorId: string | null): Promise<void> {
  const [request] = await tx.select().from(projectRequests).where(eq(projectRequests.leadId, lead.id)).for('update');
  if (!request) return;
  const closed = isClosed(request.status);
  // Déplacée entre deux étapes ouvertes : le projet suit son propre avancement
  if (kind === 'open' && !(closed && lead.closedAt)) return;
  const status = kind === 'lost' ? 'cancelled' : kind === 'won' ? 'completed' : await resumedStatus(tx, request);
  if (status === request.status) return;
  if (await cancelledByClient(tx, request, lead)) throw AppError.conflict('CLIENT_CANCELLED', 'Le praticien a annulé cette demande : elle ne peut pas être rouverte. Il peut en envoyer une nouvelle.');
  if (closed && kind !== 'open') throw AppError.conflict('ALREADY_CLOSED', 'Cette demande est déjà clôturée : rouvrez-la avant de changer son issue.');
  await tx.update(projectRequests).set({ status, completedAt: status === 'completed' ? new Date() : null }).where(eq(projectRequests.id, request.id));
  await announceStatus(tx, lead, request.id, kind === 'open' ? 'reopened' : status === 'completed' ? 'completed' : 'cancelled', actorId);
}

/** Frise du praticien, ses notifications et celles des professionnels, pour un geste de l'équipe. La note, facultative, est lue par le praticien. */
export async function announceStatus(tx: DbOrTx, lead: Lead, requestId: string, status: 'in_progress' | 'completed' | 'cancelled' | 'reopened', actorId: string | null, note?: string) {
  const texts = { in_progress: 'historique.projet.en_cours', completed: 'historique.projet.termine', cancelled: 'historique.projet.cloturee', reopened: 'historique.projet.rouverte' } as const;
  await addEvent(tx, requestId, status, actorId, note ? { note } : { key: texts[status] });
  if (lead.requesterId) await notify(tx, { userId: lead.requesterId, type: 'project.status', ...(await notifText(tx, `projet_${status}`)), link: `/espace/projets/demandes/${requestId}` });
  if (status === 'cancelled') await notifyCancelled(tx, lead, requestId, 'projet_annule_equipe', actorId);
}

/** Montant lisible dans l'historique du CRM et les notifications. */
export const amountText = (mad: number | null) => (mad === null ? textOf('historique.crm.non_indique') : `${new Intl.NumberFormat('fr-FR').format(mad).replace(/[\u202f\u00a0]/g, ' ')} MAD`);

// ------------------------------------------------------------------ Lecture

export async function quotesFor(db: DbOrTx, requestIds: string[]) {
  if (requestIds.length === 0) return [];
  return db
    .select({
      requestId: projectForwards.requestId,
      forwardId: projectForwards.id,
      forwardStatus: projectForwards.status,
      forwardedAt: projectForwards.createdAt,
      viewedAt: projectForwards.viewedAt,
      respondedAt: projectForwards.respondedAt,
      declineReason: projectForwards.declineReason,
      profileSlug: proProfiles.slug,
      proName: organizations.name,
      organizationId: organizations.id,
      verified: sql<boolean>`${organizations.verificationStatus} = 'approved'`,
      quoteId: projectQuotes.id,
      amountMad: projectQuotes.amountMad,
      delayWeeks: projectQuotes.delayWeeks,
      message: projectQuotes.message,
      validUntil: projectQuotes.validUntil,
      documentId: projectQuotes.documentId,
      quotedAt: projectQuotes.createdAt,
      /** Proposition retenue par le praticien. */
      chosen: sql<boolean>`${projectRequests.chosenForwardId} is not distinct from ${projectForwards.id}`,
      /** Le praticien a accepté ce professionnel : coordonnées, message et pièces ouverts. */
      consentAt: acceptedAtSql(projectRequests.leadId, proProfiles.organizationId),
    })
    .from(projectForwards)
    .innerJoin(projectRequests, eq(projectRequests.id, projectForwards.requestId))
    .innerJoin(proProfiles, eq(proProfiles.id, projectForwards.profileId))
    .innerJoin(organizations, eq(organizations.id, proProfiles.organizationId))
    .leftJoin(projectQuotes, eq(projectQuotes.forwardId, projectForwards.id))
    .where(inArray(projectForwards.requestId, requestIds))
    // Transmises ensemble : même date, l'ordre des noms évite qu'elles changent de place d'un affichage à l'autre
    .orderBy(asc(projectForwards.createdAt), asc(organizations.name), asc(projectForwards.id));
}

/**
 * Projet lié, pour la fiche CRM. `files` : pièces et PDF seulement pour qui peut les ouvrir (droit CRM), comme sur l'écran Aménagement ; une
 * personne à qui la demande est seulement confiée ne les voit pas.
 */
export async function projectForLead(db: Db, leadId: string, files: boolean) {
  const [r] = await db.select().from(projectRequests).where(eq(projectRequests.leadId, leadId));
  if (!r) return null;
  const all = await quotesFor(db, [r.id]);
  return {
    id: r.id,
    rubric: r.rubric,
    status: r.status,
    chosenAt: r.chosenForwardId ? r.chosenAt : null,
    quotes: all.flatMap((q) => (q.quoteId ? [{ id: q.quoteId, forwardId: q.forwardId, proName: q.proName, amountMad: q.amountMad, delayWeeks: q.delayWeeks, message: q.message, validUntil: q.validUntil, documentId: files ? q.documentId : null, quotedAt: q.quotedAt, chosen: q.chosen }] : [])),
    forwards: all.map((q) => ({ id: q.forwardId, proName: q.proName, profileSlug: q.profileSlug, verified: q.verified, status: q.forwardStatus, forwardedAt: q.forwardedAt, viewedAt: q.viewedAt, respondedAt: q.respondedAt, declineReason: q.declineReason, consentAt: q.consentAt })),
    documents: files
      ? await db.select({ id: documents.id, filename: documents.filename, mime: documents.mime, sizeBytes: documents.sizeBytes, createdAt: documents.createdAt }).from(documents).where(and(eq(documents.contextType, 'project_request'), eq(documents.contextId, r.id))).orderBy(desc(documents.createdAt))
      : [],
  };
}
