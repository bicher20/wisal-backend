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
  constructor(message: string) {
    super(message);
    this.name = 'ErreurFournisseur';
  }
}

/** Erreur réseau ou délai dépassé, traduite sans détail technique (ni URL ni clé). */
export function erreurReseau(err: unknown, signal: AbortSignal): ErreurFournisseur {
  if (err instanceof ErreurFournisseur) return err;
  if (signal.aborted) return new ErreurFournisseur('Délai dépassé : le fournisseur n’a pas répondu à temps.');
  return new ErreurFournisseur('Fournisseur injoignable.');
}

/** Image base64 (avec ou sans préfixe data:) → octets. */
export function depuisBase64(s: string): Buffer {
  return Buffer.from(s.replace(/^data:[^,]*,/, ''), 'base64');
}
