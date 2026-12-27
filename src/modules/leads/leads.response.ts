/**
 * Délai de première réponse d'un lead (décision du 22/12/2026) : mesure de la promesse « Réponse sous 2 h ouvrées ».
 *
 * - **Réponse** = premier événement `call`, `email` ou `whatsapp` du lead enregistré par un membre de l'équipe
 *   (`actor_id` renseigné, saisi depuis le CRM). Ne comptent pas : la note interne (`note`), la transmission à un
 *   partenaire (`transferred_to_partner`, ce n'est pas une réponse au demandeur), le changement d'étape (même vers une
 *   étape « contact » : déclaration sans trace d'échange), l'attribution, l'escalade, la facturation, la relance auto.
 *   Différent de `leads.first_contact_at` (chrono SLA) qui s'arrête aussi sur une transmission ou une étape « contact ».
 * - **Délai** = minutes ouvrées entre la création du lead et cette réponse, selon le réglage `leads.responseHours`
 *   (par défaut lundi-vendredi 9 h-18 h, Africa/Casablanca, jours fériés exclus). Calculé en SQL à la lecture : rien
 *   n'est stocké, un changement d'horaires recalcule tout, et la liste du CRM peut trier sur ce délai.
 */
import { and, inArray, isNotNull, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.js';
import { leadEvents } from '../../db/schema.js';
import type { SettingValue } from '../settings/settings.service.js';

/** Types d'événement qui valent « réponse » au demandeur. */
export const RESPONSE_EVENT_TYPES = ['call', 'email', 'whatsapp'] as const;

/** En dessous de ce nombre de leads, médiane, 90e centile et part sous l'objectif ne sont pas calculés. */
export const RESPONSE_MIN_SAMPLE = 10;

export type ResponseHours = SettingValue<'leads.responseHours'>;

/** Sous-requête : première réponse de chaque lead (`lead_id`, `first_response_at`), à joindre à gauche sur `leads`. */
export function firstResponses(db: DbOrTx) {
  return db
    .select({ leadId: leadEvents.leadId, at: sql<Date | string>`min(${leadEvents.createdAt})`.as('first_response_at') })
    .from(leadEvents)
    .where(and(inArray(leadEvents.type, [...RESPONSE_EVENT_TYPES]), isNotNull(leadEvents.actorId)))
    .groupBy(leadEvents.leadId)
    .as('lead_first_response');
}

/**
 * Minutes ouvrées entre `from` et `to` (horodatages avec fuseau), entières ; NULL si `to` est NULL.
 * Une ligne par jour local entre les deux dates : intersection de [from, to] avec la plage ouverte de ce jour, calculée au
 * fuseau du réglage (changements d'heure compris), jours fériés exclus.
 */
export function businessMinutesSql(from: SQLWrapper, to: SQLWrapper, h: ResponseHours): SQL<number | null> {
  const ranges = Object.entries(h.days).filter((e): e is [string, [number, number]] => Array.isArray(e[1]) && e[1][1] > e[1][0]);
  if (ranges.length === 0) return sql<number | null>`(case when ${to} is null then null else 0 end)`;
  const tz = h.timeZone;
  const values = sql.join(
    ranges.map(([d, [s, e]]) => sql`(${Number(d)}::int, ${s}::float8, ${e}::float8)`),
    sql`, `,
  );
  const holidays = `{${h.holidays.join(',')}}`;
  const open = sql`((wbh_d.day + make_interval(secs => wbh_h.s * 3600)) at time zone ${tz}::text)`;
  const close = sql`((wbh_d.day + make_interval(secs => wbh_h.e * 3600)) at time zone ${tz}::text)`;
  return sql<number | null>`(case when ${to} is null then null else (
    select round(coalesce(sum(greatest(0, extract(epoch from (least(${to}, ${close}) - greatest(${from}, ${open}))) / 60)), 0))::int
    from generate_series((${from} at time zone ${tz}::text)::date::timestamp, (${to} at time zone ${tz}::text)::date::timestamp, interval '1 day') as wbh_d(day)
    join (values ${values}) as wbh_h(dow, s, e) on wbh_h.dow = extract(isodow from wbh_d.day)::int
    where not (wbh_d.day::date = any(${holidays}::date[]))
  ) end)`.mapWith(Number);
}

/** Valeur lue d'une sous-requête (chaîne ou date selon le pilote) → Date. */
export const toDate = (v: Date | string | null | undefined): Date | null => (v == null ? null : v instanceof Date ? v : new Date(v));

/** Centile à interpolation linéaire (comme `percentile_cont`) d'une liste triée, arrondi à la minute. */
export function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return Math.round(sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (idx - lo));
}

