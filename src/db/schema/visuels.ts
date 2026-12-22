import { doublePrecision, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users } from '../schema.js';

// ---------------------------------------------------------------- Studio visuel (lot L-MEDIA, 22/12/2026)
// Génération d'images par un fournisseur interchangeable (factice, stable-diffusion.cpp, OpenAI), puis validation humaine.
// Les variantes restent privées (préfixe visuels/brouillons/) jusqu'à la validation, qui crée un media_asset (origine « ia »).

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

export const visuelStatut = pgEnum('visuel_statut', ['en_attente', 'en_cours', 'proposee', 'validee', 'rejetee', 'echec']);

/** Une demande de génération : modèle de prompt versionné, format, nombre de variantes, statut et coût estimé. */
export const visuelGenerations = pgTable(
  'visuel_generations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    demandeurId: uuid('demandeur_id').references(() => users.id, { onDelete: 'set null' }),
    fournisseur: text('fournisseur').notNull(),
    /** Modèle d'image du fournisseur (connu après l'appel pour certains fournisseurs). */
    modele: text('modele'),
    /** Modèle de prompt versionné côté serveur (ex. « salle-soins@1 »). */
    modelePrompt: text('modele_prompt').notNull(),
    promptFinal: text('prompt_final').notNull(),
    parametres: jsonb('parametres').$type<Record<string, unknown>>().notNull().default({}),
    format: text('format').notNull(),
    nbVariantes: integer('nb_variantes').notNull(),
    statut: visuelStatut('statut').notNull().default('en_attente'),
    /** Motif du rejet (équipe) ou de l'échec (message technique court, jamais de secret). */
    motif: text('motif'),
    coutEstime: doublePrecision('cout_estime'),
    varianteValidee: integer('variante_validee'),
    /** Média créé à la validation (sans clé étrangère : le ménage de la médiathèque reste indépendant de l'historique). */
    mediaAssetId: uuid('media_asset_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('visuel_generations_created_idx').on(t.createdAt), index('visuel_generations_statut_idx').on(t.statut)],
);

/** Variante proposée : fichier WebP dans la zone privée du stockage, jamais servi publiquement. */
export const visuelVariantes = pgTable(
  'visuel_variantes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    generationId: uuid('generation_id')
      .notNull()
      .references(() => visuelGenerations.id, { onDelete: 'cascade' }),
    numero: integer('numero').notNull(),
    cleStockage: text('cle_stockage').notNull(),
    largeur: integer('largeur').notNull(),
    hauteur: integer('hauteur').notNull(),
    octets: integer('octets').notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('visuel_variantes_gen_numero_uq').on(t.generationId, t.numero)],
);
