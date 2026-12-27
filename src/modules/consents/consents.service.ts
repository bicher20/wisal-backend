import { createHash, createHmac } from 'node:crypto';
import { and, asc, desc, eq, gt, inArray, isNull, ne, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { env } from '../../config/env.js';
import type { Db, DbOrTx } from '../../db/client.js';
import { consentTexts, leadConsents, leadEvents, leads, memberships, organizations, partners, proProfiles, projectForwards, projectRequests, users, type Lead, type LeadConsent, type Partner } from '../../db/schema.js';
import { sendMail } from '../../shared/email/mailer.js';
import { isDeletedEmail } from '../../shared/example-data.js';
import { AppError } from '../../shared/utils/AppError.js';
import { cleanName } from '../../shared/validation/noms.js';
import { hashToken, safeEqual } from '../../shared/utils/crypto.js';
import { audit } from '../audit/audit.service.js';
import { refreshContentCache, textOf } from '../content/content.service.js';
import { renderMail } from '../emails/emails.templates.js';
import type { LeadRubric } from '../leads/leads.schema.js';
import { notifText, notify, teamText } from '../notifications/notifications.service.js';
import { recordTeamEvent } from '../team-notifications/team-notifications.service.js';

/**
 * Accords de partage par partenaire NOMMÉ (A06-1). Preuve : la demande, le partenaire et le nom montré, le texte exact, la date,
 * l'origine, le retrait. L'ancien accord général (`leads.partner_consent_at`) reste en historique et ne permet plus rien. Il n'est
 * jamais écrit par un accord nommé : l'API précédente, en cas de retour, refuserait la transmission au lieu de l'élargir.
 */
type Origin = 'form' | 'space' | 'email_link';
type Kind = 'partner_share' | 'academy_contact';
const DAY = 24 * 3600_000;

const TEXT_KEY = { partner_share: 'consentement.partage_partenaire', academy_contact: 'consentement.coordonnees_formation' } as const;
const NAME_VAR = { partner_share: 'partenaire', academy_contact: 'organisme' } as const;

/** Texte exact à montrer pour ce destinataire, et l'empreinte du texte ET du nom (U2) : un nom ou un texte changé en donne une autre. */
export async function consentText(db: DbOrTx, kind: Kind, name: string): Promise<{ version: string; text: string }> {
  await refreshContentCache(db);
  const text = textOf(TEXT_KEY[kind], { [NAME_VAR[kind]]: name });
  return { version: createHash('sha256').update(JSON.stringify([kind, 'fr', name, text])).digest('hex'), text };
}

/** Vérifie que ce qui a été lu est bien le texte et le nom en vigueur, et garde ce texte comme preuve. */
export async function keepText(tx: DbOrTx, kind: Kind, name: string, seen: string | undefined): Promise<string> {
  const { version, text } = await consentText(tx, kind, name);
  if (seen !== version) throw AppError.conflict('CONSENT_TEXT_CHANGED', 'Le texte de l’accord ou le nom du destinataire a changé : relisez-le avant de l’accepter.');
  await tx.insert(consentTexts).values({ version, kind, body: text }).onConflictDoNothing();
  return version;
}

// ------------------------------------------------------------------ Partenaires

const unavailable = () => AppError.badRequest('PARTNER_UNAVAILABLE', 'Ce partenaire n’est pas proposé pour cette demande.');

/**
 * SEULE règle « ce partenaire peut être accepté », pour ce qui est proposé comme pour ce qui est enregistré (B8-2). `rubric` : formulaire où il est
 * coché ; absent : professionnel choisi pour un projet, ou partenaire demandé par l'équipe. Pas encore de partenaire pour une structure : créé à l'accord.
 */
const acceptable = (p: Pick<Partner, 'active' | 'rubrics'>, rubric?: LeadRubric) => p.active && (rubric === undefined || p.rubrics.includes(rubric));

/**
 * Nom que le client lit. Partenaire lié à une structure du site : celui de la structure qui recevra ses coordonnées ; si le nom choisi par
 * l'équipe diffère, les deux (W1). `lock` : le nom de la structure ne change plus jusqu'à la fin de la transaction.
 */
export async function shownName(db: DbOrTx, p: Pick<Partner, 'name' | 'organizationId'>, lock = false): Promise<string> {
  if (!p.organizationId) return p.name;
  const query = db.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, p.organizationId));
  const [org] = await (lock ? query.for('share') : query);
  const structure = cleanName(org!.name);
  if (sameName(p.name, structure)) return p.name;
  await refreshContentCache(db);
  return textOf('consentement.partenaire_structure', { partenaire: p.name, structure });
}

/** Partenaires proposés dans les formulaires d'une rubrique, chacun avec son texte et son empreinte. */
export async function offeredPartners(db: DbOrTx, rubric: LeadRubric) {
  const rows = await db.select().from(partners).where(eq(partners.active, true)).orderBy(asc(partners.name));
  const out = [];
  for (const p of rows.filter((x) => acceptable(x, rubric))) {
    const name = await shownName(db, p);
    out.push({ id: p.id, name, ...(await consentText(db, 'partner_share', name)) });
  }
  return out;
}

/** Un client a déjà accepté ce partenaire, même s'il s'est retiré depuis : nom et structure ne changent plus (U1). */
export const everAccepted = async (db: DbOrTx, partnerId: string) => (await db.select({ id: leadConsents.id }).from(leadConsents).where(eq(leadConsents.partnerId, partnerId)).limit(1)).length > 0;

