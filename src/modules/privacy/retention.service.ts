import { and, eq, gt, inArray, sql, type SQL } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import { accessRequests, auditLogs, conversations, documents, labOrders, leads } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { logger } from '../../shared/utils/logger.js';
import { audit } from '../audit/audit.service.js';
import { enqueueTuples, orgRef, PLATFORM, userRef } from '../authz/authz.service.js';
import { releaseDocumentFiles, supprimerDocuments } from '../documents/documents.service.js';
import { getSetting, type SettingValue } from '../settings/settings.service.js';
import { roomRef } from '../transfer/transfer.access.js';

/**
 * Conservation limitée (loi 09-08) : dossiers clos effacés 36 mois après le dernier échange. DÉSACTIVÉE par défaut (réglage
 * `privacy.retention`) : elle ne s'active qu'avec la référence d'un avis juridique et un essai à blanc récent. [juriste] point de départ
 * exact, durée des bons de laboratoire, preuve d'accord effacée avec la demande.
 *
 * Dernier échange : calculé d'après les faits (messages, étapes, devis, pièces), jamais d'après `updated_at`, qu'un travail technique change.
 * Jamais effacés ici : dossier ouvert, commande, paiement ou facture, référence exclue (litige), journal d'audit.
 */
export const FAMILIES = ['demandes', 'conversations', 'bons', 'cessions'] as const;
type Family = (typeof FAMILIES)[number];
type Config = SettingValue<'privacy.retention'>;
const LOT = 200;
const DRY_RUN = 'privacy.retention_dry_run';
const DRY_RUN_DAYS = 7;

const cutoffOf = (months: number, now: Date) => {
  const d = new Date(now);
  d.setMonth(d.getMonth() - months);
  return d;
};
const list = (values: string[]) => sql.join(values.map((v) => sql`${v}`), sql`, `);
/** Aucune des références ou identifiants exclus. */
const notExcluded = (excluded: string[], ...columns: SQL[]) => (excluded.length ? sql.join(columns.map((c) => sql`and coalesce(${c}, '') not in (${list(excluded)})`), sql` `) : sql``);

/** Dossiers à effacer : `id`, `ref` (référence affichable, sans nom) et `last` (dernier échange). Même requête pour l'essai et la purge. */
function due(family: Family, excluded: string[], before: Date): SQL {
  const limit = before.toISOString();
  const from: Record<Family, SQL> = {
    demandes: sql`
      select l.id, l.reference as ref, greatest(l.created_at, l.closed_at, l.first_contact_at,
        (select max(e.created_at) from lead_events e where e.lead_id = l.id),
        (select max(greatest(c.granted_at, c.withdrawn_at)) from lead_consents c where c.lead_id = l.id),
        (select max(greatest(v.created_at, v.last_message_at)) from conversations v where v.lead_id = l.id),
        (select max(m.created_at) from messages m join conversations v on v.id = m.conversation_id where v.lead_id = l.id),
        (select max(greatest(a.created_at, a.prequalified_at, a.decided_at, a.revoked_at)) from access_requests a where a.lead_id = l.id),
        (select max(greatest(p.created_at, p.completed_at)) from project_requests p where p.lead_id = l.id),
        (select max(e.created_at) from project_events e join project_requests p on p.id = e.request_id where p.lead_id = l.id),
        (select max(greatest(f.created_at, f.viewed_at, f.responded_at, q.created_at)) from project_forwards f join project_requests p on p.id = f.request_id left join project_quotes q on q.forward_id = f.id where p.lead_id = l.id),
        (select max(d.created_at) from documents d where ${docsOf('demandes', sql`(l.id)`)})) as last
      from leads l
      where l.closed_at < ${limit}::timestamptz and l.recontact_at is null and l.invoiced_at is null
        and l.subject_type is distinct from 'supply_order'
        and not exists (select 1 from payments y where y.payable_id in (l.id::text, l.subject_id))
        and not exists (select 1 from academy_registrations r where r.lead_id = l.id and (r.paid_online or exists (select 1 from payments y where y.payable_id = r.id::text)))
        and not exists (select 1 from conversations v where v.lead_id = l.id and v.status <> 'closed')
        and not exists (select 1 from project_requests p where p.lead_id = l.id and p.status not in ('completed', 'cancelled'))
        and not exists (select 1 from access_requests a join listings x on x.id = a.listing_id where a.lead_id = l.id and (x.status <> 'archived' or x.held_at is not null))
        ${notExcluded(excluded, sql`l.reference`, sql`l.id::text`)}`,
    conversations: sql`
      select v.id, v.id::text as ref, greatest(v.created_at, v.last_message_at, (select max(m.created_at) from messages m where m.conversation_id = v.id)) as last
      from conversations v where v.lead_id is null and v.status = 'closed' ${notExcluded(excluded, sql`v.id::text`)}`,
    bons: sql`
      select b.id, b.reference as ref, greatest(b.created_at,
        (select max(e.created_at) from lab_order_events e where e.order_id = b.id),
        (select max(m.created_at) from lab_order_messages m where m.order_id = b.id),
        (select max(d.created_at) from documents d where ${docsOf('bons', sql`(b.id)`)})) as last
      from lab_orders b where b.status in ('delivered', 'cancelled')
        and not exists (select 1 from payments y where y.payable_id = b.id::text) ${notExcluded(excluded, sql`b.reference`, sql`b.id::text`)}`,
    // L'annonce reste : partent les demandes d'accès et les pièces du dossier
    cessions: sql`
      select x.id, x.id::text as ref, greatest(x.created_at, x.published_at,
        (select max(g.created_at) from audit_logs g where g.target_type = 'listing' and g.target_id = x.id::text),
        (select max(greatest(a.created_at, a.prequalified_at, a.decided_at, a.revoked_at)) from access_requests a where a.listing_id = x.id),
        (select max(d.created_at) from documents d where ${docsOf('cessions', sql`(x.id)`)})) as last
      from listings x
      where x.rubric = 'transfer' and x.status = 'archived' and x.held_at is null
        and (exists (select 1 from access_requests a where a.listing_id = x.id) or exists (select 1 from documents d where ${docsOf('cessions', sql`(x.id)`)}))
        and not exists (select 1 from content_trash t where t.target_type = 'listing' and t.target_id = x.id)
        and not exists (select 1 from access_requests a join leads l on l.id = a.lead_id where a.listing_id = x.id and (l.closed_at is null or l.invoiced_at is not null ${excluded.length ? sql`or l.reference in (${list(excluded)})` : sql``}))
        ${notExcluded(excluded, sql`x.id::text`, sql`x.slug`)}`,
  };
  return sql`select * from (${from[family]}) s where s.last < ${limit}::timestamptz`;
}

