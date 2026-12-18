import { z } from 'zod';

/** Limites des recherches géographiques (évitent les requêtes démesurées). */
export const GEO_LIMITS = {
  minRadiusM: 200,
  maxRadiusM: 50_000,
  maxPolygonVertices: 200,
  maxPolygonAreaKm2: 2_500,
  maxBboxSpanDeg: 5,
  maxNeighborhoodVertices: 20_000,
} as const;

const lng = z.number().min(-180).max(180);
const lat = z.number().min(-90).max(90);
const position = z.tuple([lng, lat]);
const ring = z.array(position).min(4, 'Un contour compte au moins 4 points (le premier répété à la fin).');

export const polygonGeometry = z.strictObject({ type: z.literal('Polygon'), coordinates: z.array(ring).min(1) });
export const multiPolygonGeometry = z.strictObject({ type: z.literal('MultiPolygon'), coordinates: z.array(z.array(ring).min(1)).min(1) });
export const areaGeometry = z.union([polygonGeometry, multiPolygonGeometry]);
export type AreaGeometry = z.infer<typeof areaGeometry>;

/** Accepte une géométrie GeoJSON ou un Feature qui la contient. */
export const geometryInput = z.union([areaGeometry, z.object({ type: z.literal('Feature'), geometry: areaGeometry }).transform((f) => f.geometry)]);

const ringClosed = (r: [number, number][]) => r.length > 0 && r[0]![0] === r.at(-1)![0] && r[0]![1] === r.at(-1)![1];

export const neighborhoodInput = z
  .strictObject({
    city: z.string().trim().min(2).max(80),
    slug: z
      .string()
      .trim()
      .regex(/^[a-z0-9-]{2,80}$/, 'Identifiant : lettres minuscules, chiffres et tirets.')
      .optional(),
    nameFr: z.string().trim().min(2).max(120),
    nameAr: z.string().trim().min(2).max(120).optional(),
    source: z.enum(['osm', 'manuel', 'import']).default('manuel'),
    geometry: geometryInput,
  })
  .superRefine((v, ctx) => {
    const polys = v.geometry.type === 'Polygon' ? [v.geometry.coordinates] : v.geometry.coordinates;
    let vertices = 0;
    for (const poly of polys)
      for (const r of poly) {
        vertices += r.length;
        if (!ringClosed(r)) ctx.addIssue({ code: 'custom', path: ['geometry'], message: 'Chaque contour doit être fermé (premier point répété à la fin).' });
      }
    if (vertices > GEO_LIMITS.maxNeighborhoodVertices) ctx.addIssue({ code: 'custom', path: ['geometry'], message: 'Contour trop détaillé : simplifiez-le.' });
  });
export const neighborhoodUpdate = z
  .strictObject({
    city: z.string().trim().min(2).max(80),
    slug: z.string().trim().regex(/^[a-z0-9-]{2,80}$/),
    nameFr: z.string().trim().min(2).max(120),
    nameAr: z.string().trim().min(2).max(120).nullable(),
    source: z.enum(['osm', 'manuel', 'import']),
    geometry: geometryInput,
  })
  .partial();

/** « minLng,minLat,maxLng,maxLat » */
const bbox = z
  .string()
  .transform((s, ctx) => {
    const p = s.split(',').map(Number);
    if (p.length !== 4 || p.some((n) => !Number.isFinite(n))) {
      ctx.addIssue({ code: 'custom', message: 'bbox attendu : minLng,minLat,maxLng,maxLat.' });
      return z.NEVER;
    }
    const [minLng, minLat, maxLng, maxLat] = p as [number, number, number, number];
    if (minLng < -180 || maxLng > 180 || minLat < -90 || maxLat > 90 || minLng >= maxLng || minLat >= maxLat) {
      ctx.addIssue({ code: 'custom', message: 'bbox invalide.' });
      return z.NEVER;
    }
    if (maxLng - minLng > GEO_LIMITS.maxBboxSpanDeg || maxLat - minLat > GEO_LIMITS.maxBboxSpanDeg) {
      ctx.addIssue({ code: 'custom', message: 'Zone trop grande : rapprochez la carte.' });
      return z.NEVER;
    }
    return { minLng, minLat, maxLng, maxLat };
  });