/** Nom libre pour cette structure. Homonymes : la ville, puis un numéro, départagent. */
async function freeName(db: DbOrTx, organizationId: string, partnerId: string | null): Promise<string> {
  const [org] = await db.select({ name: organizations.name, city: organizations.city }).from(organizations).where(eq(organizations.id, organizationId));
  const base = cleanName(org!.name);
  const last = `${base} (${organizationId.slice(0, 8)})`;
  for (const name of [base, ...(org!.city ? [`${base} (${org!.city})`] : [])]) {
    const [taken] = await db.select({ id: partners.id }).from(partners).where(and(sql`lower(${partners.name}) = lower(${name})`, partnerId ? ne(partners.id, partnerId) : undefined));
    if (!taken) return name;
  }
  return last;
}

/**
 * Nom sous lequel une structure du site est (ou serait) acceptée : celui du premier accord s'il y en a un, sinon son nom actuel. Un
 * partenaire proposé dans les formulaires garde le nom choisi par l'équipe.
 */
async function nameFor(db: DbOrTx, organizationId: string): Promise<{ partner: Partner | undefined; name: string }> {
  // L'actif ; à défaut le plus récent (structure renommée puis désactivée par l'équipe)
  const [partner] = await db.select().from(partners).where(eq(partners.organizationId, organizationId)).orderBy(desc(partners.active), desc(partners.createdAt)).limit(1);
  if (partner && (partner.rubrics.length || (await everAccepted(db, partner.id)))) return { partner, name: partner.name };
  return { partner, name: await freeName(db, organizationId, partner?.id ?? null) };
}

/** Ce que le client lit avant d'accepter cette structure. N'écrit rien. `active` faux : l'équipe l'a désactivée comme partenaire, un accord serait refusé (W3). */
export async function organizationOffer(db: DbOrTx, organizationId: string): Promise<{ offer: { name: string; version: string; text: string }; active: boolean }> {
  const found = await nameFor(db, organizationId);
  const name = await shownName(db, { name: found.name, organizationId });
  return { offer: { name, ...(await consentText(db, 'partner_share', name)) }, active: !found.partner || acceptable(found.partner) };
}

/** Professionnels publiés que le client souhaite, à accepter dès le formulaire. */
export async function offeredProfessionals(db: DbOrTx, profileIds: string[]) {
  const rows = await db.select({ profileId: proProfiles.id, organizationId: proProfiles.organizationId }).from(proProfiles).where(and(inArray(proProfiles.id, profileIds), eq(proProfiles.status, 'published')));
  const out = [];
  for (const { profileId, organizationId } of rows) {
    const { offer, active } = await organizationOffer(db, organizationId);
    if (active) out.push({ profileId, ...offer });
  }
  return out;
}

/**
 * Partenaire d'une structure du site (professionnel, fournisseur), créé au premier besoin et proposé dans aucun formulaire ; jamais encore
 * accepté, il suit le nom de la structure. À appeler AVANT la transaction qui prend la demande, jamais dedans : deux transactions qui le
 * créeraient en tenant l'une la demande, l'autre le partenaire, s'attendraient sans fin.
 */
export async function ensurePartner(db: Db, organizationId: string): Promise<Partner> {
  for (let i = 0; ; i++) {
    try {
      return await db.transaction(async (tx) => {
        await lockPartnersOf(tx, organizationId);
        const { partner, name } = await nameFor(tx, organizationId);
        if (partner?.name === name) return partner;
        const [saved] = partner ? await tx.update(partners).set({ name }).where(eq(partners.id, partner.id)).returning() : await tx.insert(partners).values({ name, organizationId, rubrics: [] }).returning();
        return saved!;
      });
    } catch (err) {
      // Créé ou nommé au même instant par une autre demande : relire
      if (i === 3 || ((err as { cause?: { code?: string } }).cause?.code ?? (err as { code?: string }).code) !== '23505') throw err;
    }
  }
}

/** Partenaires d'une structure, verrouillés. Toujours APRÈS les personnes (`lockPractitioners`) et AVANT la ligne de la structure : un accord prend les verrous dans cet ordre. */
export const lockPartnersOf = (tx: DbOrTx, organizationId: string) => tx.select().from(partners).where(eq(partners.organizationId, organizationId)).orderBy(asc(partners.id)).for('update');

/** Même nom, ou homonyme départagé par `freeName`. */
const sameName = (partner: string, structure: string) => `${partner.toLowerCase()} (`.startsWith(`${cleanName(structure).toLowerCase()} (`);
/** Exactement un nom que `freeName` donne à cette structure : « Studio (Atlas) » n'est pas celui de « Studio », sauf si sa ville est Atlas (B8-8). */
const namedAfter = (partner: string, o: { id: string; name: string; city: string | null }) => {
  const base = cleanName(o.name);
  return [base, ...(o.city ? [`${base} (${o.city})`] : []), `${base} (${o.id.slice(0, 8)})`].some((n) => n.toLowerCase() === partner.toLowerCase());
};

/**
 * Structure renommée, nouveau nom vérifié (décision du 24/12/2026). Partenaire déjà accepté : il est désactivé tel quel et un autre s'ouvre au
 * nom actuel, dans les mêmes rubriques ; les accords donnés gardent l'ancien nom et restent valables pour leur demande, car la structure est la
 * même. Jamais accepté : il est renommé. Nom commercial choisi par l'équipe : inchangé. Partenaire désactivé : le reste.
 * À appeler après `lockPartnersOf`, dans la transaction qui valide le nom. `before` : nom précédent, s'il est connu.
 */