/** Pièces (alias `d`) des dossiers `ids`, une liste SQL entre parenthèses. */
function docsOf(family: Family, ids: SQL): SQL {
  if (family === 'conversations') return sql`false`;
  if (family === 'bons') return sql`(d.context_type = 'lab_order' and d.context_id in ${ids})`;
  if (family === 'cessions') return sql`(d.context_type = 'data_room' and d.context_id in ${ids})`;
  return sql`((d.context_type = 'lead' and d.context_id in ${ids})
    or (d.context_type = 'project_request' and d.context_id in (select p.id from project_requests p where p.lead_id in ${ids}))
    or (d.context_type = 'project_quote' and d.context_id in (select f.id from project_forwards f join project_requests p on p.id = f.request_id where p.lead_id in ${ids})))`;
}

export type DryRun = { before: string; months: number; families: Record<Family, { count: number; oldest: string | null; bytes: number; references: string[] }> };

/** Essai à blanc : ce que la purge effacerait maintenant. N'écrit rien, sauf une ligne au journal avec les totaux. */
export async function dryRunRetention(db: Db, actorId: string, ip?: string, now = new Date()): Promise<DryRun> {
  const config = await getSetting(db, 'privacy.retention');
  const before = cutoffOf(config.months, now);
  const families = {} as DryRun['families'];
  for (const f of FAMILIES) {
    const selection = due(f, config.excludedReferences, before);
    const { rows } = await db.execute<{ n: number; oldest: string | null; bytes: string }>(sql`with s as (${selection}) select count(*)::int as n, min(s.last) as oldest, (select coalesce(sum(coalesce(d.stored_bytes, d.size_bytes)), 0) from documents d where ${docsOf(f, sql`(select id from s)`)})::text as bytes from s`);
    const refs = await db.execute<{ ref: string }>(sql`${selection} order by s.last limit 20`);
    const r = rows[0]!;
    families[f] = { count: r.n, oldest: r.oldest ? new Date(r.oldest).toISOString() : null, bytes: Number(r.bytes), references: refs.rows.map((x) => x.ref) };
  }
  await audit(db, { actorId, action: DRY_RUN, targetType: 'setting', targetId: 'privacy.retention', ip, meta: { months: config.months, excluded: config.excludedReferences, totals: Object.fromEntries(FAMILIES.map((f) => [f, families[f].count])) } });
  return { before: before.toISOString(), months: config.months, families };
}

/** Activation : seulement après un essai à blanc de moins de 7 jours, pour la même durée et sans exclusion retirée depuis. */
export async function assertRetentionReady(db: Db, config: Config, now = new Date()): Promise<void> {
  if (!config.enabled) return;
  const runs = await db.select({ meta: auditLogs.meta }).from(auditLogs).where(and(eq(auditLogs.action, DRY_RUN), gt(auditLogs.createdAt, new Date(now.getTime() - DRY_RUN_DAYS * 86_400_000))));
  const same = runs.some(({ meta }) => {
    const m = meta as { months: number; excluded: string[] };
    return m.months === config.months && m.excluded.every((r) => config.excludedReferences.includes(r));
  });
  if (!same) throw AppError.conflict('RETENTION_DRY_RUN_REQUIRED', 'Lancez d’abord un essai à blanc avec cette durée et ces exclusions (moins de 7 jours), puis activez la purge.');
}

