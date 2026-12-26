import { AppError } from './AppError.js';

/** Attente trop longue dans une file en mémoire : à l'appelant de choisir (garder l'original, répondre 503…). */
export class AttenteDepassee extends Error {
  constructor() {
    super('File de traitement occupée');
    this.name = 'AttenteDepassee';
  }
}

/**
 * File en mémoire de ce processus : la somme des poids en cours ne dépasse jamais `capacite`, les suivants attendent leur
 * tour dans l'ordre d'arrivée. Ne jamais appeler `executer` depuis un traitement de la même file (blocage).
 */
export class FileAttente {
  private occupe = 0;
  private readonly attente: { poids: number; tour: () => void }[] = [];
  constructor(
    private readonly capacite: number,
    private readonly attenteMaxMs?: number,
  ) {}

  async executer<T>(traitement: () => Promise<T>, poids = 1, attenteMaxMs = this.attenteMaxMs): Promise<T> {
    // Un poids supérieur à la capacité attendrait sans fin : il passe seul
    const p = Math.min(poids, this.capacite);
    await this.prendre(p, attenteMaxMs);
    try {
      return await traitement();
    } finally {
      this.occupe -= p;
      this.avancer();
    }
  }

  private avancer() {
    for (let t = this.attente[0]; t && this.occupe + t.poids <= this.capacite; t = this.attente[0]) {
      this.attente.shift();
      this.occupe += t.poids;
      t.tour();
    }
  }

  private prendre(poids: number, attenteMaxMs: number | undefined): Promise<void> {
    if (!this.attente.length && this.occupe + poids <= this.capacite) {
      this.occupe += poids;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      let minuterie: NodeJS.Timeout | undefined;
      const place = {
        poids,
        tour: () => {
          clearTimeout(minuterie);
          resolve();
        },
      };
      this.attente.push(place);
      if (attenteMaxMs !== undefined)
        minuterie = setTimeout(() => {
          this.attente.splice(this.attente.indexOf(place), 1);
          reject(new AttenteDepassee());
          this.avancer(); // un travail plus léger, derrière celui qui abandonne, peut tenir
        }, attenteMaxMs);
    });
  }
}

/**
 * Partage de la mémoire du conteneur de l'API (1 Go, `/tmp` compris : il est en mémoire), en Mo. Mesures du 23/12/2026 :
 * API au repos 214 ; photo jusqu'à 59 Mpx : 110 au plus ; ffmpeg sur une source 4K, deux fils : 196.
 * - `pdf` : processus borné à 300, fichier reçu 25, copies de travail dans /tmp 75 ;
 * - `video` : ffmpeg borné à 250, fichier reçu 80, sa copie dans /tmp 80, résultat 22, affiche 3 ;
 * - `envois` : fichiers reçus dont la réponse n'est pas encore partie (middlewares/reception.ts, 26/12/2026) ;
 * - `reserve` : variations, mémoire libérée mais pas encore rendue au système.
 * 214 + 114 + 440 + 240 = 1008 : un PDF ou une vidéo à la fois, ou deux images. Conteneur agrandi : augmenter `travaux` ou `envois` d'autant.
 */
export const MEMOIRE_MO = { conteneur: 1024, api: 214, reserve: 114, travaux: 440, envois: 240, pdf: 400, video: 435, image: 120 } as const;

/** Poids d'une image : au-delà de 100 Mo décodés, l'image entière est comptée en plus. */
export function poidsImage(largeur: number, hauteur: number): number {
  const decodee = (largeur * hauteur * 4) / 1024 / 1024;
  return Math.round(MEMOIRE_MO.image + (decodee > 100 ? decodee : 0));
}

/** File commune à tous les travaux lourds de ce processus : PDF, vidéos, images, empreintes 3D. */
export const travauxLourds = new FileAttente(MEMOIRE_MO.travaux);
/** Attente maximale d'une photo ou d'une vidéo envoyée : au-delà, 503 et le fichier reçu est libéré. */
export const ATTENTE_ENVOI_MS = 90_000;
/** Trop de fichiers en cours : l'envoi peut être refait tel quel. */
export const serveurOccupe = () => new AppError(503, 'SERVICE_BUSY', 'Beaucoup de fichiers sont en cours de traitement. Réessayez dans une minute.');

/** Deux images au plus en même temps (A11-10), dans le budget commun. */
const placesImages = new FileAttente(2);
export const traiterImage = <T>(poids: number, traitement: () => Promise<T>, attenteMaxMs = ATTENTE_ENVOI_MS): Promise<T> =>
  placesImages.executer(() => travauxLourds.executer(traitement, poids, attenteMaxMs), 1, attenteMaxMs);
