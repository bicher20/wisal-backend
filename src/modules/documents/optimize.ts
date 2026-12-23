import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { brotliCompress, brotliDecompress, constants as zc } from 'node:zlib';
import sharp from 'sharp';
import { AppError } from '../../shared/utils/AppError.js';
import { AttenteDepassee, MEMOIRE_MO, poidsImage, traiterImage, travauxLourds } from '../../shared/utils/file-attente.js';
import { logger } from '../../shared/utils/logger.js';
import { lirePng, nettoyerJpeg, stripWebpMetadata } from '../../shared/utils/metadonnees-image.js';
import { lancerBorne, MARQUE_MEMOIRE, ProcessusArrete } from '../../shared/utils/processus-borne.js';

const brotli = promisify(brotliCompress);
const unbrotli = promisify(brotliDecompress);
const QPDF = process.env.QPDF_PATH || 'qpdf';

/**
 * Optimisation des documents à l'enregistrement (stockage léger, docs/rubriques/stockage.md) :
 * - PDF : photos internes trop grandes réduites (JPEG), puis qpdf (flux d'objets, recompression Flate maximale, ressources
 *   inutilisées retirées, linéarisation pour l'affichage page par page). PDF chiffré ou signé : jamais modifié (une
 *   signature électronique serait invalidée). Contrôles : qpdf --check, même nombre de pages, sinon l'original est gardé.
 *   Lecture et recompression dans des processus séparés, bornés en mémoire et en temps (A11-1).
 * - Photos et scans JPEG : orientation appliquée, métadonnées retirées (position GPS, appareil), réduits au maximum utile.
 * - PNG : métadonnées retirées, recompression sans perte. WebP : EXIF et XMP retirés sans réencodage. Word/Excel : inchangés.
 * - Empreintes 3D STL/PLY : compression Brotli sans perte au stockage, décompressées au téléchargement.
 * Le résultat n'est gardé que s'il est plus léger (ou s'il retire une position GPS). Images : EXIF et XMP sont retirés même
 * si le traitement échoue, est désactivé ou si le serveur est occupé ; si c'est impossible, le fichier est refusé.
 */
export type DocOptions = { compressPdf: boolean; pdfImageMaxPx: number; pdfJpegQuality: number; optimizeImages: boolean; compress3d: boolean };
export type Encoding = 'identity' | 'br';
export type Optimized = { data: Buffer; encoding: Encoding; changed: boolean; note: string };

const same = (data: Buffer, note: string): Optimized => ({ data, encoding: 'identity', changed: false, note });

type ExtImage = 'jpg' | 'png' | 'webp';
const estImage = (ext: string): ext is ExtImage => ext === 'jpg' || ext === 'png' || ext === 'webp';
/** Attente maximale d'une image ou d'une empreinte : ensuite, elle est enregistrée sans être allégée. */
const ATTENTE_MS = 20_000;

/** @throws AppError si une image ne peut pas être débarrassée de ses métadonnées. */
export async function optimizeDocument(input: Buffer, ext: string, opts: DocOptions): Promise<Optimized> {
  if (estImage(ext)) return optimiserImage(input, ext, opts);
  try {
    if (ext === 'pdf') return opts.compressPdf ? await optimizePdf(input, opts) : same(input, 'désactivé');
    if (ext === 'stl' || ext === 'ply') return opts.compress3d ? await travauxLourds.executer(() => compress3d(input), MEMOIRE_MO.image, ATTENTE_MS) : same(input, 'désactivé');
    return same(input, 'format déjà compressé');
  } catch (err) {
    // Jamais de perte : en cas d'échec de l'optimisation, l'original est enregistré tel quel
    logger.warn({ err, ext }, 'Optimisation du document impossible : original conservé');
    return same(input, 'échec');
  }
}

/** Image sans EXIF ni XMP, obtenue sans la décoder ; null si la structure du fichier est illisible. */
const sansMetadonnees = (input: Buffer, ext: ExtImage): Buffer | null =>
  ext === 'jpg' ? nettoyerJpeg(input) : ext === 'png' ? (lirePng(input)?.propre ?? null) : (stripWebpMetadata(input, ['EXIF', 'XMP ']) ?? input);