/** Une ligne par lead de la période. `minutes` : délai de réponse ; `elapsed` : temps ouvré écoulé d'un lead ouvert sans réponse. */
export type ResponseRow = { minutes: number | null; elapsed: number | null };

/**
 * Indicateurs d'un groupe de leads.
 * - `responded` : leads avec une réponse ; médiane et 90e centile portent sur eux seuls.
 * - `missed` : leads ouverts sans réponse dont l'objectif est déjà dépassé (comptés comme hors délai).
 * - `pending` : leads ouverts sans réponse encore dans l'objectif (ni dans le délai, ni hors délai).
 * - `closedWithoutResponse` : leads clos sans réponse enregistrée (doublon, spam…), exclus de la part sous l'objectif.
 * - `withinTargetRate` : % de `withinTarget` (réponse en `targetMinutes` ouvrées au plus) sur `responded + missed`.
 * Sous `RESPONSE_MIN_SAMPLE` leads dans la base concernée, la valeur est `null` (`sufficient` à faux).
 */
export function summarizeResponses(rows: ResponseRow[], targetMinutes: number) {
  const delays = rows.flatMap((r) => (r.minutes == null ? [] : [r.minutes])).sort((a, b) => a - b);
  const unanswered = rows.filter((r) => r.minutes == null);
  const missed = unanswered.filter((r) => r.elapsed != null && r.elapsed > targetMinutes).length;
  const pending = unanswered.filter((r) => r.elapsed != null && r.elapsed <= targetMinutes).length;
  const withinTarget = delays.filter((m) => m <= targetMinutes).length;
  const rateBase = delays.length + missed;
  const enoughDelays = delays.length >= RESPONSE_MIN_SAMPLE;
  const enoughRate = rateBase >= RESPONSE_MIN_SAMPLE;
  return {
    leads: rows.length,
    responded: delays.length,
    pending,
    missed,
    closedWithoutResponse: unanswered.length - missed - pending,
    withinTarget,
    rateBase,
    sufficient: enoughDelays && enoughRate,
    medianMinutes: enoughDelays ? percentile(delays, 0.5) : null,
    p90Minutes: enoughDelays ? percentile(delays, 0.9) : null,
    withinTargetRate: enoughRate ? Math.round((withinTarget / rateBase) * 100) : null,
  };
}

const rate = (n: number, base: number) => (base >= RESPONSE_MIN_SAMPLE ? Math.round((n / base) * 100) : null);

/**
 * Qui répond, sur la période (exemples exclus, taux nul sous `RESPONSE_MIN_SAMPLE`) :
 * - professionnels (aménagement, travaux) : demandes transmises dans la période, lues, puis suivies d'un devis ou d'un refus ;
 * - partenaires : demandes dont l'équipe a enregistré la première transmission dans la période, puis passées à « Devis / offre » ou « Gagné ».
 *   Le partenaire ne répond pas dans Wisal : c'est la réponse que l'équipe a constatée, jamais plus.
 */
export async function partnerResponses(db: DbOrTx, from: Date, to: Date) {
  const pros = await db.execute<{ sent: number; viewed: number; responded: number; median: number | null }>(sql`
    select count(*)::int as sent, count(*) filter (where f.viewed_at is not null or f.responded_at is not null)::int as viewed, count(f.responded_at)::int as responded,
      round((percentile_cont(0.5) within group (order by extract(epoch from (f.responded_at - f.created_at)) / 3600))::numeric)::int as median
    from project_forwards f join project_requests p on p.id = f.request_id join leads l on l.id = p.lead_id
    where not l.is_example and f.created_at between ${from} and ${to}`);
  const others = await db.execute<{ sent: number; responded: number }>(sql`
    with t as (
      select e.lead_id, min(e.created_at) as at from lead_events e join leads l on l.id = e.lead_id
      where e.type = 'transferred_to_partner' and coalesce(e.meta->>'kind', '') <> 'project_forwarded' and not l.is_example group by e.lead_id
    )
    select count(*)::int as sent, count(*) filter (where exists (
      select 1 from lead_events r where r.lead_id = t.lead_id and r.type = 'stage_changed' and r.meta->>'stage' in ('offer', 'won') and r.created_at >= t.at
    ))::int as responded from t where t.at between ${from} and ${to}`);
  const p = pros.rows[0]!;
  const o = others.rows[0]!;
  return {
    minSample: RESPONSE_MIN_SAMPLE,
    professionals: { sent: p.sent, viewed: p.viewed, responded: p.responded, rate: rate(p.responded, p.sent), medianHours: p.responded >= RESPONSE_MIN_SAMPLE ? p.median : null },
    partners: { sent: o.sent, responded: o.responded, rate: rate(o.responded, o.sent) },
  };
}
