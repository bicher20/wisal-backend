import { and, asc, eq, ilike, sql, type SQL } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import { listings, neighborhoods } from '../../db/schema.js';
import { likeEscape } from '../search/search.sql.js';
import { AppError } from '../../shared/utils/AppError.js';
import { slugify } from '../../shared/utils/slug.js';
import { audit } from '../audit/audit.service.js';
import { GEO_LIMITS, type AreaGeometry, type GeoFilters } from './geo.schema.js';

/** GeoJSON validé (Zod) → géométrie MultiPolygon WGS 84 valide (ST_MakeValid), ou erreur claire. */
function multiPolygonSql(g: AreaGeometry): SQL {
  const json = JSON.stringify(g);
  return sql`ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(${json}), 4326)), 3))`;
}

async function assertUsableGeometry(db: DbOrTx, g: AreaGeometry) {
  const [r] = (
    await db.execute<{ valid: boolean; empty: boolean; area_km2: number }>(
      sql`WITH g AS (SELECT ${multiPolygonSql(g)} AS geom) SELECT ST_IsValid(geom) AS valid, ST_IsEmpty(geom) AS empty, ST_Area(geom::geography) / 1e6 AS area_km2 FROM g`,
    )
  ).rows;
  if (!r || !r.valid || r.empty || !(r.area_km2 > 0)) throw AppError.badRequest('INVALID_GEOMETRY', 'Contour invalide : vérifiez que le polygone ne se recoupe pas et qu’il a une surface.');
  return r.area_km2;
}

// ---------------------------------------------------------------- Recherche

/**
 * Conditions SQL des filtres géographiques. Elles portent sur la position publique arrondie (~500 m),
 * jamais sur la position exacte : impossible de retrouver une adresse en déplaçant les bords d'une zone.
 */
export async function geoConditions(db: DbOrTx, f: GeoFilters, city?: string): Promise<SQL[]> {
  const where: SQL[] = [];
  if (f.near) {
    where.push(sql`ST_DWithin(${listings.locationPublic}, ST_SetSRID(ST_MakePoint(${f.near.lng}, ${f.near.lat}), 4326)::geography, ${f.near.radiusM})`);
  }
  if (f.bbox) {
    const b = f.bbox;
    where.push(sql`${listings.locationPublic} && ST_MakeEnvelope(${b.minLng}, ${b.minLat}, ${b.maxLng}, ${b.maxLat}, 4326)::geography`);
  }
  if (f.polygon) {
    const area = await assertUsableGeometry(db, f.polygon);
    if (area > GEO_LIMITS.maxPolygonAreaKm2) throw AppError.badRequest('AREA_TOO_LARGE', 'Zone dessinée trop grande : resserrez-la.');
    where.push(sql`ST_Intersects(${listings.locationPublic}, ${multiPolygonSql(f.polygon)}::geography)`);
  }
  if (f.neighborhoodId) where.push(eq(listings.neighborhoodId, f.neighborhoodId));
  if (f.neighborhoodSlug && city) {
    where.push(
      sql`${listings.neighborhoodId} = (SELECT ${neighborhoods.id} FROM ${neighborhoods} WHERE lower(${neighborhoods.city}) = ${city.toLowerCase()} AND ${neighborhoods.slug} = ${f.neighborhoodSlug})`,
    );
  }
  return where;
}

/** Tri par distance (KNN sur l'index GiST) depuis le centre d'une recherche par rayon. */
export function distanceOrder(f: GeoFilters): SQL | null {
  if (!f.near) return null;
  return sql`${listings.locationPublic} <-> ST_SetSRID(ST_MakePoint(${f.near.lng}, ${f.near.lat}), 4326)::geography`;
}

// ---------------------------------------------------------------- Quartiers

