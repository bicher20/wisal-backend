/** Attente trop longue dans une file en mémoire : à l'appelant de choisir (garder l'original, répondre 503…). */
export class AttenteDepassee extends Error {
  constructor() {
    super('File de traitement occupée');
    this.name = 'AttenteDepassee';
  }
}

/**
 * File en mémoire : au plus `places` traitements en même temps dans ce processus, les suivants attendent leur tour dans
 * l'ordre d'arrivée. Ne jamais appeler `executer` depuis un traitement de la même file (blocage).
 */
export class FileAttente {
  private actifs = 0;
  private readonly attente: (() => void)[] = [];
  constructor(
    private readonly places: number,
    private readonly attenteMaxMs?: number,
  ) {}

  async executer<T>(traitement: () => Promise<T>): Promise<T> {
    await this.prendre();
    try {
      return await traitement();
    } finally {
      // La place passe directement au suivant ; elle n'est rendue que si personne n'attend
      const suivant = this.attente.shift();
      if (suivant) suivant();
      else this.actifs--;
    }
  }

  private prendre(): Promise<void> {
    if (this.actifs < this.places) {
      this.actifs++;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      let minuterie: NodeJS.Timeout | undefined;
      const tour = () => {
        clearTimeout(minuterie);
        resolve();
      };
      this.attente.push(tour);
      if (this.attenteMaxMs !== undefined)
        minuterie = setTimeout(() => {
          this.attente.splice(this.attente.indexOf(tour), 1);
          reject(new AttenteDepassee());
        }, this.attenteMaxMs);
    });
  }
}

/** Photos et scans décodés en même temps par ce processus (A11-10) : dix photos de 48 Mpx ensemble prenaient 468 Mo. */
export const fileImages = new FileAttente(2);
/** Une seule conversion vidéo à la fois : ffmpeg prend jusqu'à 300 Mo sur une source 4K. */
export const fileVideos = new FileAttente(1);