async function optimiserImage(input: Buffer, ext: ExtImage, opts: DocOptions): Promise<Optimized> {
  let note = 'désactivé';
  if (opts.optimizeImages) {
    try {
      const t = await sharp(input).metadata();
      const r = await traiterImage(poidsImage(t.width ?? 0, t.height ?? 0), () => optimizeDocImage(input, ext, opts), ATTENTE_MS);
      if (r.changed) return r; // réencodée ou déjà nettoyée
      note = r.note;
    } catch (err) {
      logger.warn({ err, ext }, 'Optimisation de l’image impossible : métadonnées retirées sans la décoder');
      note = 'échec';
    }
  }
  const propre = sansMetadonnees(input, ext);
  if (!propre) throw AppError.badRequest('UNREADABLE_IMAGE', 'Image illisible ou incomplète. Ouvrez-la sur votre appareil, enregistrez-la de nouveau, puis renvoyez-la.');
  return propre.equals(input) ? same(input, note) : { data: propre, encoding: 'identity', changed: true, note: 'métadonnées retirées' };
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

/**
 * PNG et WebP : mêmes pixels, sans position GPS ni appareil. Les blocs de métadonnées sont retirés sans réencodage. Seule
 * exception : une orientation notée dans l'EXIF est appliquée (sans perte), sinon l'image s'afficherait couchée.
 */
async function optimiserSansPerte(input: Buffer, ext: 'png' | 'webp'): Promise<Optimized> {
  const garder = (data: Buffer): Optimized => ({ data, encoding: 'identity', changed: true, note: 'métadonnées retirées' });
  const meta = await sharp(input, { limitInputPixels: 80_000_000 })
    .metadata()
    .catch(() => null);
  if ((meta?.orientation ?? 1) > 1 && (meta?.pages ?? 1) === 1) {
    const droite = sharp(input, { limitInputPixels: 80_000_000, failOn: 'error' }).rotate().keepIccProfile();
    return garder(await (ext === 'png' ? droite.png({ compressionLevel: 9, adaptiveFiltering: true }) : droite.webp({ lossless: true })).toBuffer());
  }
  if (ext === 'webp') {
    // Profil de couleur (ICCP) gardé : le retirer changerait les teintes affichées
    const data = stripWebpMetadata(input, ['EXIF', 'XMP ']);
    return data ? garder(data) : same(input, 'format déjà compressé');
  }
  const png = lirePng(input);
  if (!png) return same(input, 'png illisible');
  // 16 bits, profil de couleur ou animation : sharp changerait les pixels, seules les métadonnées partent
  if (png.bits <= 8 && !['iCCP', 'cICP', 'acTL'].some((b) => png.blocs.has(b))) {
    // Pas d'option `effort` : elle réduit l'image à 256 couleurs (A11-6)
    const data = await sharp(png.propre, { limitInputPixels: 80_000_000, failOn: 'error' }).png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer();
    if (data.length < png.propre.length) return { data, encoding: 'identity', changed: true, note: 'png sans perte' };
  }
  return png.retire ? garder(png.propre) : same(input, 'déjà optimal');
}

async function optimizeDocImage(input: Buffer, ext: ExtImage, opts: DocOptions): Promise<Optimized> {
  if (ext !== 'jpg') return optimiserSansPerte(input, ext);
  const img = sharp(input, { limitInputPixels: 80_000_000, failOn: 'error' });
  // Structure illisible mais image décodable : réencodée, donc sans métadonnées
  const exif = !nettoyerJpeg(input)?.equals(input);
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
 * Bornes du traitement d'un PDF, toutes étapes comprises. Un PDF à la fois (budget commun MEMOIRE_MO) ; file occupée trop
 * longtemps : l'original est enregistré sans attendre davantage.
 */
export const PDF_BORNES = { memoireMaxMo: 300, delaiMs: 60_000, attenteMaxMs: ATTENTE_MS };

/** Script enfant : compilé en production, source TypeScript en développement et en test (types ignorés par Node). */
const enTs = import.meta.url.endsWith('.ts');
const ENFANT = fileURLToPath(new URL(enTs ? './pdf.enfant.ts' : './pdf.enfant.js', import.meta.url));
const ARGS_NODE = ['--no-warnings', '--max-old-space-size=256', ...(enTs && !process.features.typescript ? ['--experimental-strip-types'] : [])];

type Analyse = { protege: boolean; pages: number; reduites: number; erreurReduction?: string };

async function optimizePdf(input: Buffer, opts: DocOptions, bornes: typeof PDF_BORNES = PDF_BORNES): Promise<Optimized> {
  try {
    return await travauxLourds.executer(() => traiterPdf(input, opts, bornes), MEMOIRE_MO.pdf, bornes.attenteMaxMs);
  } catch (err) {
    if (err instanceof ProcessusArrete) {
      logger.warn({ motif: err.motif, picMo: Math.round(err.picMo), octets: input.length }, 'PDF : traitement coupé, original conservé');
      return same(input, `traitement coupé (${err.motif})`);
    }
    if (err instanceof AttenteDepassee) {
      logger.warn({ octets: input.length }, 'PDF : file occupée, original conservé');
      return same(input, 'file occupée');
    }
    throw err;
  }
}

async function traiterPdf(input: Buffer, opts: DocOptions, { memoireMaxMo, delaiMs }: typeof PDF_BORNES): Promise<Optimized> {
  const fin = Date.now() + delaiMs;
  // Le délai couvre l'ensemble des étapes : chaque processus reçoit seulement le temps qui reste
  const lancer = (cmd: string, args: string[]) => lancerBorne(cmd, args, { memoireMaxMo, delaiMs: Math.max(1, fin - Date.now()) });
  const dir = await mkdtemp(path.join(tmpdir(), 'wisal-pdf-'));
  try {
    const src = path.join(dir, 'source.pdf');
    const reduit = path.join(dir, 'reduit.pdf');
    const out = path.join(dir, 'sortie.pdf');
    await writeFile(src, input);
    const optsEnfant = JSON.stringify({ pdfImageMaxPx: opts.pdfImageMaxPx, pdfJpegQuality: opts.pdfJpegQuality, memoireMaxMo, marque: MARQUE_MEMOIRE });
    const analyse = JSON.parse((await lancer(process.execPath, [...ARGS_NODE, ENFANT, src, reduit, optsEnfant])).stdout) as Analyse;
    if (analyse.protege) return same(input, 'pdf signé ou chiffré');
    if (analyse.erreurReduction) logger.warn({ err: analyse.erreurReduction }, 'PDF : réduction des images impossible, passage qpdf seul');
    let pages: number;
    try {
      await lancer(QPDF, ['--object-streams=generate', '--compress-streams=y', '--recompress-flate', '--compression-level=9', '--remove-unreferenced-resources=yes', '--linearize', '--warning-exit-0', analyse.reduites ? reduit : src, out]);
      await lancer(QPDF, ['--check', '--warning-exit-0', out]);
      pages = Number((await lancer(QPDF, ['--show-npages', out])).stdout.trim());
    } catch (err) {
      if (err instanceof ProcessusArrete) throw err;
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') logger.warn('qpdf absent : PDF enregistré sans optimisation');
      else logger.warn({ err }, 'qpdf : optimisation refusée, original conservé');
      return same(input, 'qpdf indisponible ou refus');
    }
    if (pages !== analyse.pages) return same(input, 'nombre de pages différent');
    if ((await stat(out)).size >= input.length * 0.98) return same(input, 'gain insuffisant');
    return { data: await readFile(out), encoding: 'identity', changed: true, note: analyse.reduites ? `qpdf + ${analyse.reduites} image(s) réduite(s)` : 'qpdf' };
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