export async function followRename(tx: DbOrTx, organizationId: string, actorId: string, before?: { name: string; city: string | null }): Promise<void> {
  const all = await lockPartnersOf(tx, organizationId);
  const current = all.find((p) => p.active);
  const [org] = await tx.select({ id: organizations.id, name: organizations.name, city: organizations.city }).from(organizations).where(eq(organizations.id, organizationId));
  if (!current || !org || namedAfter(current.name, org)) return;
  // Seule la ville a changé : le nom accepté reste le sien
  if (before && cleanName(before.name) === cleanName(org.name)) return;
  const [last] = await tx.select({ shown: leadConsents.partnerName }).from(leadConsents).where(eq(leadConsents.partnerId, current.id)).orderBy(desc(leadConsents.grantedAt)).limit(1);
  // Le client a lu ce nom seul : c'était celui de la structure
  if (current.rubrics.length && last?.shown !== current.name && !(before && namedAfter(current.name, { id: org.id, ...before }))) return;
  if (!last) {
    const name = await freeName(tx, organizationId, current.id);
    await tx.update(partners).set({ name }).where(eq(partners.id, current.id));
    await audit(tx, { actorId, action: 'partner.updated', targetType: 'partner', targetId: current.id, meta: { before: { name: current.name }, after: { name }, reason: 'organization_renamed' } });
    return;
  }
  await tx.update(partners).set({ active: false }).where(eq(partners.id, current.id));
  // Nom repris : l'ancien partenaire du même nom est rouvert, un nom n'appartient qu'à un partenaire
  const former = all.find((p) => !p.active && namedAfter(p.name, org));
  const [next] = former
    ? await tx.update(partners).set({ active: true, rubrics: current.rubrics }).where(eq(partners.id, former.id)).returning()
    : await tx.insert(partners).values({ name: await freeName(tx, organizationId, null), organizationId, rubrics: current.rubrics }).returning();
  await audit(tx, { actorId, action: 'partner.replaced', targetType: 'partner', targetId: next!.id, meta: { replaces: current.id, name: next!.name, formerName: current.name, reason: 'organization_renamed' } });
}

/** Partenaire lu pour un accord. Verrou partagé : un changement de nom ou de structure attend, puis voit l'accord et est refusé (U1). */
const lockPartners = (tx: DbOrTx, where: SQL | undefined) => tx.select().from(partners).where(where).orderBy(asc(partners.id)).for('share');

/** Partenaire accepté et l'empreinte de ce que le client a lu. */
export type Accepted = Partner & { version: string };
export type Share = { partners: Accepted[] } | null;
type SeenOrganization = { organizationId: string; consentVersion: string };

/** Accords cochés dans un formulaire. `null` : le formulaire n'en parle pas (ancien site). */
export async function resolveShare(tx: DbOrTx, rubric: LeadRubric, input: { partnerConsents?: { partnerId: string; consentVersion: string }[] | undefined }, organizationsSeen: SeenOrganization[] | undefined): Promise<Share> {
  if (!input.partnerConsents && !organizationsSeen) return null;
  const seen = new Map((input.partnerConsents ?? []).map((c) => [c.partnerId, c.consentVersion]));
  const orgs = new Map((organizationsSeen ?? []).map((o) => [o.organizationId, o.consentVersion]));
  const rows = seen.size + orgs.size ? await lockPartners(tx, or(seen.size ? inArray(partners.id, [...seen.keys()]) : undefined, orgs.size ? and(inArray(partners.organizationId, [...orgs.keys()]), eq(partners.active, true)) : undefined)) : [];
  const accepted: Accepted[] = [];
  for (const p of rows) {
    const byForm = seen.get(p.id);
    if (!acceptable(p, byForm === undefined ? undefined : rubric)) throw unavailable();
    const name = await shownName(tx, p, true);
    accepted.push({ ...p, name, version: await keepText(tx, 'partner_share', name, byForm ?? orgs.get(p.organizationId!)) });
  }
  if ([...seen.keys()].some((id) => !rows.some((p) => p.id === id)) || [...orgs.keys()].some((id) => !rows.some((p) => p.organizationId === id))) throw unavailable();
  return { partners: accepted };
}

// ------------------------------------------------------------------ Accord et retrait

const active = (leadId: string) => and(eq(leadConsents.leadId, leadId), isNull(leadConsents.withdrawnAt));
export const activeConsents = (db: DbOrTx, leadId: string): Promise<LeadConsent[]> => db.select().from(leadConsents).where(active(leadId)).orderBy(asc(leadConsents.grantedAt));

/**
 * Date de l'accord en vigueur pour cette structure. Seconde barrière (U1) : la structure doit être celle qui a été acceptée, gardée dans
 * l'événement de l'accord ; un partenaire passé à une autre structure n'ouvre rien à personne.
 */
export const acceptedAtSql = (leadId: SQLWrapper | string, organizationId: SQLWrapper | string) =>
  sql<string | null>`(select lc.granted_at from lead_consents lc join partners pa on pa.id = lc.partner_id join lead_events ev on ev.lead_id = lc.lead_id and ev.meta->>'consentId' = lc.id::text where lc.lead_id = ${leadId} and lc.withdrawn_at is null and pa.organization_id = ${organizationId} and ev.meta->>'organizationId' = pa.organization_id::text limit 1)`;

