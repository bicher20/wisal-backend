/**
 * Écritures d'un projet de cabinet utilisées par les autres modules (demandes, commandes, départ d'un membre). À part du service, qui lit
 * les demandes : `leads.service` peut l'importer sans cycle. Ordre des verrous : personne, projet, puis demande.
 */
import { and, count, eq, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.js';
import { cabinetProjectEvents, cabinetProjectItems, cabinetProjects, leads, type Lead } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { MAX_ITEMS, RUBRIC_STEP, type ItemKind, type Step } from './projets.constants.js';

export type ProjectRow = typeof cabinetProjects.$inferSelect;
export const projectNotFound = () => AppError.notFound('Projet introuvable.');

/** Projet de cette personne, verrouillé. Celui d'une autre, ou une personne sans compte : introuvable. */
export async function lockProject(tx: DbOrTx, ownerId: string | null, id: string): Promise<ProjectRow> {
  const [p] = ownerId ? await tx.select().from(cabinetProjects).where(and(eq(cabinetProjects.id, id), eq(cabinetProjects.ownerId, ownerId))).for('update') : [];
  if (!p) throw projectNotFound();
  return p;
}

/** Projet auquel un formulaire rattache ce qu'il crée : archivé, il est introuvable aussi. */
export async function lockOpenProject(tx: DbOrTx, ownerId: string | null, id: string): Promise<ProjectRow> {
  const p = await lockProject(tx, ownerId, id);
  if (p.status === 'archived') throw projectNotFound();
  return p;
}

/** Trace dans l'historique ; la date de modification du projet suit (elle dit si le projet avance). */
export async function logProject(tx: DbOrTx, projectId: string, type: string, by: { actorId: string | null; step?: Step; meta?: Record<string, string> }): Promise<void> {
  await tx.insert(cabinetProjectEvents).values({ projectId, type, step: by.step ?? null, actorId: by.actorId, meta: by.meta ?? {} });
  await tx.update(cabinetProjects).set({ updatedAt: new Date() }).where(eq(cabinetProjects.id, projectId));
}

/** Rattache une demande de la même personne (verrouillée, ou créée ici). Rend l'étape, ou `null` si elle l'était déjà. */
export async function attachLead(tx: DbOrTx, project: ProjectRow, lead: Pick<Lead, 'id' | 'rubric' | 'cabinetProjectId'>): Promise<Step | null> {
  const step = RUBRIC_STEP[lead.rubric];
  if (!step) throw AppError.badRequest('NOT_ATTACHABLE', 'Cette demande ne se rattache pas à un projet de cabinet.');
  if (lead.cabinetProjectId === project.id) return null;
  await tx.update(leads).set({ cabinetProjectId: project.id, updatedAt: sql`${leads.updatedAt}` }).where(eq(leads.id, lead.id));
  await logProject(tx, project.id, 'demande_rattachee', { actorId: project.ownerId, step, meta: { leadId: lead.id } });
  return step;
}

/** Garde un élément dans un projet verrouillé. Déjà présent : faux, sans doublon. */
export async function keepItem(tx: DbOrTx, project: ProjectRow, item: { kind: ItemKind; step: Step; refId?: string; data?: object }): Promise<boolean> {
  const mine = eq(cabinetProjectItems.projectId, project.id);
  const same = item.refId ? eq(cabinetProjectItems.refId, item.refId) : sql`${cabinetProjectItems.data} = ${JSON.stringify(item.data ?? {})}::jsonb`;
  const [there] = await tx.select({ id: cabinetProjectItems.id }).from(cabinetProjectItems).where(and(mine, eq(cabinetProjectItems.kind, item.kind), same)).limit(1);
  if (there) return false;
  const [{ n }] = (await tx.select({ n: count() }).from(cabinetProjectItems).where(mine)) as [{ n: number }];
  if (n >= MAX_ITEMS) throw AppError.conflict('PROJECT_FULL', 'Ce projet contient déjà beaucoup d’éléments : retirez-en avant d’en ajouter.');
  await tx.insert(cabinetProjectItems).values({ projectId: project.id, kind: item.kind, step: item.step, refId: item.refId ?? null, data: item.data ?? {} });
  await logProject(tx, project.id, 'element_garde', { actorId: project.ownerId, step: item.step });
  return true;
}

/** Départ d'un membre : les projets qu'il partageait avec la structure redeviennent privés, et le restent s'il revient. */
export async function dropShares(tx: DbOrTx, organizationId: string, ownerId: string): Promise<void> {
  const gone = await tx
    .update(cabinetProjects)
    .set({ sharedOrganizationId: null, updatedAt: sql`${cabinetProjects.updatedAt}` })
    .where(and(eq(cabinetProjects.ownerId, ownerId), eq(cabinetProjects.sharedOrganizationId, organizationId)))
    .returning({ id: cabinetProjects.id });
  if (gone.length) await tx.insert(cabinetProjectEvents).values(gone.map((p) => ({ projectId: p.id, type: 'partage_arrete' })));
}
