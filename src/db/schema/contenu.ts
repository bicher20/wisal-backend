/**
 * Libellés et listes du site modifiables par l'équipe Wisal (« rien en dur », décision du 18/12/2026).
 * La liste des clés, leur valeur par défaut et leurs contraintes sont déclarées dans le code
 * (src/modules/content/content.registry.ts) ; la base ne garde que les textes modifiés et leur historique.
 */
import { index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/** Valeur modifiée d'un libellé ({ fr, ar }) ou d'une liste ({ items }) ; absente = valeur par défaut du code. */
export const contentEntries = pgTable('content_entries', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  version: integer('version').notNull().default(1),
  updatedById: uuid('updated_by_id'),
  updatedAt: updatedAt(),
});

/** Historique de chaque libellé : toutes les valeurs successives (null = retour à la valeur par défaut). */
export const contentEntryVersions = pgTable(
  'content_entry_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    key: text('key').notNull(),
    version: integer('version').notNull(),
    value: jsonb('value'),
    createdById: uuid('created_by_id'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('content_versions_key_version_uq').on(t.key, t.version), index('content_versions_key_idx').on(t.key)],
);

/**
 * Médiathèque (#54) : images et vidéos courtes envoyées par l'équipe, réutilisables dans tous les blocs.
 * Les blocs gardent la clé (« cms/<uuid> ») ; texte alternatif, point focal et version (remplacement) sont lus ici.
 * Fichiers : image → <clé>-lg.webp / <clé>-sm.webp ; vidéo → <clé>.mp4 (H.264, muette) + <clé>-poster.webp.
 */
export const mediaKind = pgEnum('media_kind', ['image', 'video']);
/** Provenance d'un média (lot L-MEDIA, 22/12/2026) : envoyé par l'équipe, généré par IA puis validé, ou capture d'écran. */
export const mediaOrigine = pgEnum('media_origine', ['televerse', 'ia', 'capture']);
export const mediaAssets = pgTable(
  'media_assets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    key: text('key').notNull(),
    kind: mediaKind('kind').notNull(),
    title: text('title').notNull().default(''),
    alt: text('alt').notNull().default(''),
    /** Point focal en % (0 à 100) : le recadrage garde ce point visible (object-position). */
    focalX: integer('focal_x').notNull().default(50),
    focalY: integer('focal_y').notNull().default(50),
    width: integer('width'),
    height: integer('height'),
    bytes: integer('bytes').notNull().default(0),
    durationS: integer('duration_s'),
    /** Incrémentée à chaque remplacement du fichier : l'adresse change (?v=), les caches se mettent à jour. */
    version: integer('version').notNull().default(1),
    /** Image : variantes de largeur écrites (22/12/2026, voir listing_photos.variants). Null : image antérieure ou vidéo. */
    variants: jsonb('variants').$type<{ widths: number[]; avif: boolean }>(),
    /** Sous-titres WebVTT d'une vidéo (`<clé>.vtt`) : version du fichier, null = aucun sous-titre. */
    captionsVersion: integer('captions_version'),
    /** Provenance : « ia » = image générée puis validée par un membre de l'équipe (studio visuel). */
    origine: mediaOrigine('origine').notNull().default('televerse'),
    /** Image générée : fournisseur, modèle, prompt final et paramètres (traçabilité) ; droits ou licence d'usage. */
    fournisseur: text('fournisseur'),
    modele: text('modele'),
    prompt: text('prompt'),
    parametres: jsonb('parametres').$type<Record<string, unknown>>(),
    droits: text('droits'),
    createdById: uuid('created_by_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('media_assets_key_uq').on(t.key), index('media_assets_created_idx').on(t.createdAt)],
);
