import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, brotliDecompress, constants as zc } from 'node:zlib';
import { PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream } from 'pdf-lib';
import sharp from 'sharp';
import { logger } from '../../shared/utils/logger.js';

const run = promisify(execFile);
const brotli = promisify(brotliCompress);
const unbrotli = promisify(brotliDecompress);
const QPDF = process.env.QPDF_PATH || 'qpdf';

/**
 * Optimisation des documents à l'enregistrement (stockage léger, docs/rubriques/stockage.md) :
 * - PDF : photos internes trop grandes réduites (JPEG), puis qpdf (flux d'objets, recompression Flate maximale, ressources
 *   inutilisées retirées, linéarisation pour l'affichage page par page). PDF chiffré ou signé : jamais modifié (une
 *   signature électronique serait invalidée). Contrôles : qpdf --check, même nombre de pages, sinon l'original est gardé.
 * - Photos et scans JPEG : orientation appliquée, métadonnées retirées (position GPS, appareil), réduits au maximum utile.
 * - PNG : recompression sans perte. Word/Excel (déjà compressés) et WebP : inchangés.
 * - Empreintes 3D STL/PLY : compression Brotli sans perte au stockage, décompressées au téléchargement.
 * Le résultat n'est gardé que s'il est plus léger (ou s'il retire une position GPS).
 */
export type DocOptions = { compressPdf: boolean; pdfImageMaxPx: number; pdfJpegQuality: number; optimizeImages: boolean; compress3d: boolean };
export type Encoding = 'identity' | 'br';
export type Optimized = { data: Buffer; encoding: Encoding; changed: boolean; note: string };

const same = (data: Buffer, note: string): Optimized => ({ data, encoding: 'identity', changed: false, note });
const nameOf = (d: PDFDict, key: string) => {
  const v = d.get(PDFName.of(key));
  return v instanceof PDFName ? v.decodeText() : undefined;
};

export async function optimizeDocument(input: Buffer, ext: string, opts: DocOptions): Promise<Optimized> {
  try {
    if (ext === 'pdf') return opts.compressPdf ? await optimizePdf(input, opts) : same(input, 'désactivé');
    if (ext === 'jpg' || ext === 'png') return opts.optimizeImages ? await optimizeDocImage(input, ext, opts) : same(input, 'désactivé');
    if (ext === 'stl' || ext === 'ply') return opts.compress3d ? await compress3d(input) : same(input, 'désactivé');
    return same(input, 'format déjà compressé');
  } catch (err) {
    // Jamais de perte : en cas d'échec de l'optimisation, l'original est enregistré tel quel
    logger.warn({ err, ext }, 'Optimisation du document impossible : original conservé');
    return same(input, 'échec');
  }
}

/** Contenu servi au téléchargement (décompression des fichiers stockés en Brotli). */
export async function decodeStored(data: Buffer, encoding: string): Promise<Buffer> {
  return encoding === 'br' ? unbrotli(data) : data;
}

// ------------------------------------------------------------------ 3D

async function compress3d(input: Buffer): Promise<Optimized> {
  // Qualité 5 : ~85 % du gain maximal pour une fraction du temps (banc d'essai dans docs/rubriques/stockage.md)
  const data = await brotli(input, { params: { [zc.BROTLI_PARAM_QUALITY]: 5, [zc.BROTLI_PARAM_SIZE_HINT]: input.length, [zc.BROTLI_PARAM_LGWIN]: 24 } });
  if (data.length >= input.length * 0.95) return same(input, 'gain insuffisant');
  return { data, encoding: 'br', changed: true, note: 'brotli' };
}

// ------------------------------------------------------------------ Photos et scans

/** Vrai si le JPEG contient des métadonnées EXIF/XMP (segment APP1). */
function jpegHasExif(buf: Buffer): boolean {
  let i = 2;
  while (i + 4 < buf.length && buf[i] === 0xff) {
    const marker = buf[i + 1]!;
    if (marker === 0xda || marker === 0xd9) break; // début des données d'image
    const len = buf.readUInt16BE(i + 2);
    if (marker === 0xe1) return true;
    i += 2 + len;
  }
  return false;
}

async function optimizeDocImage(input: Buffer, ext: 'jpg' | 'png', opts: DocOptions): Promise<Optimized> {
  const img = sharp(input, { limitInputPixels: 80_000_000, failOn: 'error' });
  if (ext === 'png') {
    // Sans perte : même pixels, recompression maximale, métadonnées retirées
    const data = await img.png({ compressionLevel: 9, adaptiveFiltering: true, effort: 10 }).toBuffer();
    return data.length < input.length ? { data, encoding: 'identity', changed: true, note: 'png sans perte' } : same(input, 'déjà optimal');
  }
  const exif = jpegHasExif(input);
  const meta = await img.metadata();
  const big = Math.max(meta.width ?? 0, meta.height ?? 0) > opts.pdfImageMaxPx;
  // Un scan déjà léger, sans métadonnées, n'est pas réencodé (aucune perte de génération inutile)
  if (!exif && !big && input.length < 600 * 1024) return same(input, 'déjà léger');
  const data = await img
    .rotate()
    .resize(opts.pdfImageMaxPx, opts.pdfImageMaxPx, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: Math.max(opts.pdfJpegQuality, 85), mozjpeg: true })
    .toBuffer();
  // La position GPS et les infos d'appareil sont toujours retirées, même sans gain de poids (vie privée)
  if (data.length < input.length || exif) return { data, encoding: 'identity', changed: true, note: exif ? 'métadonnées retirées' : 'réduit' };
  return same(input, 'déjà optimal');
}