/** Structures que le demandeur accepte pour cette demande. */
export async function acceptedOrganizations(db: DbOrTx, leadId: string): Promise<Set<string>> {
  const rows = await db
    .select({ id: partners.organizationId })
    .from(leadConsents)
    .innerJoin(partners, eq(partners.id, leadConsents.partnerId))
    .innerJoin(leadEvents, and(eq(leadEvents.leadId, leadConsents.leadId), sql`${leadEvents.meta}->>'consentId' = ${leadConsents.id}::text`, sql`${leadEvents.meta}->>'organizationId' = ${partners.organizationId}::text`))
    .where(active(leadId));
  return new Set(rows.flatMap((r) => r.id ?? []));
}

type LeadRef = Pick<Lead, 'id' | 'reference' | 'assigneeId'>;

/** Enregistre des accords. La demande est verrouillée par l'appelant (ou vient d'être créée). Renvoie les accords nouveaux. */
export async function grantConsents(tx: DbOrTx, lead: LeadRef, share: NonNullable<Share>, by: { origin: Origin; userId: string | null }): Promise<Partner[]> {
  if (!share.partners.length) return [];
  const rows = await tx
    .insert(leadConsents)
    .values(share.partners.map((p) => ({ leadId: lead.id, partnerId: p.id, partnerName: p.name, textVersion: p.version, origin: by.origin, grantedById: by.userId })))
    .onConflictDoNothing()
    .returning({ id: leadConsents.id, partnerId: leadConsents.partnerId });
  const fresh = share.partners.flatMap((p) => rows.filter((r) => r.partnerId === p.id).map((r) => ({ ...p, consentId: r.id })));
  for (const p of fresh) await audit(tx, { actorId: by.userId, action: 'lead.consent_granted', targetType: 'lead', targetId: lead.id, meta: { partnerId: p.id, partnerName: p.name, organizationId: p.organizationId, version: p.version, origin: by.origin } });
  if (fresh.length) await tx.insert(leadEvents).values(fresh.map((p) => ({ leadId: lead.id, type: 'note' as const, actorId: by.userId, meta: { kind: 'consent_granted', consentId: p.consentId, partnerId: p.id, partnerName: p.name, organizationId: p.organizationId, origin: by.origin } })));
  await syncForwards(tx, lead.id, fresh.flatMap((p) => p.organizationId ?? []), true);
  return fresh;
}

/**
 * Accords cochés par un visiteur à l'adresse d'un compte existant (E1) : proposés au titulaire dans son espace, comme une demande de
 * l'équipe. Rien n'est accordé tant qu'il ne les a pas confirmés lui-même.
 */
export async function askHolder(tx: DbOrTx, lead: Pick<Lead, 'id' | 'reference' | 'requesterId'>, share: NonNullable<Share>): Promise<void> {
  if (!share.partners.length) return;
  await tx.insert(leadEvents).values(share.partners.map((p) => ({ leadId: lead.id, type: 'note' as const, meta: { kind: 'consent_requested', origin: 'form', partnerId: p.id, partnerName: p.name } })));
  if (lead.requesterId) await notify(tx, { userId: lead.requesterId, type: 'lead.consent_requested', ...(await notifText(tx, 'accord_demande', { partenaires: share.partners.map((p) => p.name).join(', '), reference: lead.reference })), link: '/espace/demandes' });
}

/** Professionnels déjà sollicités : coordonnées ouvertes ou refermées avec l'accord, et ils le savent. */
async function syncForwards(tx: DbOrTx, leadId: string, organizationIds: string[], open: boolean): Promise<void> {
  if (!organizationIds.length) return;
  const rows = await tx
    .select({ id: projectForwards.id, organizationId: proProfiles.organizationId, reference: leads.reference })
    .from(projectForwards)
    .innerJoin(projectRequests, eq(projectRequests.id, projectForwards.requestId))
    .innerJoin(leads, eq(leads.id, projectRequests.leadId))
    .innerJoin(proProfiles, eq(proProfiles.id, projectForwards.profileId))
    .where(and(eq(projectRequests.leadId, leadId), inArray(proProfiles.organizationId, organizationIds), ne(projectForwards.contactShared, open)));
  // Rien ne change pour eux (structure déjà acceptée sous un autre nom) : rien n'est annoncé (B8-4)
  if (!rows.length) return;
  await tx.update(projectForwards).set({ contactShared: open }).where(inArray(projectForwards.id, rows.map((r) => r.id)));
  const members = await tx.select({ userId: memberships.userId, organizationId: memberships.organizationId }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(inArray(memberships.organizationId, organizationIds), eq(users.status, 'active')));
  const text = await notifText(tx, open ? 'projet_coordonnees_ouvertes' : 'projet_coordonnees_retirees', { reference: rows[0]!.reference });
  await notify(tx, members.map((m) => ({ userId: m.userId, type: open ? 'project.contact_opened' : 'project.contact_closed', ...text, link: `/espace/pro/demandes/${rows.find((r) => r.organizationId === m.organizationId)!.id}` })));
}

/**
 * Accords retirés sous lesquels quelque chose a été transmis : activité ou étape « Transmis au partenaire » (A22, K3), ou coordonnées d'un
 * projet ouvertes à ce professionnel. Seulement depuis cet accord : pour un accord précédent, l'équipe a déjà été chargée de prévenir.
 */
