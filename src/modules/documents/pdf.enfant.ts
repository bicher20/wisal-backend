/**
 * Lecture d'un PDF reçu, dans un processus séparé de l'API (A11-1) : pdf-lib décompresse les flux sans limite, un fichier
 * de 500 Ko peut occuper plus d'un gigaoctet et bloquer le processus plusieurs secondes.
 * Lancé par optimize.ts : `node pdf.enfant.js <source> <sortie> <options JSON>`. Répond en JSON sur la sortie standard.
 * Fichier autonome : aucun import de l'application (ni base, ni configuration, ni secret).
 *
 * Un fil séparé mesure la mémoire réelle toutes les 25 ms et coupe le processus au-delà de la limite, même pendant une
 * décompression qui bloque le fil principal ; le processus parent surveille aussi, de l'extérieur.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';
import type { PDFDict as Dict, PDFDocument as Doc } from 'pdf-lib';

type Options = { pdfImageMaxPx: number; pdfJpegQuality: number; memoireMaxMo: number; marque: string };
const [source, sortie, json] = process.argv.slice(2) as [string, string, string];
const opts = JSON.parse(json) as Options;

const garde = new Worker(
  `const { workerData: w } = require('node:worker_threads');
   setInterval(() => {
     const rss = process.memoryUsage.rss();
     if (rss < w.max) return;
     require('node:fs').writeSync(2, w.marque + ' ' + Math.round(rss / 1048576));
     process.kill(process.pid, 'SIGKILL');
   }, 25);`,
  { eval: true, workerData: { max: opts.memoireMaxMo * 1024 * 1024, marque: opts.marque } },
);
await new Promise((ok) => garde.once('online', ok));
garde.unref();

const { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream } = await import('pdf-lib');

const nameOf = (d: Dict, key: string) => {
  const v = d.get(PDFName.of(key));
  return v instanceof PDFName ? v.decodeText() : undefined;
};

/**
 * PDF chiffré ou signé électroniquement : à laisser intact. Contrôle sur tous les objets analysés par pdf-lib, y compris ceux
 * rangés dans des flux d'objets compressés et ceux écrits directement dans un autre objet (signature décrite dans le
 * formulaire, sans objet séparé) : dictionnaire ou champ de signature, plage d'octets signée, ou formulaire qui annonce des
 * signatures (`SigFlags`, bit 1).
 */
function pdfIsProtected(doc: Doc): boolean {
  if (doc.isEncrypted) return true;
  const aVoir: unknown[] = doc.context.enumerateIndirectObjects().map(([, obj]) => obj);
  while (aVoir.length) {
    const obj = aVoir.pop();
    if (obj instanceof PDFArray) {
      for (const x of obj.asArray()) aVoir.push(x);
      continue;
    }
    const d = obj instanceof PDFDict ? obj : obj instanceof PDFRawStream ? obj.dict : null;
    if (!d) continue;
    if (d.get(PDFName.of('ByteRange')) || nameOf(d, 'FT') === 'Sig' || nameOf(d, 'Type') === 'Sig' || nameOf(d, 'Type') === 'DocTimeStamp') return true;
    const drapeaux = d.get(PDFName.of('SigFlags'));
    if (drapeaux instanceof PDFNumber && (drapeaux.asNumber() & 1) === 1) return true;
    for (const [, v] of d.entries()) if (v instanceof PDFDict || v instanceof PDFArray) aVoir.push(v);
  }
  return false;
}

/** Réduit les photos JPEG trop grandes d'un PDF (ex. photo d'identité de 4000 px dans un CV). Renvoie le nombre d'images réduites. */
async function shrinkPdfImages(doc: Doc): Promise<number> {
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
    const { default: sharp } = await import('sharp');
    sharp.cache(false);
    sharp.concurrency(1);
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

const doc = await PDFDocument.load(await readFile(source), { ignoreEncryption: true, updateMetadata: false });
const protege = pdfIsProtected(doc);
const pages = protege ? 0 : doc.getPageCount();
let reduites = 0;
let erreurReduction: string | undefined;
if (!protege) {
  try {
    reduites = await shrinkPdfImages(doc);
    if (reduites > 0) await writeFile(sortie, await doc.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false }));
  } catch (err) {
    reduites = 0;
    erreurReduction = err instanceof Error ? err.message : 'erreur';
  }
}
process.stdout.write(JSON.stringify({ protege, pages, reduites, erreurReduction }));
