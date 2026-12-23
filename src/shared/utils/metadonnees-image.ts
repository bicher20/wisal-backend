/**
 * Métadonnées des images retirées SANS réencodage : les blocs du conteneur sont supprimés, les pixels ne changent pas.
 */
const WEBP_META = ['EXIF', 'XMP ', 'ICCP'] as const;
type BlocWebp = (typeof WEBP_META)[number];
/** Drapeau de l'en-tête VP8X qui annonce chaque bloc. */
const DRAPEAU: Record<BlocWebp, number> = { ICCP: 0x20, EXIF: 0x08, 'XMP ': 0x04 };

/** Retire les blocs EXIF, XMP et ICC (ou seulement ceux demandés) d'un WebP. Null si rien à retirer. */
export function stripWebpMetadata(buf: Buffer, blocs: readonly BlocWebp[] = WEBP_META): Buffer | null {
  if (buf.length < 12 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WEBP') return null;
  const masque = blocs.reduce((m, b) => m | DRAPEAU[b], 0);
  const kept: Buffer[] = [];
  let removed = false;
  let i = 12;
  while (i + 8 <= buf.length) {
    const id = buf.toString('latin1', i, i + 4);
    const size = buf.readUInt32LE(i + 4);
    const end = Math.min(buf.length, i + 8 + size + (size % 2));
    if ((blocs as readonly string[]).includes(id)) removed = true;
    else kept.push(buf.subarray(i, end));
    i = end;
  }
  if (!removed) return null;
  const body = Buffer.concat(kept.map((c) => (c.toString('latin1', 0, 4) === 'VP8X' ? Buffer.concat([c.subarray(0, 8), Buffer.from([c[8]! & ~masque]), c.subarray(9)]) : c)));
  const head = Buffer.alloc(12);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length + 4, 4);
  head.write('WEBP', 8, 'latin1');
  return Buffer.concat([head, body]);
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** EXIF, textes (dont XMP et anciens profils EXIF « Raw profile ») et date. */
const PNG_META = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);

/** Lit un PNG bloc par bloc : version sans métadonnées, et liste des blocs présents. Null si la structure est abîmée. */
export function lirePng(buf: Buffer): { propre: Buffer; retire: boolean; blocs: Set<string>; bits: number } | null {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  const garde: Buffer[] = [PNG_SIGNATURE];
  const blocs = new Set<string>();
  let retire = false;
  let i = 8;
  while (i + 12 <= buf.length) {
    const fin = i + 12 + buf.readUInt32BE(i);
    if (fin > buf.length) return null;
    const id = buf.toString('latin1', i + 4, i + 8);
    blocs.add(id);
    if (PNG_META.has(id)) retire = true;
    else garde.push(buf.subarray(i, fin));
    i = fin;
    if (id === 'IEND') break;
  }
  if (!blocs.has('IEND')) return null;
  return { propre: retire ? Buffer.concat(garde) : buf, retire, blocs, bits: buf[24]! };
}