async function sentUnder(tx: DbOrTx, leadId: string, gone: LeadConsent[]): Promise<LeadConsent[]> {
  if (!gone.length) return [];
  const events = await tx
    .select({ partnerId: sql<string | null>`${leadEvents.meta}->>'partnerId'`, at: leadEvents.createdAt })
    .from(leadEvents)
    .where(and(eq(leadEvents.leadId, leadId), or(eq(leadEvents.type, 'transferred_to_partner'), and(eq(leadEvents.type, 'stage_changed'), sql`${leadEvents.meta}->>'stage' = 'transferred'`))));
  const opened = await tx
    .select({ partnerId: partners.id })
    .from(projectForwards)
    .innerJoin(projectRequests, eq(projectRequests.id, projectForwards.requestId))
    .innerJoin(proProfiles, eq(proProfiles.id, projectForwards.profileId))
    .innerJoin(partners, eq(partners.organizationId, proProfiles.organizationId))
    .where(and(eq(projectRequests.leadId, leadId), eq(projectForwards.contactShared, true)));
  // Structure renommée entre l'accord et la transmission : même structure, autre partenaire
  const wanted = [...gone.map((c) => c.partnerId), ...events.flatMap((e) => e.partnerId ?? [])];
  const orgOf = new Map((await tx.select({ id: partners.id, organizationId: partners.organizationId }).from(partners).where(inArray(partners.id, wanted))).map((p) => [p.id, p.organizationId]));
  const same = (a: string | null, b: string) => a === b || Boolean(a && orgOf.get(a) && orgOf.get(a) === orgOf.get(b));
  return gone.filter((c) => opened.some((o) => o.partnerId === c.partnerId) || events.some((e) => same(e.partnerId, c.partnerId) && e.at >= c.grantedAt));
}

/**
 * Retrait : plus aucune transmission, tout de suite. `partnerIds` absent : tous les accords, ancien accord général compris. Ce qui a
 * déjà été transmis n'est pas repris : l'équipe est chargée de prévenir le partenaire. Sans effet s'il n'y a rien à retirer.
 * Structure renommée et encore acceptée sous son autre nom : l'ancienne ligne est datée, sans rien refermer ni annoncer (B8-4). Rend le
 * nombre d'accords vraiment perdus.
 */
export async function withdrawConsents(tx: DbOrTx, lead: LeadRef & Pick<Lead, 'partnerConsentAt'>, by: { origin: Origin; userId: string | null }, partnerIds?: string[]): Promise<number> {
  if (partnerIds && !partnerIds.length) return 0;
  const dated = await tx
    .update(leadConsents)
    .set({ withdrawnAt: sql`greatest(now(), ${leadConsents.grantedAt})` })
    .where(and(active(lead.id), partnerIds ? inArray(leadConsents.partnerId, partnerIds) : undefined))
    .returning();
  const general = partnerIds ? null : lead.partnerConsentAt;
  if (general) await tx.update(leads).set({ partnerConsentAt: null }).where(eq(leads.id, lead.id));
  const still = dated.length ? await acceptedOrganizations(tx, lead.id) : new Set<string>();
  const renamed = still.size ? (await tx.select({ id: partners.id }).from(partners).where(and(inArray(partners.id, dated.map((c) => c.partnerId)), inArray(partners.organizationId, [...still])))).map((p) => p.id) : [];
  for (const c of dated.filter((x) => renamed.includes(x.partnerId))) await audit(tx, { actorId: by.userId, action: 'lead.consent_replaced', targetType: 'lead', targetId: lead.id, meta: { origin: by.origin, partnerId: c.partnerId, partnerName: c.partnerName, reason: 'organization_renamed' } });
  const gone = dated.filter((c) => !renamed.includes(c.partnerId));
  if (!gone.length && !general) return 0;
  const events = [...gone.map((c) => ({ partnerId: c.partnerId, partnerName: c.partnerName })), ...(general ? [{ generalConsentAt: general.toISOString() }] : [])];
  for (const e of events) {
    await tx.insert(leadEvents).values({ leadId: lead.id, type: 'note', actorId: by.userId, meta: { kind: 'consent_withdrawn', origin: by.origin, ...e } });
    await audit(tx, { actorId: by.userId, action: 'lead.consent_withdrawn', targetType: 'lead', targetId: lead.id, meta: { origin: by.origin, ...e } });
  }
  const sent = await sentUnder(tx, lead.id, gone);
  const orgs = gone.length ? await tx.select({ id: partners.organizationId }).from(partners).where(inArray(partners.id, gone.map((c) => c.partnerId))) : [];
  await syncForwards(tx, lead.id, orgs.flatMap((o) => o.id ?? []), false);
  for (const c of sent)
    await recordTeamEvent(tx, 'new_lead', { ...(await teamText(tx, 'equipe.accord_retire', { reference: lead.reference, partenaire: c.partnerName })), link: `/crm/leads/${lead.id}`, payload: { kind: 'consent_withdrawn', leadId: lead.id, partnerId: c.partnerId } });
  if (lead.assigneeId) await notify(tx, { userId: lead.assigneeId, type: 'lead.consent_withdrawn', ...(await notifText(tx, 'lead_accord_retire', { reference: lead.reference })), link: `/crm/leads/${lead.id}` });
  return gone.length;
}

/**
 * Demande d'aménagement rouverte après une clôture : les accords donnés à des professionnels avant ne valent plus, sauf celui du professionnel
 * retenu. Ce n'est pas un retrait du praticien : trace à part, et aucun avis d'effacement. Il peut accepter de nouveau chacun d'eux.
 */
