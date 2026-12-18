import { customType } from 'drizzle-orm/pg-core';

/** Point WGS 84 tel qu'exposé par l'application. */
export type GeoPoint = { lat: number; lng: number };

/**
 * Lecture d'un point au format EWKB hexadécimal (format renvoyé par PostgreSQL pour geometry/geography).
 * Gère l'ordre des octets et le drapeau SRID. Renvoie null pour tout autre type ou une valeur vide.
 */
export function parseEwkbPoint(hex: string | null | undefined): GeoPoint | null {
  if (!hex || typeof hex !== 'string' || hex.length < 42) return null;
  const buf = Buffer.from(hex, 'hex');
  const le = buf.readUInt8(0) === 1;
  const type = le ? buf.readUInt32LE(1) : buf.readUInt32BE(1);
  const hasSrid = (type & 0x20000000) !== 0;
  if ((type & 0xffff) !== 1) return null; // pas un Point
  let off = 5 + (hasSrid ? 4 : 0);
  if (buf.length < off + 16) return null;
  const x = le ? buf.readDoubleLE(off) : buf.readDoubleBE(off);
  off += 8;
  const y = le ? buf.readDoubleLE(off) : buf.readDoubleBE(off);
  if (Number.isNaN(x) || Number.isNaN(y)) return null;
  return { lng: x, lat: y };
}

/** geography(Point, 4326) : lecture seule côté application (colonnes générées par la base). */
export const geographyPoint = customType<{ data: GeoPoint | null; driverData: string | null }>({
  dataType() {
    return 'geography(Point,4326)';
  },
  fromDriver(value) {
    return parseEwkbPoint(value);
  },
});

/** geometry(MultiPolygon, 4326) : contours des quartiers. Toujours lu et écrit en GeoJSON via SQL (ST_AsGeoJSON / ST_GeomFromGeoJSON). */
export const geometryMultiPolygon = customType<{ data: string; driverData: string }>({
  dataType() {
    return 'geometry(MultiPolygon,4326)';
  },
});
