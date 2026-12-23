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

/**
 * Lit un PNG bloc par bloc : version sans métadonnées, et liste des blocs présents. Un fichier coupé pendant les données de
 * l'image est accepté ; null si la structure ne permet pas de savoir où sont les métadonnées.
 */
export function lirePng(buf: Buffer): { propre: Buffer; retire: boolean; blocs: Set<string>; bits: number } | null {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  const garde: Buffer[] = [PNG_SIGNATURE];
  const blocs = new Set<string>();
  let retire = false;
  let i = 8;
  while (i < buf.length) {
    const id = buf.toString('latin1', i + 4, i + 8);
    const fin = i + 8 <= buf.length ? i + 12 + buf.readUInt32BE(i) : Infinity;
    if (fin > buf.length) {
      // Fichier coupé : la suite n'est gardée que si c'est bien la fin des données de l'image
      const reste = buf.subarray(i);
      if (id !== 'IDAT' || [...PNG_META].some((m) => reste.includes(Buffer.from(m, 'latin1')))) return null;
      garde.push(reste);
      break;
    }
    blocs.add(id);
    if (PNG_META.has(id)) retire = true;
    else garde.push(buf.subarray(i, fin));
    i = fin;
    if (id === 'IEND') {
      if (i < buf.length) retire = true; // données ajoutées après l'image
      break;
    }
  }
  return { propre: retire ? Buffer.concat(garde) : buf, retire, blocs, bits: buf[24]! };
}

// ------------------------------------------------------------------ JPEG

/** Orientation (1 à 8) notée dans un bloc EXIF ; 1 si elle est absente ou illisible. */
function orientationExif(app1: Buffer): number {
  const t = app1.subarray(10); // après le marqueur, la longueur et « Exif\0\0 »
  if (t.length < 14) return 1;
  const petit = t.toString('latin1', 0, 2) === 'II';
  const u16 = (o: number) => (o + 2 <= t.length ? (petit ? t.readUInt16LE(o) : t.readUInt16BE(o)) : 0);
  const ifd = petit ? t.readUInt32LE(4) : t.readUInt32BE(4);
  for (let n = u16(ifd), k = 0; k < n; k++) {
    const e = ifd + 2 + 12 * k;
    if (u16(e) === 0x0112) {
      const v = u16(e + 8);
      return v >= 1 && v <= 8 ? v : 1;
    }
  }
  return 1;
}

/** Bloc EXIF réduit à l'orientation : sans elle, une photo prise en hauteur s'afficherait couchée. */
function blocOrientation(orientation: number): Buffer {
  const b = Buffer.from('ffe10022' + '457869660000' + '4d4d002a00000008' + '0001' + '0112000300000001' + '00010000' + '00000000', 'hex');
  b.writeUInt16BE(orientation, 28);
  return b;
}

const estMarqueurSeul = (m: number) => m === 0x01 || (m >= 0xd0 && m <= 0xd7);

/**
 * Retire d'un JPEG, sans décoder l'image, tout ce qui ne sert pas à l'afficher : EXIF, XMP, IPTC, commentaires, blocs des
 * fabricants, et ce qui suit l'image (seconde photo des téléphones, avec sa propre position). Gardés : JFIF, profil de
 * couleur, Adobe, orientation. Un fichier coupé pendant les données de l'image est accepté. Null si la structure ne permet
 * pas de savoir où sont les métadonnées.
 */
export function nettoyerJpeg(buf: Buffer): Buffer | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  const garde: Buffer[] = [];
  let orientation = 1;
  let image = false; // données de l'image commencées
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) return null;
    while (buf[i + 1] === 0xff) i++; // octets de remplissage
    const m = buf[i + 1];
    if (m === undefined) break;
    if (m === 0xd9) {
      garde.push(Buffer.from([0xff, 0xd9]));
      break;
    }
    if (estMarqueurSeul(m)) {
      garde.push(buf.subarray(i, i + 2));
      i += 2;
      continue;
    }
    const longueur = i + 4 <= buf.length ? buf.readUInt16BE(i + 2) : 0;
    let fin = i + 2 + longueur;
    if (longueur < 2 || fin > buf.length) {
      if (image) break; // coupé entre deux passes de l'image : ce qui précède suffit à l'afficher
      return null;
    }
    if (m === 0xda) {
      // Données compressées : jusqu'au prochain vrai marqueur (FF00 et FFD0 à FFD7 en font partie)
      image = true;
      while (fin < buf.length && !(buf[fin] === 0xff && buf[fin + 1] !== undefined && buf[fin + 1] !== 0 && buf[fin + 1] !== 0xff && !estMarqueurSeul(buf[fin + 1]!))) fin++;
    }
    const bloc = buf.subarray(i, fin);
    const nom = bloc.toString('latin1', 4, 16);
    if (m === 0xe1 && nom.startsWith('Exif\0')) orientation = orientationExif(bloc);
    const garder = m === 0xe0 || (m === 0xe2 && nom.startsWith('ICC_PROFILE')) || m === 0xee || (m !== 0xfe && (m < 0xe0 || m > 0xef));
    if (garder) garde.push(bloc);
    i = fin;
  }
  if (!image) return null;
  // L'en-tête JFIF, s'il existe, reste le premier bloc
  const apres = garde[0]?.[1] === 0xe0 ? 1 : 0;
  if (orientation > 1) garde.splice(apres, 0, blocOrientation(orientation));
  return Buffer.concat([buf.subarray(0, 2), ...garde]);
}