export async function expireProfessionalConsents(tx: DbOrTx, leadId: string, requestId: string, chosenForwardId: string | null, actorId: string | null): Promise<void> {
  const [chosen] = chosenForwardId ? await tx.select({ organizationId: proProfiles.organizationId }).from(projectForwards).innerJoin(proProfiles, eq(proProfiles.id, projectForwards.profileId)).where(eq(projectForwards.id, chosenForwardId)) : [];
  const others = tx.select({ id: partners.id }).from(partners).innerJoin(proProfiles, eq(proProfiles.organizationId, partners.organizationId)).where(chosen ? ne(partners.organizationId, chosen.organizationId) : undefined);
  const gone = await tx.update(leadConsents).set({ withdrawnAt: sql`greatest(now(), ${leadConsents.grantedAt})` }).where(and(active(leadId), inArray(leadConsents.partnerId, others))).returning();
  await tx.update(projectForwards).set({ contactShared: false }).where(and(eq(projectForwards.requestId, requestId), chosenForwardId ? ne(projectForwards.id, chosenForwardId) : undefined));
  if (!gone.length) return;
  await refreshContentCache(tx);
  await tx.insert(leadEvents).values(gone.map((c) => ({ leadId, type: 'note' as const, actorId, body: textOf('historique.crm.accord_expire', { professionnel: c.partnerName }), meta: { kind: 'consent_expired', partnerId: c.partnerId, partnerName: c.partnerName } })));
  for (const c of gone) await audit(tx, { actorId, action: 'lead.consent_expired', targetType: 'lead', targetId: leadId, meta: { partnerId: c.partnerId, partnerName: c.partnerName, reason: 'request_reopened' } });
}

/** Demande close, ou relancée dans le CRM alors que celle du praticien est toujours close : aucun accord nouveau. */
async function assertOpen(tx: DbOrTx, lead: Lead): Promise<void> {
  const [closed] = await tx.select({ id: projectRequests.id }).from(projectRequests).where(and(eq(projectRequests.leadId, lead.id), inArray(projectRequests.status, ['cancelled', 'completed'])));
  if (lead.closedAt || closed) throw AppError.conflict('LEAD_CLOSED', 'Cette demande est clôturée.');
}

/**
 * Partenaire à qui transmettre : son accord est relu sous le verrou de la demande. Sans le nommer (ancien admin), accepté seulement
 * s'il n'y en a qu'un.
 */
export async function assertConsented(tx: DbOrTx, leadId: string, partnerId: string | undefined): Promise<LeadConsent> {
  const all = await activeConsents(tx, leadId);
  const chosen = partnerId ? all.find((c) => c.partnerId === partnerId) : all[0];
  if (!chosen) throw AppError.badRequest('NO_PARTNER_CONSENT', 'Le praticien n’a pas donné son accord pour ce partenaire : demandez-le-lui avant de transmettre.');
  if (!partnerId && all.length > 1) throw AppError.badRequest('PARTNER_REQUIRED', 'Le praticien a accepté plusieurs partenaires : indiquez à qui vous transmettez.');
  return chosen;
}

// ------------------------------------------------------------------ Demande d'accord par l'équipe

/** Vrai si l'équipe attend un accord pour cette demande : même règle que `pendingRequests`, pour une liste de demandes. */
export const consentAskedSql = (leadId: SQLWrapper) =>
  sql<boolean>`exists (select 1 from lead_events ev join partners pa on pa.id::text = ev.meta->>'partnerId' where ev.lead_id = ${leadId} and ev.meta->>'kind' = 'consent_requested' and pa.active and not exists (select 1 from lead_consents lc where lc.lead_id = ev.lead_id and lc.partner_id = pa.id and lc.withdrawn_at is null))`;

/** Partenaires dont l'accord a été demandé par l'équipe et n'a pas encore été donné. */
export async function pendingRequests(db: DbOrTx, leadId: string): Promise<{ partnerId: string; partnerName: string }[]> {
  const rows = await db
    .selectDistinct({ partnerId: partners.id, partnerName: partners.name, organizationId: partners.organizationId })
    .from(leadEvents)
    .innerJoin(partners, sql`${partners.id}::text = ${leadEvents.meta}->>'partnerId'`)
    .where(and(eq(leadEvents.leadId, leadId), sql`${leadEvents.meta}->>'kind' = 'consent_requested'`, eq(partners.active, true), sql`not exists (select 1 from lead_consents lc where lc.lead_id = ${leadId} and lc.partner_id = ${partners.id} and lc.withdrawn_at is null)`))
    .orderBy(asc(partners.name));
  const out = [];
  for (const { partnerId, partnerName, organizationId } of rows) out.push({ partnerId, partnerName: await shownName(db, { name: partnerName, organizationId }) });
  return out;
}

type Mail = Parameters<typeof sendMail>[0];

/** Client à qui écrire : son compte, sinon l'adresse saisie. Vide si elle a été effacée avec un compte supprimé. */
async function clientOf(tx: DbOrTx, lead: Lead): Promise<{ email: string; firstName: string; account: boolean } | null> {
  const [u] = lead.requesterId ? await tx.select({ email: users.email, firstName: users.firstName }).from(users).where(eq(users.id, lead.requesterId)) : [];
  const email = u?.email ?? lead.guestEmail;
  return email && !isDeletedEmail(email) ? { email, firstName: u?.firstName ?? lead.guestName ?? '', account: Boolean(u) } : null;
}

/**
 * Demande l'accord du client pour des partenaires (transaction de l'appelant, demande verrouillée). Une fois par jour et par
 * partenaire. Renvoie l'e-mail à envoyer après validation, ou `null` si rien n'est à demander.
 */