// ------------------------------------------------------------------ PDF

/**
 * PDF chiffré ou signé électroniquement : à laisser intact. Contrôle sur les objets analysés par pdf-lib (y compris ceux
 * rangés dans des flux d'objets compressés, invisibles à une simple recherche de texte) : dictionnaire de signature,
 * champ de formulaire de type signature ou plage d'octets signée.
 */
export function pdfIsProtected(doc: PDFDocument): boolean {
  if (doc.isEncrypted) return true;
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    const d = obj instanceof PDFDict ? obj : obj instanceof PDFRawStream ? obj.dict : null;
    if (!d) continue;
    if (d.get(PDFName.of('ByteRange')) || nameOf(d, 'FT') === 'Sig' || nameOf(d, 'Type') === 'Sig' || nameOf(d, 'Type') === 'DocTimeStamp') return true;
  }
  return false;
}

/** Réduit les photos JPEG trop grandes d'un PDF (ex. photo d'identité de 4000 px dans un CV). Renvoie le nombre d'images réduites. */
async function shrinkPdfImages(doc: PDFDocument, opts: DocOptions): Promise<number> {
  let n = 0;
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const d = obj.dict;
    if (nameOf(d, 'Subtype') !== 'Image' || nameOf(d, 'Filter') !== 'DCTDecode') continue;
    // Cas simples seulement : 8 bits, RVB ou niveaux de gris, sans paramètres de décodage particuliers
    const cs = nameOf(d, 'ColorSpace');
    if ((cs !== 'DeviceRGB' && cs !== 'DeviceGray') || d.get(PDFName.of('DecodeParms')) || d.get(PDFName.of('Decode'))) continue;
    const bpc = d.get(PDFName.of('BitsPerComponent'));
    if (!(bpc instanceof PDFNumber) || bpc.asNumber() !== 8) continue;
    const src = Buffer.from(obj.contents);
    if (src.length < 150 * 1024) continue;
    const meta = await sharp(src).metadata().catch(() => null);
    if (!meta?.width || !meta.height || meta.hasProfile || (meta.channels !== 3 && meta.channels !== 1)) continue;
    let pipeline = sharp(src).resize(opts.pdfImageMaxPx, opts.pdfImageMaxPx, { fit: 'inside', withoutEnlargement: true });
    pipeline = cs === 'DeviceGray' ? pipeline.toColourspace('b-w') : pipeline.toColourspace('srgb');
    const out = await pipeline.jpeg({ quality: opts.pdfJpegQuality, mozjpeg: true }).toBuffer({ resolveWithObject: true });
    const channels = cs === 'DeviceGray' ? 1 : 3;
    if (out.info.channels !== channels || out.data.length >= src.length * 0.9) continue;
    const dict = d.clone(doc.context);
    dict.set(PDFName.of('Width'), PDFNumber.of(out.info.width));
    dict.set(PDFName.of('Height'), PDFNumber.of(out.info.height));
    dict.set(PDFName.of('Length'), PDFNumber.of(out.data.length));
    doc.context.assign(ref, PDFRawStream.of(dict, new Uint8Array(out.data)));
    n++;
  }
  return n;
}

async function pageCount(buf: Buffer): Promise<number> {
  return (await PDFDocument.load(buf, { ignoreEncryption: true, updateMetadata: false })).getPageCount();
}

async function optimizePdf(input: Buffer, opts: DocOptions): Promise<Optimized> {
  const original = await PDFDocument.load(input, { ignoreEncryption: true, updateMetadata: false });
  if (pdfIsProtected(original)) return same(input, 'pdf signé ou chiffré');
  const pages = original.getPageCount();
  let stage = input;
  let shrunk = 0;
  try {
    shrunk = await shrinkPdfImages(original, opts);
    if (shrunk > 0) stage = Buffer.from(await original.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false }));
  } catch (err) {
    logger.warn({ err }, 'PDF : réduction des images impossible, passage qpdf seul');
    stage = input;
  }
  const dir = await mkdtemp(path.join(tmpdir(), 'wisal-pdf-'));
  try {
    const src = path.join(dir, 'source.pdf');
    const out = path.join(dir, 'sortie.pdf');
    await writeFile(src, stage);
    try {
      await run(
        QPDF,
        ['--object-streams=generate', '--compress-streams=y', '--recompress-flate', '--compression-level=9', '--remove-unreferenced-resources=yes', '--linearize', '--warning-exit-0', src, out],
        { timeout: 60_000, maxBuffer: 4 * 1024 * 1024 },
      );
      await run(QPDF, ['--check', '--warning-exit-0', out], { timeout: 60_000, maxBuffer: 16 * 1024 * 1024 });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') logger.warn('qpdf absent : PDF enregistré sans optimisation');
      else logger.warn({ err }, 'qpdf : optimisation refusée, original conservé');
      return same(input, 'qpdf indisponible ou refus');
    }
    const data = await readFile(out);
    if ((await pageCount(data)) !== pages) return same(input, 'nombre de pages différent');
    if (data.length >= input.length * 0.98) return same(input, 'gain insuffisant');
    return { data, encoding: 'identity', changed: true, note: shrunk ? `qpdf + ${shrunk} image(s) réduite(s)` : 'qpdf' };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