/** Un lot : dossiers verrouillés, puis relus avant l'effacement (un message arrivé entre-temps les garde). */
async function purgeBatch(tx: DbOrTx, family: Family, config: Config, before: Date): Promise<{ done: number; keys: string[] }> {
  const selection = due(family, config.excludedReferences, before);
  const ids = (await tx.execute<{ id: string }>(sql`${selection} order by s.last limit ${LOT}`)).rows.map((r) => r.id);
  if (!ids.length) return { done: 0, keys: [] };
  if (family === 'demandes') {
    await tx.select({ id: leads.id }).from(leads).where(inArray(leads.id, ids)).orderBy(leads.id).for('update');
    await tx.select({ id: conversations.id }).from(conversations).where(inArray(conversations.leadId, ids)).orderBy(conversations.id).for('update');
    await tx.execute(sql`select 1 from project_requests where lead_id in (${list(ids)}) order by id for update`);
  } else if (family === 'conversations') await tx.select({ id: conversations.id }).from(conversations).where(inArray(conversations.id, ids)).orderBy(conversations.id).for('update');
  else if (family === 'bons') await tx.select({ id: labOrders.id }).from(labOrders).where(inArray(labOrders.id, ids)).orderBy(labOrders.id).for('update');
  else await tx.execute(sql`select 1 from listings where id in (${list(ids)}) order by id for update`);
  const kept = (await tx.execute<{ id: string; ref: string }>(sql`${selection} and s.id in (${list(ids)})`)).rows;
  if (!kept.length) return { done: 0, keys: [] };
  const mine = kept.map((r) => r.id);
  const where = sql`${documents.id} in (select d.id from documents d where ${docsOf(family, sql`(${list(mine)})`)})`;
  const docs = await supprimerDocuments(tx, where, null);

  const gone: { user: string; relation: string; object: string }[] = [];
  if (family === 'demandes' || family === 'cessions') {
    // Lien sans cascade : la demande d'accès part avant la demande
    const access = await tx.delete(accessRequests).where(inArray(family === 'demandes' ? accessRequests.leadId : accessRequests.listingId, mine)).returning();
    gone.push(...access.map((a) => ({ user: userRef(a.buyerId), relation: 'viewer', object: roomRef(a.listingId) })));
  }
  if (family === 'demandes') {
    await tx.delete(conversations).where(inArray(conversations.leadId, mine));
    for (const l of await tx.delete(leads).where(inArray(leads.id, mine)).returning()) {
      const object = `lead:${l.id}`;
      gone.push({ user: PLATFORM, relation: 'platform', object }, ...(l.requesterId ? [{ user: userRef(l.requesterId), relation: 'requester', object }] : []), ...(l.assigneeId ? [{ user: userRef(l.assigneeId), relation: 'assignee', object }] : []));
    }
  } else if (family === 'conversations') await tx.delete(conversations).where(inArray(conversations.id, mine));
  else if (family === 'bons')
    for (const b of await tx.delete(labOrders).where(inArray(labOrders.id, mine)).returning()) {
      const object = `lab_order:${b.id}`;
      gone.push({ user: PLATFORM, relation: 'platform', object }, { user: orgRef(b.labOrganizationId), relation: 'lab', object }, { user: userRef(b.dentistId), relation: 'dentist', object });
    }
  // OpenFGA refuse plus de 100 droits par écriture
  for (let i = 0; i < gone.length; i += 100) await enqueueTuples(tx, { deletes: gone.slice(i, i + 100) });
  await audit(tx, { action: 'privacy.retention_purged', targetType: 'setting', targetId: 'privacy.retention', meta: { family, before: before.toISOString(), approvalRef: config.approvalRef, references: kept.map((r) => r.ref), documents: docs.length } });
  return { done: mine.length, keys: docs.map((d) => d.storageKey) };
}

/** Passage de la nuit. Sans effet tant que le réglage n'est pas activé. Le premier lot en échec arrête tout : à examiner avant de continuer. */
export async function purgeRetention(db: Db, now = new Date()): Promise<Record<Family, number> | null> {
  const config = await getSetting(db, 'privacy.retention');
  if (!config.enabled) return null;
  const before = cutoffOf(config.months, now);
  const out = { demandes: 0, conversations: 0, bons: 0, cessions: 0 };
  try {
    for (const f of FAMILIES)
      for (;;) {
        const { done, keys } = await db.transaction((tx) => purgeBatch(tx, f, config, before));
        // Un fichier non effacé est repris par le ménage du stockage : plus aucune ligne ne le cite
        await releaseDocumentFiles(db, keys);
        out[f] += done;
        if (!done) break;
      }
  } catch (err) {
    logger.error({ err, out }, 'Conservation limitée : purge arrêtée au premier échec');
  }
  if (Object.values(out).some(Boolean)) logger.info(out, 'Conservation limitée : dossiers effacés');
  return out;
}