export async function requestConsents(tx: DbOrTx, lead: Lead, wanted: Partner[], actorId: string): Promise<Mail | null> {
  const client = await clientOf(tx, lead);
  if (!client) return null;
  const known = await activeConsents(tx, lead.id);
  const recent = await tx
    .select({ meta: leadEvents.meta })
    .from(leadEvents)
    .where(and(eq(leadEvents.leadId, lead.id), sql`${leadEvents.meta}->>'kind' = 'consent_requested'`, sql`${leadEvents.meta}->>'origin' is null`, gt(leadEvents.createdAt, new Date(Date.now() - DAY))));
  const asked = new Set(recent.map((r) => (r.meta as { partnerId?: string }).partnerId));
  // Structure déjà acceptée sous son ancien nom : rien à redemander pour cette demande
  const accepted = await acceptedOrganizations(tx, lead.id);
  const todo = wanted.filter((p) => acceptable(p) && !asked.has(p.id) && !known.some((c) => c.partnerId === p.id) && !accepted.has(p.organizationId ?? ''));
  if (!todo.length) return null;
  await tx.insert(leadEvents).values(todo.map((p) => ({ leadId: lead.id, type: 'note' as const, actorId, meta: { kind: 'consent_requested', partnerId: p.id, partnerName: p.name } })));
  const names = todo.map((p) => p.name).join(', ');
  const path = lead.subjectType === 'project_request' && lead.subjectId ? `/espace/projets/demandes/${lead.subjectId}` : '/espace/demandes';
  if (lead.requesterId) await notify(tx, { userId: lead.requesterId, type: 'lead.consent_requested', ...(await notifText(tx, 'accord_demande', { partenaires: names, reference: lead.reference })), link: path });
  const link = client.account ? `${env.WEB_URL}${path}` : consentLink(lead)!;
  return { to: client.email, ...(await renderMail(tx, 'consent_request', { name: client.firstName, partners: names, reference: lead.reference, link })), tag: 'consent_request', userId: client.account ? lead.requesterId : null };
}

export async function requestConsent(db: Db, leadId: string, partnerId: string, actorId: string): Promise<void> {
  const mail = await db.transaction(async (tx) => {
    const lead = await lockLead(tx, eq(leads.id, leadId));
    await assertOpen(tx, lead);
    const [p] = await tx.select().from(partners).where(and(eq(partners.id, partnerId), eq(partners.active, true)));
    if (!p) throw unavailable();
    if (!(await clientOf(tx, lead))) throw AppError.conflict('NO_CLIENT_EMAIL', 'Ce client n’a plus d’adresse e-mail : son accord ne peut pas lui être demandé.');
    const m = await requestConsents(tx, lead, [{ ...p, name: await shownName(tx, p) }], actorId);
    if (!m) throw AppError.conflict('ALREADY_REQUESTED', 'Accord déjà donné, ou déjà demandé aujourd’hui.');
    return m;
  });
  await sendMail(mail);
}

// ------------------------------------------------------------------ Espace client et lien signé

async function lockLead(tx: DbOrTx, where: ReturnType<typeof eq> | undefined): Promise<Lead> {
  const [lead] = await tx.select().from(leads).where(where).for('update');
  if (!lead) throw AppError.notFound('Demande introuvable.');
  return lead;
}

/** Accords d'une demande, tels que le client les lit. */
export async function consentsOf(db: DbOrTx, lead: Pick<Lead, 'id' | 'partnerConsentAt'>) {
  const rows = await db.select({ c: leadConsents, p: partners }).from(leadConsents).innerJoin(partners, eq(partners.id, leadConsents.partnerId)).where(eq(leadConsents.leadId, lead.id)).orderBy(desc(leadConsents.grantedAt));
  const consents = [];
  // `offer` : texte et empreinte pour accepter de nouveau un partenaire dont l'accord a été retiré
  for (const { c, p } of rows) consents.push({ partnerId: c.partnerId, partnerName: c.partnerName, grantedAt: c.grantedAt, withdrawnAt: c.withdrawnAt, offer: acceptable(p) && !rows.some((r) => r.c.partnerId === c.partnerId && !r.c.withdrawnAt) ? await consentText(db, 'partner_share', await shownName(db, p)) : null });
  const consentRequests = [];
  for (const p of await pendingRequests(db, lead.id)) consentRequests.push({ ...p, ...(await consentText(db, 'partner_share', p.partnerName)) });
  return {
    consents,
    consentRequests,
    /** Accord général d'avant le 24/12/2026 : historique, ne permet plus aucune transmission. */
    generalConsentAt: lead.partnerConsentAt,
  };
}

type Access = { where: ReturnType<typeof eq> | undefined; by: { origin: Origin; userId: string | null } };
const mine = (userId: string, leadId: string): Access => ({ where: and(eq(leads.id, leadId), eq(leads.requesterId, userId)), by: { origin: 'space', userId } });

/** Nouvel accord du client : partenaire proposé pour sa rubrique, ou demandé par l'équipe. */
async function grantLater(db: Db, access: Access, partnerId: string, seen: string): Promise<void> {
  await db.transaction(async (tx) => {
    const lead = await lockLead(tx, access.where);
    await assertOpen(tx, lead);
    const [p] = await lockPartners(tx, eq(partners.id, partnerId));
    if (!p || !acceptable(p) || !(acceptable(p, lead.rubric) || (await wasConcerned(tx, lead.id, p.id)))) throw unavailable();
    const name = await shownName(tx, p, true);
    const fresh = await grantConsents(tx, lead, { partners: [{ ...p, name, version: await keepText(tx, 'partner_share', name, seen) }] }, access.by);
    if (fresh.length && lead.assigneeId) await notify(tx, { userId: lead.assigneeId, type: 'lead.consent_given', ...(await notifText(tx, 'lead_accord_donne', { reference: lead.reference })), link: `/crm/leads/${lead.id}` });
  });
}

