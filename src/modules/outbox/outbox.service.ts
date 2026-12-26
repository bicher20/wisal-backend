/**
 * Échecs définitifs de l'outbox des droits : signalés à l'équipe, rejouables et acquittables (scripts/outbox.ts).
 * Un échec non acquitté est visible dans `/health/ready` (`checks.outbox_echecs`), sans changer sa réponse HTTP.
 */
import { and, asc, count, eq, inArray, isNull, lt, or } from 'drizzle-orm';
import { env } from '../../config/env.js';
import type { Db, DbOrTx } from '../../db/client.js';
import { outbox } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { logger } from '../../shared/utils/logger.js';
import { audit } from '../audit/audit.service.js';
import { lireFga, normalizeTuples } from '../authz/fga.js';
import { renderMail } from '../emails/emails.templates.js';
import { teamText } from '../notifications/notifications.service.js';
import { notifyTeam } from '../team-notifications/team-notifications.service.js';
import { tuplesDepasses, tuplesPayload } from './outbox.processor.js';

const RAPPEL_MS = 24 * 3600_000;
const aTraiter = and(eq(outbox.status, 'failed'), isNull(outbox.acknowledgedAt));

/** Un retrait non appliqué laisse peut-être un accès ouvert : critique. */
export const gravite = (payload: unknown): 'critique' | 'haute' => {
  const p = tuplesPayload.safeParse(payload);
  return p.success && p.data.deletes.length === 0 ? 'haute' : 'critique';
};

export async function compterEchecs(db: DbOrTx): Promise<number> {
  const [row] = await db.select({ n: count() }).from(outbox).where(aTraiter);
  return row?.n ?? 0;
}

export async function listerEchecs(db: DbOrTx) {
  const rows = await db.select().from(outbox).where(aTraiter).orderBy(asc(outbox.id));
  return rows.map((r) => ({ ...r, gravite: gravite(r.payload) }));
}

/**
 * Prévient l'équipe des échecs jamais signalés, puis une fois par jour tant qu'ils ne sont pas acquittés : un seul message
 * pour tous. Ni droit, ni personne, ni erreur technique dans le message. Retourne le nombre d'échecs signalés.
 */
export async function signalerEchecs(db: Db, now = new Date()): Promise<number> {
  const rows = await db
    .update(outbox)
    .set({ alertedAt: now })
    .where(and(aTraiter, or(isNull(outbox.alertedAt), lt(outbox.alertedAt, new Date(now.getTime() - RAPPEL_MS)))))
    .returning({ id: outbox.id, payload: outbox.payload });
  if (!rows.length) return 0;
  const ids = rows.map((r) => r.id).sort((a, b) => a - b);
  const critiques = rows.filter((r) => gravite(r.payload) === 'critique').length;
  const vars = { total: rows.length, critiques, numeros: `${ids.slice(0, 20).join(', ')}${ids.length > 20 ? '…' : ''}` };
  try {
    await notifyTeam(db, 'system_alert', {
      ...(await teamText(db, 'equipe.droits_echec', vars)),
      link: '/notifications',
      payload: { outboxIds: ids.slice(0, 200), critiques },
      email: { ...(await renderMail(db, 'system_alert', { ...vars, critiques: critiques || '', link: `${env.ADMIN_URL}/notifications` })), tag: 'system_alert' },
    });
  } catch (err) {
    await db.update(outbox).set({ alertedAt: null }).where(inArray(outbox.id, ids));
    throw err;
  }
  logger.error({ outboxIds: ids, critiques }, 'Droits non appliqués : équipe prévenue');
  return rows.length;
}

async function echecOu404(tx: DbOrTx, id: number) {
  const [row] = await tx.select().from(outbox).where(eq(outbox.id, id)).for('update');
  if (!row) throw AppError.notFound('Message introuvable.');
  if (row.status !== 'failed') throw AppError.conflict('NOT_FAILED', 'Ce message n’est pas en échec définitif.');
  return row;
}

/**
 * Remet un échec en attente. Sans danger : les droits changés depuis par un message plus récent sont ignorés
 * (outbox.processor.ts) et l'écriture dans OpenFGA est idempotente.
 */
export async function rejouer(db: Db, id: number, actorId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const m = await echecOu404(tx, id);
    const now = new Date();
    await tx.update(outbox).set({ status: 'pending', attempts: 0, outages: 0, availableAt: now, requeuedAt: now, processedAt: null, alertedAt: null, acknowledgedAt: null, acknowledgedById: null }).where(eq(outbox.id, id));
    await audit(tx, { actorId, action: 'outbox.replayed', targetType: 'outbox', targetId: String(id), meta: { topic: m.topic, attempts: m.attempts } });
  });
}

/**
 * Classe un échec sans le rejouer. Refusé tant qu'OpenFGA contient un droit que ce message devait retirer, sauf si un
 * message plus récent s'en occupe : un accès retiré à l'écran ne peut pas rester ouvert avec un signal éteint.
 */
export async function acquitter(db: Db, id: number, input: { actorId: string; motif: string }): Promise<void> {
  await db.transaction(async (tx) => {
    const m = await echecOu404(tx, id);
    const p = tuplesPayload.safeParse(m.payload);
    if (p.success) {
      // Retiré et redonné dans le même message : c'est un octroi (même règle que le worker)
      const { deletes } = normalizeTuples(p.data.writes, p.data.deletes);
      const depasses = await tuplesDepasses(tx, id, deletes);
      for (const t of deletes.filter((d) => !depasses(d))) {
        // OpenFGA injoignable : l'erreur remonte, rien n'est acquitté
        if (((await lireFga((c, options) => c.read(t, options))).tuples ?? []).length) throw AppError.conflict('ACCESS_STILL_OPEN', 'Le droit à retirer est toujours actif dans OpenFGA : rejouez ce message au lieu de l’acquitter.');
      }
    }
    await tx.update(outbox).set({ acknowledgedAt: new Date(), acknowledgedById: input.actorId }).where(eq(outbox.id, id));
    await audit(tx, { actorId: input.actorId, action: 'outbox.acknowledged', targetType: 'outbox', targetId: String(id), meta: { topic: m.topic, motif: input.motif, error: m.lastError } });
  });
}
