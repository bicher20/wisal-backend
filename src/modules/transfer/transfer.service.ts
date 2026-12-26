import { createHash } from 'node:crypto';
import { and, desc, eq, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { refreshContentCache, textOf } from '../content/content.service.js';
import type { Db, DbOrTx } from '../../db/client.js';
import { accessRequests, auditLogs, consentTexts, listings, users, type Listing } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { audit } from '../audit/audit.service.js';
import { check, enqueueTuples, userRef } from '../authz/authz.service.js';
import { createLead } from '../leads/leads.service.js';
import { notifText, notify } from '../notifications/notifications.service.js';
import { accessLog } from '../documents/documents.service.js';
import { getSetting } from '../settings/settings.service.js';
import { getListingOr404, mayEdit } from '../listings/listings.service.js';
import { assertNotHeld, assertStillThere, holdOf, notHeld, visibleTo } from '../listings/listings.hold.js';
import { actsForTeam, closedBySql, closureSql, lastStepSql, notifyAccepted, reopenableSql, requestStatusSql, resubmittedSql, roomOpen, roomRef } from './transfer.access.js';
import { NDA_VERSION } from './transfer.nda.js';

export { roomRef };

async function liveTransfer(db: Db, listingId: string): Promise<Listing> {
  const l = await getListingOr404(db, listingId);
  if (l.rubric !== 'transfer' || l.status !== 'published') throw AppError.notFound('Annonce introuvable.');
  return l;
}

/** Accord du repreneur pour que le cédant lise son nom et son message (E3) : texte montré et son empreinte. */
export async function shareConsent(db: DbOrTx): Promise<{ version: string; text: string }> {
  await refreshContentCache(db);
  const text = textOf('consentement.partage_cedant');
  return { version: createHash('sha256').update(JSON.stringify(['seller_share', 'fr', text])).digest('hex'), text };
}

/** Accord daté. Le texte exact est gardé avec les autres textes d'accord (`partner_share` : partage à un tiers, seul genre permis par la base). */
async function acceptedShare(tx: DbOrTx, requestId: string, buyerId: string, seen: string) {
  const { version, text } = await shareConsent(tx);
  if (seen !== version) throw AppError.conflict('CONSENT_TEXT_CHANGED', 'Le texte de l’accord ou le nom du destinataire a changé : relisez-le avant de l’accepter.');
  await tx.update(accessRequests).set({ shareConsentAt: new Date(), shareConsentVersion: version, shareWithdrawnAt: null }).where(eq(accessRequests.id, requestId));
  await tx.insert(consentTexts).values({ version, kind: 'partner_share', body: text }).onConflictDoNothing();
  await audit(tx, { actorId: buyerId, action: 'transfer.share_granted', targetType: 'access_request', targetId: requestId, meta: { version } });
}

/** Le repreneur donne (`seen` : version lue) ou retire (`null`) son accord pour ce cédant. Sans effet si rien ne change. */
export async function setShareConsent(db: Db, buyerId: string, requestId: string, seen: string | null): Promise<void> {
  await db.transaction(async (tx) => {
    const [req] = await tx.select().from(accessRequests).where(and(eq(accessRequests.id, requestId), eq(accessRequests.buyerId, buyerId))).for('update');
    if (!req) throw AppError.notFound('Demande introuvable.');
    const shared = Boolean(req.shareConsentAt && !req.shareWithdrawnAt);
    if (shared === (seen !== null)) return;
    if (seen !== null) return acceptedShare(tx, req.id, buyerId, seen);
    await tx.update(accessRequests).set({ shareWithdrawnAt: new Date() }).where(eq(accessRequests.id, req.id));
    await audit(tx, { actorId: buyerId, action: 'transfer.share_withdrawn', targetType: 'access_request', targetId: req.id });
  });
}

/** Demande d'accès au dossier : NDA accepté (version, date, IP, navigateur), lead Transfer créé pour l'équipe Wisal. */
export async function requestAccess(
  db: Db,
  input: { listingId: string; buyerId: string; message: string; ndaVersion: string; shareConsentVersion?: string | undefined; cabinetProjectId?: string | undefined; ip?: string | undefined; userAgent?: string | undefined },
) {
  const l = await liveTransfer(db, input.listingId);
  if (l.transaction === 'wanted') throw AppError.badRequest('NOT_A_SALE', 'Cette annonce est une recherche : contactez l’équipe Wisal.');
  if (l.ownerId === input.buyerId) throw AppError.badRequest('OWN_LISTING', 'Il s’agit de votre propre annonce.');
  if (input.ndaVersion !== NDA_VERSION) throw AppError.conflict('NDA_OUTDATED', 'L’engagement de confidentialité a été mis à jour : relisez-le avant d’accepter.');
  const [existing] = await db.select().from(accessRequests).where(and(eq(accessRequests.listingId, l.id), eq(accessRequests.buyerId, input.buyerId)));
  if (existing) throw AppError.conflict('ALREADY_REQUESTED', 'Vous avez déjà demandé l’accès à ce dossier.');

  let req: typeof accessRequests.$inferSelect | undefined;
  await createLead(
    db,
    input.buyerId,
    {
      rubric: 'transfer',
      type: 'demande_dossier',
      subjectType: 'listing',
      subjectId: l.id,
      city: l.city,
      message: input.message,
      data: { listingTitle: l.title },
      source: {},
      partnerConsent: false,
      cabinetProjectId: input.cabinetProjectId,
    },
    {
      repeat: false, // une seule demande par personne et par dossier (index unique)
      // Même transaction : deux envois simultanés donnent une demande et un 409, jamais deux demandes dans le CRM (A06-9)
      within: async (tx, lead) => {
        [req] = await tx
          .insert(accessRequests)
          .values({
            listingId: l.id,
            buyerId: input.buyerId,
            message: input.message,
            ndaVersion: NDA_VERSION,
            ndaAcceptedAt: new Date(),
            ndaIp: input.ip ?? null,
            ndaUserAgent: input.userAgent?.slice(0, 400) ?? null,
            leadId: lead.id,
          })
          .onConflictDoNothing()
          .returning();
        if (!req) throw AppError.conflict('ALREADY_REQUESTED', 'Vous avez déjà demandé l’accès à ce dossier.');
        if (input.shareConsentVersion) await acceptedShare(tx, req.id, input.buyerId, input.shareConsentVersion);
        await audit(tx, { actorId: input.buyerId, action: 'transfer.nda_accepted', targetType: 'listing', targetId: l.id, ip: input.ip, meta: { ndaVersion: NDA_VERSION } });
      },
    },
  );
  return req!;
}

/** Étape 1 — l'équipe Wisal pré-qualifie (ou refuse) le repreneur. */
export async function staffReview(db: Db, requestId: string, decision: 'prequalify' | 'decline', actorId: string) {
  return db.transaction(async (tx) => {
    // Annonce verrouillée avant la demande, comme partout : mise en attente, elle ne prévient plus personne (T6)
    const [found] = await tx.select({ listingId: accessRequests.listingId }).from(accessRequests).where(eq(accessRequests.id, requestId));
    const [l] = found ? await tx.select().from(listings).where(eq(listings.id, found.listingId)).for('update') : [];
    const [req] = await tx.select().from(accessRequests).where(eq(accessRequests.id, requestId)).for('update');
    if (!req || !l) throw AppError.notFound('Demande introuvable.');
    if (req.status !== 'requested') throw AppError.conflict('ALREADY_DECIDED', 'Demande déjà traitée.');
    if (decision === 'prequalify') assertNotHeld(l);
    const status = decision === 'prequalify' ? 'prequalified' : 'declined';
    const now = new Date();
    await tx.update(accessRequests).set({ status, decidedById: actorId, decidedAt: now, ...(status === 'prequalified' ? { prequalifiedAt: now } : {}) }).where(eq(accessRequests.id, req.id));
    if (status === 'prequalified') {
      await notify(tx, { userId: l.ownerId, type: 'transfer.access_request', title: (await notifText(tx, 'cession_demande_dossier')).title, body: l.title, link: `/espace/cessions/demandes?annonce=${l.id}` });
    } else {
      await notify(tx, { userId: req.buyerId, type: 'transfer.declined', ...(await notifText(tx, 'cession_dossier_refuse_equipe')) });
    }
    await audit(tx, { actorId, action: `transfer.access_${status}`, targetType: 'access_request', targetId: req.id });
    // Jamais la ligne entière : elle contient l'adresse IP et le navigateur du repreneur (preuve de l'engagement)
    return { id: req.id, listingId: req.listingId, status, prequalifiedAt: status === 'prequalified' ? now : null, revokedAt: null };
  });
}

/** Étape 2 — le cédant (ou l'équipe Wisal) ouvre la data room au repreneur pré-qualifié. */
export async function sellerDecide(db: Db, listing: Listing, requestId: string, decision: 'approve' | 'decline', actorId: string) {
  return db.transaction(async (tx) => {
    // Annonce verrouillée avant la demande, comme au retrait (closeAllAccess) : pas d'accord donné pendant la fermeture
    const [l] = await tx.select().from(listings).where(eq(listings.id, listing.id)).for('update');
    if (!l) throw AppError.notFound('Annonce introuvable.');
    assertStillThere(l);
    if (decision === 'approve' && l.status === 'archived') throw AppError.conflict('LISTING_ARCHIVED', 'Cette annonce est retirée : remettez-la en ligne avant d’ouvrir l’accès au dossier.');
    const [req] = await tx.select().from(accessRequests).where(and(eq(accessRequests.id, requestId), eq(accessRequests.listingId, listing.id))).for('update');
    if (!req) throw AppError.notFound('Demande introuvable.');
    const [now] = await tx.select({ status: requestStatusSql }).from(accessRequests).where(eq(accessRequests.id, req.id));
    if (now?.status !== 'prequalified') throw AppError.conflict('NOT_PREQUALIFIED', 'Cette demande doit d’abord être pré-qualifiée par l’équipe Wisal.');
    // Accès déjà fermé une fois (par le cédant, ou au retrait de l'annonce) : l'équipe ne donne pas l'accord à sa place
    if (decision === 'approve' && (await actsForTeam(tx, listing, actorId))) {
      const [step] = await tx.select({ last: lastStepSql }).from(accessRequests).where(eq(accessRequests.id, req.id));
      if (req.status === 'approved' || req.revokedAt || ['transfer.access_revoked', 'transfer.access_consent_requested'].includes(step?.last ?? '')) throw new AppError(403, 'SELLER_CONSENT_REQUIRED', 'Seul le cédant peut redonner son accord pour ce repreneur.');
    }
    const status = decision === 'approve' ? 'approved' : 'declined';
    // Accord ou refus : la fermeture précédente ne compte plus
    const [u] = await tx.update(accessRequests).set({ status, decidedById: actorId, decidedAt: new Date(), revokedAt: null }).where(eq(accessRequests.id, req.id)).returning();
    if (status === 'approved') {
      await enqueueTuples(tx, { writes: [{ user: userRef(req.buyerId), relation: 'viewer', object: roomRef(listing.id) }] });
    } else if (req.status === 'approved') {
      // Ancien accord devenu caduc (requestStatusSql) : son droit de lecture n'avait pas été retiré
      await enqueueTuples(tx, { deletes: [{ user: userRef(req.buyerId), relation: 'viewer', object: roomRef(listing.id) }] });
    }
    if (status === 'approved') await notifyAccepted(tx, l, req.buyerId);
    else await notify(tx, { userId: req.buyerId, type: 'transfer.declined', title: (await notifText(tx, 'cession_dossier_refuse')).title, body: l.title });
    await audit(tx, { actorId, action: `transfer.access_${status}`, targetType: 'access_request', targetId: req.id });
    return u!;
  });
}

/**
 * Fermeture d'un accès déjà ouvert, par le cédant ou l'équipe Wisal : la demande passe à « refusée » et le droit de lecture
 * est retiré. Possible quel que soit le statut de l'annonce (cession retirée, discussions rompues).
 */
export async function revokeAccess(db: Db, requestId: string, actorId: string, listingId?: string) {
  return db.transaction(async (tx) => {
    const [req] = await tx.select().from(accessRequests).where(and(eq(accessRequests.id, requestId), listingId ? eq(accessRequests.listingId, listingId) : undefined)).for('update');
    if (!req) throw AppError.notFound('Demande introuvable.');
    const [now] = await tx.select({ status: requestStatusSql }).from(accessRequests).where(eq(accessRequests.id, req.id));
    if (now?.status !== 'approved') throw AppError.conflict('NOT_APPROVED', 'Seul un accès ouvert peut être fermé.');
    const [l] = await tx.select().from(listings).where(eq(listings.id, req.listingId));
    if (!l) throw AppError.notFound('Annonce introuvable.');
    const at = new Date();
    await tx.update(accessRequests).set({ status: 'declined', decidedById: actorId, decidedAt: at, revokedAt: at }).where(eq(accessRequests.id, req.id));
    await enqueueTuples(tx, { deletes: [{ user: userRef(req.buyerId), relation: 'viewer', object: roomRef(l.id) }] });
    await notify(tx, { userId: req.buyerId, type: 'transfer.access_revoked', title: (await notifText(tx, 'cession_dossier_ferme')).title, body: l.title });
    await audit(tx, { actorId, action: 'transfer.access_revoked', targetType: 'access_request', targetId: req.id, meta: { listingId: l.id, buyerId: req.buyerId } });
    return { id: req.id, status: 'declined' as const };
  });
}

/**
 * Réouverture d'un accès fermé par erreur (jamais après un refus, ni sur une annonce retirée). Personne ne défait la décision
 * de l'autre : le cédant ne rouvre que ce que son côté a fermé ; l'équipe rouvre ses propres fermetures, et propose seulement
 * la réouverture de celles du cédant (demande « pré-qualifiée » : lui seul redonne l'accord).
 */
export async function reopenAccess(db: Db, requestId: string, actorId: string, listingId?: string) {
  const [found] = await db.select({ listingId: accessRequests.listingId }).from(accessRequests).where(and(eq(accessRequests.id, requestId), listingId ? eq(accessRequests.listingId, listingId) : undefined));
  if (!found) throw AppError.notFound('Demande introuvable.');
  return db.transaction(async (tx) => {
    // Même ordre de verrous que sellerDecide et closeAllAccess : annonce puis demande
    const [l] = await tx.select().from(listings).where(eq(listings.id, found.listingId)).for('update');
    if (!l) throw AppError.notFound('Annonce introuvable.');
    assertNotHeld(l);
    if (l.status === 'archived') throw AppError.conflict('LISTING_ARCHIVED', 'Cette annonce est retirée : remettez-la en ligne avant d’ouvrir l’accès au dossier.');
    const [req] = await tx.select().from(accessRequests).where(eq(accessRequests.id, requestId)).for('update');
    if (!req) throw AppError.notFound('Demande introuvable.');
    const [closure] = await tx.select(closureSql).from(accessRequests).where(eq(accessRequests.id, req.id));
    if (!closure?.revoked) throw AppError.conflict('NOT_REVOKED', 'Seul un accès ouvert puis fermé peut être rouvert.');
    const team = await actsForTeam(tx, l, actorId);
    if (!team && !closure.bySeller) throw new AppError(403, 'CLOSED_BY_TEAM', 'Cet accès a été fermé par l’équipe Wisal : contactez-nous pour le rouvrir.');
    const meta = { listingId: l.id, buyerId: req.buyerId };
    if (team && closure.bySeller) {
      // `revokedAt` reste jusqu'à la décision du cédant : elle dit que lui seul peut redonner l'accord
      await tx.update(accessRequests).set({ status: 'prequalified', decidedById: null, decidedAt: null, revokedAt: req.revokedAt ?? new Date() }).where(eq(accessRequests.id, req.id));
      await notify(tx, { userId: l.ownerId, type: 'transfer.access_request', title: (await notifText(tx, 'cession_accord_a_redonner')).title, body: l.title, link: `/espace/cessions/demandes?annonce=${l.id}` });
      await audit(tx, { actorId, action: 'transfer.access_consent_requested', targetType: 'access_request', targetId: req.id, meta });
      return { id: req.id, status: 'prequalified' as const };
    }
    await tx.update(accessRequests).set({ status: 'approved', decidedById: actorId, decidedAt: new Date(), revokedAt: null }).where(eq(accessRequests.id, req.id));
    await enqueueTuples(tx, { writes: [{ user: userRef(req.buyerId), relation: 'viewer', object: roomRef(l.id) }] });
    await notifyAccepted(tx, l, req.buyerId);
    await audit(tx, { actorId, action: 'transfer.access_reopened', targetType: 'access_request', targetId: req.id, meta });
    return { id: req.id, status: 'approved' as const };
  });
}

/** Accès en lecture à la data room (liste et lien d'un document) : propriétaire, éditeurs autorisés, ou repreneur approuvé tant que le dossier est ouvert (roomOpen). */
export async function assertRoomAccess(db: Db, listing: Listing, userId: string): Promise<'editor' | 'viewer'> {
  if (holdOf(listing)) return visibleTo(listing, userId).then(() => 'editor');
  if (await mayEdit(listing, userId)) return 'editor';
  // Cession retirée : dossier fermé à tous les repreneurs, y compris pour un accès ouvert avant cette règle
  if (listing.status === 'archived') throw AppError.forbidden('Accès au dossier réservé aux repreneurs approuvés.');
  const [req] = await db
    .select({ status: requestStatusSql, resubmitted: resubmittedSql })
    .from(accessRequests)
    .where(and(eq(accessRequests.listingId, listing.id), eq(accessRequests.buyerId, userId)));
  const suspended = () => new AppError(403, 'ROOM_SUSPENDED', 'Dossier suspendu : cette cession n’est pas en ligne pour le moment. Votre accès reprendra tout seul à sa remise en ligne.');
  if (req?.status === 'approved') {
    if (!roomOpen(listing) || req.resubmitted) throw suspended();
    return 'viewer';
  }
  // Demande refusée ou accès fermé : refus immédiat, sans attendre le retrait du droit par la file (outbox)
  if (req) throw AppError.forbidden('Accès au dossier réservé aux repreneurs approuvés.');
  // Droit de lecture propre au dossier : pas celui d'une personne partie de la structure, qu'OpenFGA ne sait pas encore (mayEdit l'a refusée)
  if ((await check(userId, 'can_view', roomRef(listing.id))) && !(await check(userId, 'can_manage', roomRef(listing.id)))) {
    if (!roomOpen(listing)) throw suspended();
    return 'viewer';
  }
  throw AppError.forbidden('Accès au dossier réservé aux repreneurs approuvés.');
}

/** Demandes d'accès au dossier du repreneur connecté (espace personnel). */
export async function myRequests(db: Db, buyerId: string) {
  const rows = await db
    .select({
      id: accessRequests.id,
      listingId: accessRequests.listingId,
      listingSlug: listings.slug,
      listingTitle: listings.title,
      status: requestStatusSql,
      resubmitted: resubmittedSql,
      ndaVersion: accessRequests.ndaVersion,
      /** Accord en vigueur pour que le cédant lise nom et message ; vide : demande anonyme. */
      shareConsentAt: sql<Date | null>`(case when ${accessRequests.shareWithdrawnAt} is null then ${accessRequests.shareConsentAt} end)`.mapWith(accessRequests.shareConsentAt),
      createdAt: accessRequests.createdAt,
      listingStatus: listings.status,
      expiresAt: listings.expiresAt,
    })
    .from(accessRequests)
    .innerJoin(listings, eq(listings.id, accessRequests.listingId))
    .where(and(eq(accessRequests.buyerId, buyerId), notHeld))
    .orderBy(desc(accessRequests.createdAt))
    .limit(200);
  // `suspended` : accès accordé, mais dossier fermé tant que la cession n'est pas de nouveau en ligne
  return rows.map(({ listingStatus, expiresAt, resubmitted, ...r }) => ({ ...r, suspended: r.status === 'approved' && (resubmitted || !roomOpen({ status: listingStatus, expiresAt })) }));
}

/**
 * Demandes que le cédant peut voir : pré-qualifiées par l'équipe Wisal, quelle que soit la suite. Une demande écartée
 * par l'équipe (« declined » sans pré-qualification) ne lui est jamais montrée. La pré-qualification a sa date
 * (dans le journal avant le 24/12/2026) ; une demande refusée par le cédant lui-même l'a forcément été.
 */
const visibleToSeller = () =>
  and(
    ne(accessRequests.status, 'requested'),
    or(
      ne(accessRequests.status, 'declined'),
      isNotNull(accessRequests.prequalifiedAt),
      eq(accessRequests.decidedById, listings.ownerId),
      sql`exists (select 1 from ${auditLogs} where ${auditLogs.targetType} = 'access_request' and ${auditLogs.targetId} = ${accessRequests.id}::text and ${auditLogs.action} = 'transfer.access_prequalified')`,
    ),
  );

export async function listRequests(db: Db, viewerId: string, where: { listingId?: string; ownerId?: string; forSeller?: boolean; status?: 'requested' | 'prequalified' | 'approved' | 'declined' }) {
  const rows = await db
    .select({
      id: accessRequests.id,
      listingId: accessRequests.listingId,
      listingTitle: listings.title,
      listingSlug: listings.slug,
      status: requestStatusSql,
      /** Accès fermé individuellement que ce lecteur peut rouvrir (`decision: 'reopen'`). */
      reopenable: reopenableSql(viewerId),
      /** Accès ouvert puis fermé, par le cédant ou par l'équipe ; vide pour un refus. */
      closedBy: closedBySql,
      prequalifiedAt: accessRequests.prequalifiedAt,
      revokedAt: accessRequests.revokedAt,
      message: accessRequests.message,
      ndaVersion: accessRequests.ndaVersion,
      ndaAcceptedAt: accessRequests.ndaAcceptedAt,
      shareConsentAt: accessRequests.shareConsentAt,
      shareWithdrawnAt: accessRequests.shareWithdrawnAt,
      createdAt: accessRequests.createdAt,
      buyer: { id: users.id, firstName: users.firstName, lastName: users.lastName, accountType: users.accountType },
    })
    .from(accessRequests)
    .innerJoin(users, eq(users.id, accessRequests.buyerId))
    .innerJoin(listings, eq(listings.id, accessRequests.listingId))
    .where(
      and(
        where.listingId ? eq(accessRequests.listingId, where.listingId) : undefined,
        where.ownerId ? eq(listings.ownerId, where.ownerId) : undefined,
        where.status ? sql`${requestStatusSql} = ${where.status}` : undefined,
        where.forSeller ? and(visibleToSeller(), notHeld) : undefined,
      ),
    )
    .orderBy(desc(accessRequests.createdAt));
  // `identityShared` : accord du repreneur en vigueur. Sans lui, le cédant ne lit que le type de compte
  // (`buyer.id` est alors celui de la demande : l'ancien site attend une valeur, celle du compte le trahirait) ; l'équipe lit toujours tout
  return rows.map((r) => {
    const identityShared = Boolean(r.shareConsentAt && !r.shareWithdrawnAt);
    if (!where.forSeller || identityShared) return { ...r, identityShared };
    return { ...r, identityShared, message: null, buyer: { id: r.id, firstName: textOf('api.cession.repreneur_anonyme'), lastName: '', accountType: r.buyer.accountType } };
  });
}

/** Ouvertures des documents du dossier. Le cédant ne sait qui a lu que si ce repreneur a accepté d'être nommé ; jamais son adresse IP. */
export async function roomLog(db: Db, listing: Listing, documentIds: string[], viewerId: string) {
  const rows = await accessLog(db, documentIds);
  if (await actsForTeam(db, listing, viewerId)) return rows;
  const named = await db.select({ id: accessRequests.buyerId }).from(accessRequests).where(and(eq(accessRequests.listingId, listing.id), isNotNull(accessRequests.shareConsentAt), isNull(accessRequests.shareWithdrawnAt)));
  return rows.map((r) => ({ ...r, ip: null, userId: r.userId === viewerId || named.some((n) => n.id === r.userId) ? r.userId : null }));
}

/** Fourchette indicative, à confirmer par un expert. Coefficients réglables dans l'admin. */
export async function estimateValue(
  db: Db,
  input: { annualRevenue: number; annualProfit?: number | undefined; chairs: number; yearsActive: number; premisesOwned: boolean; equipmentValue?: number | undefined },
) {
  const c = await getSetting(db, 'transfer.valuation');
  const bonus = 1 + Math.min(input.yearsActive * c.seniorityBonusPerYear, c.seniorityBonusMax) + Math.max(0, input.chairs - 1) * c.chairBonus;
  const round = (v: number) => Math.round(v / 10_000) * 10_000;
  const goodwillLow = round(input.annualRevenue * c.revenueMultipleLow * bonus);
  const goodwillHigh = round(input.annualRevenue * c.revenueMultipleHigh * bonus);
  const equipment = input.equipmentValue ?? 0;
  return {
    goodwill: { low: goodwillLow, high: goodwillHigh },
    equipment,
    total: { low: goodwillLow + equipment, high: goodwillHigh + equipment },
    premisesNote: input.premisesOwned ? textOf('api.estimation.murs') : null,
    disclaimer: textOf('api.estimation.avertissement'),
  };
}

/** « Financer cette reprise » : lead Finance prérempli, traité par l'équipe Wisal. */
export async function financeDeal(db: Db, listingId: string, userId: string, input: { personalContribution?: number | undefined; message?: string | undefined; partnerConsent: boolean; partnerConsents?: { partnerId: string; consentVersion: string }[] | undefined; cabinetProjectId?: string | undefined }) {
  const l = await liveTransfer(db, listingId);
  // Le prix va au CRM dans tous les cas ; le demandeur ne le relit que si le cédant l'affichait à ce moment-là (publicLeadData)
  const askingPriceVisible = (l.details as { priceVisible?: boolean }).priceVisible === true;
  return createLead(db, userId, {
    rubric: 'finance',
    type: 'financement_reprise',
    subjectType: 'listing',
    subjectId: l.id,
    city: l.city,
    message: input.message,
    data: { purpose: 'reprise', listingTitle: l.title, askingPrice: l.price, askingPriceVisible, personalContribution: input.personalContribution ?? null },
    source: {},
    partnerConsent: input.partnerConsent,
    partnerConsents: input.partnerConsents,
    cabinetProjectId: input.cabinetProjectId,
  });
}
