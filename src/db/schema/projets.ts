/**
 * Projet de cabinet (27/12/2026) : le dossier qui relie les démarches d'un praticien (local, financement, aménagement, travaux,
 * équipement, équipe). Il ne garde que des LIENS vers ce qui existe déjà (demandes, annonces, produits, commandes) : aucune copie,
 * donc aucune donnée qui survivrait à un retrait d'accord ou à une suppression. À ne pas confondre avec `project_requests`
 * (une demande d'aménagement ou de travaux), qui se rattache à un projet comme toute autre demande, par `leads.cabinet_project_id`.
 */
import { sql } from 'drizzle-orm';
import { bigint, check, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { organizations, users } from '../schema.js';

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

export const cabinetProjects = pgTable(
  'cabinet_projects',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Structure avec laquelle le propriétaire partage le projet, en lecture. Vide : privé (défaut). */
    sharedOrganizationId: uuid('shared_organization_id').references(() => organizations.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    kind: text('kind').notNull(),
    status: text('status').notNull().default('active'),
    city: text('city'),
    chairs: integer('chairs'),
    surfaceM2: integer('surface_m2'),
    budgetMad: bigint('budget_mad', { mode: 'number' }),
    /** Ouverture souhaitée (jour, sans heure). */
    openingDate: date('opening_date'),
    /** Visites du propriétaire : la dernière, et celle d'avant (« Depuis votre dernière visite »). Écrites par `POST /:id/visits` seulement. */
    lastVisitAt: timestamp('last_visit_at', { withTimezone: true }),
    previousVisitAt: timestamp('previous_visit_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('cabinet_projects_owner_idx').on(t.ownerId, t.status),
    index('cabinet_projects_shared_idx').on(t.sharedOrganizationId).where(sql`${t.sharedOrganizationId} is not null`),
    check('cabinet_projects_kind_ck', sql`${t.kind} in ('creation', 'takeover', 'extension', 'equipment')`),
    check('cabinet_projects_status_ck', sql`${t.status} in ('active', 'paused', 'completed', 'archived')`),
  ],
);

/** Ce que le praticien dit lui-même d'une étape. Sans ligne, l'état se déduit des démarches réelles. */
export const cabinetProjectSteps = pgTable(
  'cabinet_project_steps',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => cabinetProjects.id, { onDelete: 'cascade' }),
    step: text('step').notNull(),
    /** in_progress : en cours ; blocked : bloqué ; done : réglé ; skipped : pas concerné ; vide : seulement une date, une note ou un montant. */
    mark: text('mark'),
    /** Quand la personne l'a dit : une réponse reçue après passe devant. */
    markedAt: timestamp('marked_at', { withTimezone: true }),
    blockMotive: text('block_motive'),
    blockReason: text('block_reason'),
    plannedMad: bigint('planned_mad', { mode: 'number' }),
    dueDate: date('due_date'),
    note: text('note'),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.step] }),
    check('cabinet_project_steps_step_ck', sql`${t.step} in ('preparation', 'local', 'finance', 'design', 'formalities', 'build', 'equip', 'team', 'opening')`),
    check('cabinet_project_steps_mark_ck', sql`${t.mark} is null or ${t.mark} in ('in_progress', 'blocked', 'done', 'skipped')`),
  ],
);

/** Éléments gardés dans le projet, hors demandes : annonce, produit, professionnel, commande, simulation. */
export const cabinetProjectItems = pgTable(
  'cabinet_project_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => cabinetProjects.id, { onDelete: 'cascade' }),
    step: text('step').notNull(),
    kind: text('kind').notNull(),
    refId: uuid('ref_id'),
    /** Simulation seulement : montant, durée, type (validés par l'API). */
    data: jsonb('data').notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('cabinet_project_items_ref_uq').on(t.projectId, t.kind, t.refId).where(sql`${t.refId} is not null`),
    index('cabinet_project_items_project_idx').on(t.projectId, t.createdAt),
    check('cabinet_project_items_kind_ck', sql`${t.kind} in ('listing', 'product', 'professional', 'order', 'job_offer', 'simulation')`),
    check('cabinet_project_items_ref_ck', sql`(${t.kind} = 'simulation') = (${t.refId} is null)`),
  ],
);

/** Historique du projet lui-même ; celui des demandes reste dans leurs propres tables. */
export const cabinetProjectEvents = pgTable(
  'cabinet_project_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => cabinetProjects.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    step: text('step'),
    actorId: uuid('actor_id'),
    meta: jsonb('meta').notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index('cabinet_project_events_project_idx').on(t.projectId, t.createdAt)],
);
