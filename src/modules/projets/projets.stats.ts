import { sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { RUBRIC_STEP, STEPS, type Step } from './projets.constants.js';

export const STALE_DAYS = 60;

const leadStep = sql`(case l.rubric::text ${sql.join(Object.entries(RUBRIC_STEP).map(([rubric, step]) => sql`when ${rubric} then ${step}`), sql` `)} end)`;
/**
 * Débuts d'étape : demande rattachée, élément gardé, ou étape marquée en cours, bloquée ou réglée. Une démarche antérieure au projet compte à la création du
 * projet. La marque est datée par son évènement ; posée à la création, par celle-ci (`updated_at` change aussi pour une note). Une cession de cabinet ne commence pas la recherche d'un local, comme dans l'état affiché.
 */
const starts = sql`(
  select l.cabinet_project_id as project_id, ${leadStep} as step, greatest(l.created_at, p.created_at) as at from leads l join cabinet_projects p on p.id = l.cabinet_project_id where l.type <> 'cession_cabinet' and not l.is_example
  union all select project_id, step, created_at from cabinet_project_items
  union all select m.project_id, m.step, coalesce((select min(e.created_at) from cabinet_project_events e where e.project_id = m.project_id and e.step = m.step and e.type in ('etape_en_cours', 'etape_bloquee', 'etape_reglee')), p.created_at) from cabinet_project_steps m join cabinet_projects p on p.id = m.project_id where m.mark in ('in_progress', 'blocked', 'done'))`;

/**
 * Projets de cabinet pour l'écran Statistiques ; définitions exactes dans docs/rubriques/projet-cabinet.md.
 * `crees`, `parType`, `etapesCommencees` : sur la période. `abandon` : à ce jour, quelle que soit la période.
 */
export async function projectStats(db: Db, from: Date, to: Date) {
  const created = await db.execute<{ kind: string; n: number }>(sql`select kind, count(*)::int as n from cabinet_projects where created_at >= ${from} and created_at < ${to} group by kind order by kind`);
  const started = await db.execute<{ step: Step; n: number }>(sql`select step, count(*)::int as n from (select project_id, step, min(at) as at from ${starts} s group by project_id, step) d where at >= ${from} and at < ${to} group by step`);
  const stale = sql`(select p.id from cabinet_projects p where p.status = 'active' and greatest(p.updated_at, (select max(l.updated_at) from leads l where l.cabinet_project_id = p.id)) < now() - make_interval(days => ${STALE_DAYS}::int))`;
  const open = await db.execute<{ step: Step; n: number }>(sql`select s.step, count(distinct s.project_id)::int as n from ${starts} s where s.project_id in ${stale} and not exists (select 1 from cabinet_project_steps m where m.project_id = s.project_id and m.step = s.step and m.mark in ('done', 'skipped')) group by s.step`);
  const [still] = (await db.execute<{ n: number }>(sql`select count(*)::int as n from ${stale} x`)).rows;
  const perStep = (rows: { step: Step; n: number }[]) => STEPS.map((etape) => ({ etape, nombre: rows.find((r) => r.step === etape)?.n ?? 0 }));
  return {
    crees: created.rows.reduce((n, r) => n + r.n, 0),
    parType: created.rows.map((r) => ({ type: r.kind, nombre: r.n })),
    etapesCommencees: perStep(started.rows),
    abandon: { jours: STALE_DAYS, projets: still!.n, etapes: perStep(open.rows) },
  };
}