const neighborhoodColumns = {
  id: neighborhoods.id,
  city: neighborhoods.city,
  slug: neighborhoods.slug,
  nameFr: neighborhoods.nameFr,
  nameAr: neighborhoods.nameAr,
  source: neighborhoods.source,
  updatedAt: neighborhoods.updatedAt,
};

/** Liste publique (filtres ville/quartier) ; contour simplifié en option pour l'affichage sur la carte. */
export async function listNeighborhoods(db: Db, f: { city?: string | undefined; q?: string | undefined; withGeometry?: boolean }) {
  const where: SQL[] = [];
  if (f.city) where.push(sql`lower(${neighborhoods.city}) = ${f.city.toLowerCase()}`);
  if (f.q) where.push(ilike(neighborhoods.nameFr, `%${likeEscape(f.q)}%`));
  const rows = await db
    .select({
      ...neighborhoodColumns,
      // Colonne qualifiée en dur : dans une requête mono-table, Drizzle écrit « id » sans préfixe, ce qui viserait listings.id dans la sous-requête
      listingsCount: sql<number>`(SELECT count(*)::int FROM listings l WHERE l.neighborhood_id = "neighborhoods"."id" AND l.status = 'published')`,
      ...(f.withGeometry ? { geometry: sql<string>`ST_AsGeoJSON(ST_Multi(ST_SimplifyPreserveTopology(${neighborhoods.geom}, 0.0001)), 6)` } : {}),
    })
    .from(neighborhoods)
    .where(where.length ? and(...where) : undefined)
    .orderBy(asc(neighborhoods.city), asc(neighborhoods.nameFr))
    .limit(1000);
  return rows.map((r) => ('geometry' in r && typeof r.geometry === 'string' ? { ...r, geometry: JSON.parse(r.geometry) } : r));
}

export async function getNeighborhood(db: DbOrTx, id: string) {
  const [row] = await db
    .select({ ...neighborhoodColumns, createdAt: neighborhoods.createdAt, geometry: sql<string>`ST_AsGeoJSON(${neighborhoods.geom}, 7)`, areaKm2: sql<number>`ST_Area(${neighborhoods.geom}::geography) / 1e6` })
    .from(neighborhoods)
    .where(eq(neighborhoods.id, id));
  if (!row) throw AppError.notFound('Quartier introuvable.');
  return { ...row, geometry: JSON.parse(row.geometry) as AreaGeometry };
}

/** Recalcule le quartier des annonces : toutes, ou seulement celles touchées par un contour (avant/après modification). */
export async function reassignNeighborhoods(db: DbOrTx, scope?: { neighborhoodId?: string; geometry?: AreaGeometry }): Promise<number> {
  const conds: SQL[] = [];
  if (scope?.neighborhoodId) conds.push(sql`neighborhood_id = ${scope.neighborhoodId}`);
  if (scope?.geometry) conds.push(sql`location && (${multiPolygonSql(scope.geometry)})::geography`);
  const filter = conds.length ? sql`AND (${sql.join(conds, sql` OR `)})` : sql``;
  const r = await db.execute(
    sql`UPDATE listings SET neighborhood_id = wisal_neighborhood_for(lat, lng) WHERE lat IS NOT NULL AND lng IS NOT NULL ${filter} AND neighborhood_id IS DISTINCT FROM wisal_neighborhood_for(lat, lng)`,
  );
  // Annonces sans position valide : jamais de quartier
  await db.execute(sql`UPDATE listings SET neighborhood_id = NULL WHERE (lat IS NULL OR lng IS NULL) AND neighborhood_id IS NOT NULL`);
  return r.rowCount ?? 0;
}