/** Polygone dessiné : GeoJSON Polygon passé en paramètre (JSON encodé). */
const drawnPolygon = z.string().max(20_000).transform((s, ctx) => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(s);
  } catch {
    ctx.addIssue({ code: 'custom', message: 'Polygone illisible (GeoJSON attendu).' });
    return z.NEVER;
  }
  const r = polygonGeometry.safeParse(parsed);
  if (!r.success) {
    ctx.addIssue({ code: 'custom', message: 'Polygone invalide (GeoJSON Polygon attendu).' });
    return z.NEVER;
  }
  const vertices = r.data.coordinates.reduce((n, ringPts) => n + ringPts.length, 0);
  if (vertices > GEO_LIMITS.maxPolygonVertices) {
    ctx.addIssue({ code: 'custom', message: `Polygone trop détaillé (${GEO_LIMITS.maxPolygonVertices} points maximum).` });
    return z.NEVER;
  }
  if (!r.data.coordinates.every(ringClosed)) {
    ctx.addIssue({ code: 'custom', message: 'Le polygone doit être fermé.' });
    return z.NEVER;
  }
  return r.data;
});

/**
 * Alias courts acceptés par la recherche (contrat partagé avec la carte du site) :
 * `near=lat,lng` + `radius=` (mètres) ⇢ `nearLat`, `nearLng`, `radiusM`. Les formes longues restent valables.
 */
export function normalizeGeoAliases(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  const q = { ...(raw as Record<string, unknown>) };
  if (typeof q.near === 'string' && q.nearLat === undefined && q.nearLng === undefined) {
    const m = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(q.near);
    if (m) {
      q.nearLat = m[1];
      q.nearLng = m[2];
      delete q.near;
    }
  }
  if (q.radius !== undefined && q.radiusM === undefined) {
    q.radiusM = q.radius;
    delete q.radius;
  }
  return q;
}

/** Paramètres géographiques optionnels de la recherche d'annonces (Immo). */
export const geoSearchQuery = {
  nearLat: z.coerce.number().min(-90).max(90).optional(),
  nearLng: z.coerce.number().min(-180).max(180).optional(),
  radiusM: z.coerce.number().int().min(GEO_LIMITS.minRadiusM).max(GEO_LIMITS.maxRadiusM).optional(),
  neighborhood: z.string().trim().regex(/^[a-z0-9-]{2,80}$/).optional(),
  neighborhoodId: z.uuid().optional(),
  bbox: bbox.optional(),
  polygon: drawnPolygon.optional(),
};

export type GeoFilters = {
  near?: { lat: number; lng: number; radiusM: number } | undefined;
  neighborhoodId?: string | undefined;
  neighborhoodSlug?: string | undefined;
  bbox?: { minLng: number; minLat: number; maxLng: number; maxLat: number } | undefined;
  polygon?: z.infer<typeof polygonGeometry> | undefined;
};

/** Contrôle de cohérence des paramètres (à appeler dans superRefine du schéma de recherche). */
export function refineGeo(v: { nearLat?: number | undefined; nearLng?: number | undefined; radiusM?: number | undefined; neighborhood?: string | undefined; city?: string | undefined; sort?: string | undefined }, ctx: z.RefinementCtx) {
  const parts = [v.nearLat, v.nearLng, v.radiusM].filter((x) => x !== undefined).length;
  if (parts !== 0 && parts !== 3) ctx.addIssue({ code: 'custom', path: ['radiusM'], message: 'La recherche par rayon demande nearLat, nearLng et radiusM.' });
  if (v.neighborhood && !v.city) ctx.addIssue({ code: 'custom', path: ['neighborhood'], message: 'Précisez la ville du quartier.' });
  if (v.sort === 'distance' && parts !== 3) ctx.addIssue({ code: 'custom', path: ['sort'], message: 'Le tri par distance demande une recherche par rayon.' });
}

export function toGeoFilters(q: { nearLat?: number | undefined; nearLng?: number | undefined; radiusM?: number | undefined; neighborhood?: string | undefined; neighborhoodId?: string | undefined; bbox?: GeoFilters['bbox']; polygon?: GeoFilters['polygon'] }): GeoFilters {
  return {
    near: q.nearLat !== undefined && q.nearLng !== undefined && q.radiusM !== undefined ? { lat: q.nearLat, lng: q.nearLng, radiusM: q.radiusM } : undefined,
    neighborhoodId: q.neighborhoodId,
    neighborhoodSlug: q.neighborhood,
    bbox: q.bbox,
    polygon: q.polygon,
  };
}
