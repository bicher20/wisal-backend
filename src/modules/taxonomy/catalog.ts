/**
 * Catégories des catalogues (Équipement, Fournitures, Actualités) dans la taxonomie commune (#50, 19/12/2026).
 * Les anciens écrans et routes d'administration de ces rubriques restent disponibles : ils écrivent désormais dans
 * `taxonomy_terms` (mêmes règles que l'écran « Catégories » : adresse unique, deux niveaux, fusion, archivage).
 * Lecture : vues `equip_categories`, `supply_categories`, `media_categories` (noms de colonnes d'origine).
 */
import { and, eq } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import { taxonomyTerms } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { createTerm, deleteTerm, move, setStatus, updateTerm, type Term } from './taxonomy.service.js';

export type CatalogScheme = 'equip.category' | 'supply.category' | 'media.category';

/** Code stable dérivé de l'adresse (« fauteuils-dentaires » → « fauteuils_dentaires »). */
export const codeFromSlug = (slug: string) => slug.replace(/-/g, '_').replace(/[^a-z0-9_]/g, '').slice(0, 60) || 'categorie';

async function term(db: DbOrTx, scheme: CatalogScheme, id: string): Promise<Term> {
  const [t] = await db.select().from(taxonomyTerms).where(and(eq(taxonomyTerms.id, id), eq(taxonomyTerms.scheme, scheme)));
  if (!t) throw AppError.notFound('Catégorie introuvable.');
  return t;
}

async function slugTaken(db: DbOrTx, scheme: CatalogScheme, slug: string, exceptId?: string) {
  const [t] = await db.select({ id: taxonomyTerms.id }).from(taxonomyTerms).where(and(eq(taxonomyTerms.scheme, scheme), eq(taxonomyTerms.slug, slug)));
  return Boolean(t && t.id !== exceptId);
}

export type CatalogCategoryInput = {
  name?: string | undefined;
  slug?: string | undefined;
  description?: string | null | undefined;
  parentId?: string | null | undefined;
  position?: number | undefined;
  active?: boolean | undefined;
  coefficient?: number | null | undefined;
};

/** Création (adresse refusée si déjà prise, comme avant la fusion). */
export async function createCatalogCategory(db: Db, scheme: CatalogScheme, input: CatalogCategoryInput & { name: string; slug: string }, actorId: string) {
  if (await slugTaken(db, scheme, input.slug)) throw AppError.conflict('SLUG_TAKEN', 'Cette adresse de catégorie existe déjà.');
  const t = await createTerm(
    db,
    scheme,
    {
      labelFr: input.name,
      slug: input.slug,
      code: codeFromSlug(input.slug),
      description: input.description ?? null,
      parentId: input.parentId ?? null,
      ...(input.coefficient !== undefined && input.coefficient !== null ? { extra: { coefficient: input.coefficient } } : {}),
    },
    actorId,
  );
  if (input.position !== undefined) await db.update(taxonomyTerms).set({ sortOrder: input.position }).where(eq(taxonomyTerms.id, t.id));
  if (input.active === false) await setStatus(db, t.id, 'archived', actorId);
  return term(db, scheme, t.id);
}

/** Modification : libellé, adresse, description, parent, ordre, activité, coefficient. */
export async function updateCatalogCategory(db: Db, scheme: CatalogScheme, id: string, input: CatalogCategoryInput, actorId: string) {
  const t = await term(db, scheme, id);
  if (input.parentId === id) throw AppError.badRequest('INVALID_PARENT', 'Une catégorie ne peut pas être sa propre parente.');
  if (input.slug && input.slug !== t.slug && (await slugTaken(db, scheme, input.slug, id))) throw AppError.conflict('SLUG_TAKEN', 'Cette adresse de catégorie existe déjà.');
  await updateTerm(
    db,
    id,
    {
      ...(input.name !== undefined ? { labelFr: input.name } : {}),
      ...(input.slug !== undefined ? { slug: input.slug } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.coefficient !== undefined ? { extra: { coefficient: input.coefficient } } : {}),
    },
    actorId,
  );
  if (input.parentId !== undefined && input.parentId !== t.parentId) await move(db, id, input.parentId, actorId);
  if (input.position !== undefined) await db.update(taxonomyTerms).set({ sortOrder: input.position }).where(eq(taxonomyTerms.id, id));
  if (input.active !== undefined && input.active !== (t.status === 'active')) await setStatus(db, id, input.active ? 'active' : 'archived', actorId);
  return term(db, scheme, id);
}

/** Suppression d'une catégorie inutilisée (sinon : fusionner ou archiver, comme dans l'écran « Catégories »). */
export async function deleteCatalogCategory(db: Db, scheme: CatalogScheme, id: string, actorId: string) {
  await term(db, scheme, id);
  await deleteTerm(db, id, actorId);
}

/**
 * Catégorie par adresse, en suivant les fusions : une ancienne adresse fusionnée mène à la catégorie de destination
 * (filtres `?category=`, pages /media/categorie/<slug> redirigées en 301 par le site).
 */
export async function resolveCatalogSlug(db: DbOrTx, scheme: CatalogScheme, slug: string): Promise<Term | null> {
  const [t] = await db.select().from(taxonomyTerms).where(and(eq(taxonomyTerms.scheme, scheme), eq(taxonomyTerms.slug, slug)));
  if (!t) return null;
  let cur = t;
  for (let i = 0; i < 5 && cur.mergedIntoId; i++) {
    const [next] = await db.select().from(taxonomyTerms).where(eq(taxonomyTerms.id, cur.mergedIntoId));
    if (!next) break;
    cur = next;
  }
  return cur;
}
