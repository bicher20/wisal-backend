import type { Request } from 'express';
import type { StorageEngine } from 'multer';
import { ATTENTE_ENVOI_MS, AttenteDepassee, FileAttente, MEMOIRE_MO, serveurOccupe } from '../utils/file-attente.js';

/**
 * Fichiers reçus en mémoire, dans un budget commun à toute l'API. Avec `multer.memoryStorage()`, rien ne bornait le nombre d'envois reçus
 * ensemble : quarante documents de 24 Mo montaient l'API à 1,7 Go pour 1 Go permis, et le système l'arrêtait pour tout le monde
 * (e2e/pannes/pdf.mjs).
 *
 * Chaque envoi réserve la taille qu'il annonce avant d'être lu, et la rend une fois la réponse faite. Budget plein : il attend sans être lu
 * (le navigateur garde le fichier), puis 503 « réessayez ». Une seule réservation par envoi, pour tous ses fichiers : deux envois à moitié
 * reçus ne peuvent pas s'attendre l'un l'autre.
 */
const Mo = 1024 * 1024;
/** Plus gros envoi permis par nos routes : dix photos de 10 Mo, et l'habillage du formulaire. Retenu aussi quand la taille n'est pas annoncée. */
const ENVOI_MAX = 101 * Mo;

export const receptions = new FileAttente(MEMOIRE_MO.envois);

/** Mémoire d'un envoi, prise d'un bloc : pas de recopie à la fin de chaque fichier, qui la doublerait. */
type Bloc = { octets: Buffer; ecrits: number };

function reserver(req: Request, file: FileAttente, attenteMs: number): Promise<Bloc> {
  const annonce = Number(req.headers['content-length']);
  const taille = Math.min(Number.isSafeInteger(annonce) && annonce > 0 ? annonce : ENVOI_MAX, ENVOI_MAX);
  const res = req.res!;
  const finie = new Promise<void>((rendre) => {
    const terminer = res.end.bind(res) as (...a: unknown[]) => typeof res;
    res.end = ((...a: unknown[]) => {
      rendre();
      return terminer(...a);
    }) as typeof res.end;
    // Envoi abandonné en route : personne ne répondra. Une fois reçu en entier, le traitement continue et garde les fichiers jusqu'à sa réponse
    res.once('close', () => void (req.complete || rendre()));
  });
  return new Promise((donner, refuser) => {
    file
      .executer(() => {
        donner({ octets: Buffer.allocUnsafeSlow(taille), ecrits: 0 });
        return finie;
      }, taille / Mo, attenteMs)
      .catch((err: unknown) => refuser(err instanceof AttenteDepassee ? serveurOccupe() : err));
  });
}

/** À la place de `multer.memoryStorage()` : même résultat (`file.buffer`), dans le budget. */
export function memoireBornee(file: FileAttente = receptions, attenteMs = ATTENTE_ENVOI_MS): StorageEngine {
  const envois = new WeakMap<Request, { bloc: Promise<Bloc>; avant: Promise<unknown> }>();
  return {
    _handleFile(req, f, cb) {
      let envoi = envois.get(req);
      if (!envoi) envois.set(req, (envoi = { bloc: reserver(req, file, attenteMs), avant: Promise.resolve() }));
      const { bloc, avant } = envoi;
      const lire = async () => {
        // Les petits fichiers d'un même envoi arrivent ensemble : rangés l'un après l'autre dans le bloc
        await avant;
        const b = await bloc;
        const debut = b.ecrits;
        for await (const d of f.stream as AsyncIterable<Buffer>) {
          // Multer coupe chaque fichier à la limite de sa route : seulement si une route permet un jour plus que ENVOI_MAX
          if (b.ecrits + d.length > b.octets.length) throw new Error('Envoi plus gros que la mémoire réservée');
          b.ecrits += d.copy(b.octets, b.ecrits);
        }
        return { buffer: b.octets.subarray(debut, b.ecrits), size: b.ecrits - debut };
      };
      const lu = lire();
      envoi.avant = lu.catch(() => undefined);
      lu.then((info) => cb(null, info), cb);
    },
    _removeFile(_req, f, cb) {
      delete (f as Partial<Express.Multer.File>).buffer;
      cb(null);
    },
  };
}