/** Partenaire déjà accepté une fois pour cette demande, dont l'équipe a demandé l'accord, ou professionnel sollicité sur ce projet (U4). */
async function wasConcerned(tx: DbOrTx, leadId: string, partnerId: string): Promise<boolean> {
  const [before] = await tx.select({ id: leadConsents.id }).from(leadConsents).where(and(eq(leadConsents.leadId, leadId), eq(leadConsents.partnerId, partnerId))).limit(1);
  if (before || (await pendingRequests(tx, leadId)).some((r) => r.partnerId === partnerId)) return true;
  const [asked] = await tx
    .select({ id: projectForwards.id })
    .from(projectForwards)
    .innerJoin(projectRequests, eq(projectRequests.id, projectForwards.requestId))
    .innerJoin(proProfiles, eq(proProfiles.id, projectForwards.profileId))
    .innerJoin(partners, eq(partners.organizationId, proProfiles.organizationId))
    .where(and(eq(projectRequests.leadId, leadId), eq(partners.id, partnerId), ne(projectForwards.status, 'declined')))
    .limit(1);
  return Boolean(asked);
}

async function withdrawLater(db: Db, access: Access, partnerId: string | null): Promise<void> {
  await db.transaction(async (tx) => {
    const lead = await lockLead(tx, access.where);
    // Un nom retiré vaut pour la structure, même acceptée sous un autre nom : le client ne veut plus qu'elle reçoive ses coordonnées
    const names = partnerId ? await tx.select({ id: partners.id }).from(partners).where(sql`${partners.id} = ${partnerId} or ${partners.organizationId} = (select x.organization_id from partners x where x.id = ${partnerId})`) : [];
    await withdrawConsents(tx, lead, access.by, partnerId ? names.map((p) => p.id) : undefined);
  });
}

export const grantMine = (db: Db, userId: string, leadId: string, partnerId: string, seen: string) => grantLater(db, mine(userId, leadId), partnerId, seen);
export const withdrawMine = (db: Db, userId: string, leadId: string, partnerId: string | null) => withdrawLater(db, mine(userId, leadId), partnerId);

/** Retrait pour une structure, quel que soit le nom sous lequel elle a été acceptée. */
export async function withdrawOrganization(db: Db, userId: string, leadId: string, organizationId: string): Promise<void> {
  const access = mine(userId, leadId);
  await db.transaction(async (tx) => {
    const lead = await lockLead(tx, access.where);
    const ids = await tx.select({ id: partners.id }).from(partners).where(eq(partners.organizationId, organizationId));
    await withdrawConsents(tx, lead, access.by, ids.map((p) => p.id));
  });
}

/**
 * Lien signé d'un visiteur sans compte, envoyé à l'adresse de sa demande : il prouve l'accès à cette boîte. Retirer un accord reste
 * toujours possible ; en donner un, pendant 30 jours. L'adresse est liée au lien : changée ou effacée, le lien ne vaut plus rien.
 */
const GRANT_DAYS = 30;
const sign = (payload: string) => createHmac('sha256', env.TOKEN_PEPPER).update(`consent:${payload}`).digest('base64url');
const mark = (email: string) => hashToken(`consent:${email.toLowerCase()}`).slice(0, 16);

export function consentLink(lead: Pick<Lead, 'id' | 'guestEmail'>): string | null {
  if (!lead.guestEmail) return null;
  const payload = Buffer.from(JSON.stringify({ l: lead.id, m: mark(lead.guestEmail), i: Math.floor(Date.now() / 1000) })).toString('base64url');
  // Après « # » : le jeton n'arrive ni au serveur du site, ni dans ses journaux
  return `${env.WEB_URL}/accords#${payload}.${sign(payload)}`;
}

async function openLink(db: Db, token: string): Promise<{ lead: Lead; issuedAt: number }> {
  const invalid = AppError.badRequest('LINK_INVALID', 'Ce lien n’est plus valable. Contactez l’équipe Wisal.');
  const [payload, signature] = token.split('.');
  if (!payload || !signature || !safeEqual(signature, sign(payload))) throw invalid;
  const { l, m, i } = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { l: string; m: string; i: number };
  const [lead] = await db.select().from(leads).where(eq(leads.id, l));
  if (!lead?.guestEmail || mark(lead.guestEmail) !== m) throw invalid;
  return { lead, issuedAt: i };
}
const byLink = (lead: Lead): Access => ({ where: eq(leads.id, lead.id), by: { origin: 'email_link', userId: null } });

/** Ce que montre la page du lien : la référence et les accords, aucune donnée de la demande ni de la personne. */
export async function viewLink(db: Db, token: string) {
  const { lead } = await openLink(db, token);
  return { reference: lead.reference, ...(await consentsOf(db, lead)) };
}
export async function grantByLink(db: Db, token: string, partnerId: string, seen: string) {
  const { lead, issuedAt } = await openLink(db, token);
  if (Date.now() / 1000 - issuedAt > GRANT_DAYS * 86_400) throw AppError.badRequest('LINK_EXPIRED', 'Ce lien ne permet plus que de retirer un accord. Contactez l’équipe Wisal pour en donner un nouveau.');
  await grantLater(db, byLink(lead), partnerId, seen);
}
export async function withdrawByLink(db: Db, token: string, partnerId: string | null) {
  await withdrawLater(db, byLink((await openLink(db, token)).lead), partnerId);
}
