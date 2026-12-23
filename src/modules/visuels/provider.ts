/**
 * Génération d'images indépendante du fournisseur (docs/produit ARCHITECTURE_MEDIA, lot L-MEDIA).
 * Le module ne connaît que cette interface : changer de fournisseur = une variable d'environnement (VISUELS_FOURNISSEUR).
 */
export const FORMATS = ['16:9', '4:3', '1:1', '9:16'] as const;
export type FormatVisuel = (typeof FORMATS)[number];
export const FOURNISSEURS = ['factice', 'sdcpp', 'openai'] as const;
export type FournisseurId = (typeof FOURNISSEURS)[number];

/** Rapport largeur / hauteur de chaque format. */
export const RATIOS: Record<FormatVisuel, number> = { '16:9': 16 / 9, '4:3': 4 / 3, '1:1': 1, '9:16': 9 / 16 };

export type Taille = { largeur: number; hauteur: number };

export type DemandeGeneration = {
  /** Construit à partir d'un modèle de prompt versionné ; jamais de donnée personnelle. */
  prompt: string;
  negatif: string;
  format: FormatVisuel;
  variantes: number;
  /** Reproductibilité quand le fournisseur la permet. */
  graine: number;
  /** Délai maximal de l'appel. */
  signal: AbortSignal;
};

export type ResultatGeneration = { fichiers: Buffer[]; modele: string; parametres: Record<string, unknown> };

export interface ImageGenerationProvider {
  readonly id: FournisseurId;
  /** Taille demandée au fournisseur pour un format. */
  taille(format: FormatVisuel): Taille;
  /** true : l'image reçue doit avoir exactement cette taille ; false : seule l'orientation est contrôlée (le fournisseur arrondit). */
  readonly tailleExacte: boolean;
  /** Raison d'indisponibilité (configuration absente), ou null si le fournisseur peut être appelé. */
  indisponible(): string | null;
  generer(demande: DemandeGeneration): Promise<ResultatGeneration>;
}

/**
 * Échec d'un appel au fournisseur. Le message est montré à l'équipe dans le motif de l'échec :
 * il ne contient jamais de clé, d'en-tête ni de corps de réponse brut.
 */
export class ErreurFournisseur extends Error {
  /**
   * `imagesFacturees` : images peut-être facturées par cet essai (A11-2). Une réponse reçue, un délai dépassé ou une coupure
   * comptent ; un refus HTTP ou une connexion jamais établie ne comptent pas. Absent : toutes les images demandées.
   */
  constructor(
    message: string,
    readonly imagesFacturees?: number,
  ) {
    super(message);
    this.name = 'ErreurFournisseur';
  }
}

/** Erreurs qui prouvent que la demande n'est jamais partie. */
const JAMAIS_ENVOYEE = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT']);

/**
 * Erreur réseau ou délai dépassé, traduite sans détail technique (ni URL ni clé). `recues` : images déjà obtenues pendant cet
 * essai ; `enCours` : images de l'appel interrompu, comptées sauf si la demande n'est jamais partie.
 */
export function erreurReseau(err: unknown, signal: AbortSignal, recues: number, enCours: number): ErreurFournisseur {
  if (err instanceof ErreurFournisseur) return err;
  const code = (err as { cause?: { code?: string } }).cause?.code;
  if (signal.aborted) return new ErreurFournisseur('Délai dépassé : le fournisseur n’a pas répondu à temps.', recues + enCours);
  return new ErreurFournisseur('Fournisseur injoignable.', recues + (code && JAMAIS_ENVOYEE.has(code) ? 0 : enCours));
}

/** Image base64 (avec ou sans préfixe data:) → octets. */
export function depuisBase64(s: string): Buffer {
  return Buffer.from(s.replace(/^data:[^,]*,/, ''), 'base64');
}