export async function createNeighborhood(
  db: Db,
  input: { city: string; slug?: string | undefined; nameFr: string; nameAr?: string | undefined; source: string; geometry: AreaGeometry },
  actorId: string,
) {
  await assertUsableGeometry(db, input.geometry);
  const slug = input.slug ?? slugify(input.nameFr);
  if (!slug) throw AppError.badRequest('INVALID_SLUG', 'Identifiant du quartier invalide.');
  const id = await db.transaction(async (tx) => {
    const [dup] = await tx.select({ id: neighborhoods.id }).from(neighborhoods).where(and(sql`lower(${neighborhoods.city}) = ${input.city.toLowerCase()}`, eq(neighborhoods.slug, slug)));
    if (dup) throw AppError.conflict('NEIGHBORHOOD_EXISTS', 'Ce quartier existe déjà dans cette ville.');
    const [row] = await tx
      .insert(neighborhoods)
      .values({ city: input.city, slug, nameFr: input.nameFr, nameAr: input.nameAr ?? null, source: input.source, geom: multiPolygonSql(input.geometry) })
      .returning({ id: neighborhoods.id });
    await reassignNeighborhoods(tx, { geometry: input.geometry });
    return row!.id;
  });
  await audit(db, { actorId, action: 'neighborhood.created', targetType: 'neighborhood', targetId: id, meta: { city: input.city, slug } });
  return getNeighborhood(db, id);
}

export async function updateNeighborhood(
  db: Db,
  id: string,
  patch: { city?: string | undefined; slug?: string | undefined; nameFr?: string | undefined; nameAr?: string | null | undefined; source?: string | undefined; geometry?: AreaGeometry | undefined },
  actorId: string,
) {
  const before = await getNeighborhood(db, id);
  if (patch.geometry) await assertUsableGeometry(db, patch.geometry);
  await db.transaction(async (tx) => {
    const { geometry, ...rest } = patch;
    await tx
      .update(neighborhoods)
      .set({ ...rest, ...(geometry ? { geom: multiPolygonSql(geometry) } : {}), updatedAt: new Date() })
      .where(eq(neighborhoods.id, id));
    // Annonces de l'ancien contour et du nouveau
    if (geometry) {
      await reassignNeighborhoods(tx, { neighborhoodId: id, geometry: before.geometry });
      await reassignNeighborhoods(tx, { geometry });
    }
  });
  await audit(db, { actorId, action: 'neighborhood.updated', targetType: 'neighborhood', targetId: id, meta: { fields: Object.keys(patch) } });
  return getNeighborhood(db, id);
}

export async function deleteNeighborhood(db: Db, id: string, actorId: string) {
  const before = await getNeighborhood(db, id);
  await db.transaction(async (tx) => {
    await tx.delete(neighborhoods).where(eq(neighborhoods.id, id));
    // Les annonces passent à NULL (clé étrangère) puis à un éventuel quartier voisin qui les couvre
    await reassignNeighborhoods(tx, { geometry: before.geometry });
  });
  await audit(db, { actorId, action: 'neighborhood.deleted', targetType: 'neighborhood', targetId: id, meta: { city: before.city, slug: before.slug } });
}

/** Quartier contenant un point (utile au formulaire de publication et au géocodage inverse). */
export async function neighborhoodAt(db: Db, lat: number, lng: number) {
  const r = await db.execute<{ id: string | null }>(sql`SELECT wisal_neighborhood_for(${lat}, ${lng}) AS id`);
  const id = r.rows[0]?.id;
  if (!id) return null;
  const [row] = await db.select(neighborhoodColumns).from(neighborhoods).where(eq(neighborhoods.id, id));
  return row ?? null;
}

// ---------------------------------------------------------------- Points d'intérêt (interface prête, pas encore de données)

export type Poi = { id: string; name: string; category: string; lat: number; lng: number; distanceM: number };

/** Fournisseur de points d'intérêt (stations de tram, parkings, pharmacies…). À brancher quand une source fiable sera choisie. */
export interface PoiProvider {
  nearby(point: { lat: number; lng: number }, radiusM: number, categories?: string[]): Promise<Poi[]>;
}

export const noPoiProvider: PoiProvider = {
  async nearby() {
    return [];
  },
};
