/**
 * Modèles de prompt versionnés (guide visuel des images Wisal, ARCHITECTURE_MEDIA § 4).
 * L'équipe choisit un modèle et peut ajouter de courtes précisions ; elle ne saisit jamais un prompt libre.
 * Changer le texte d'un modèle = incrémenter sa version (elle est consignée avec chaque génération et chaque média).
 * Prompts en anglais : langue la mieux comprise par les modèles d'images. Aucun terme interdit dans la partie positive
 * (test unitaire) ; les interdits du guide sont dans le prompt négatif.
 */
export type ModelePrompt = { id: string; version: number; libelle: string; usage: string; sujet: string };

export const STYLE_COMMUN =
  'editorial realistic photograph, eye level, normal lens equivalent 35 to 50 mm, soft natural side light around 4500 K, ' +
  'white dominant, light walls, natural light wood, navy blue textiles (#02315F) and teal details (#067C77) in the decor, ' +
  'no color filter, lived-in space, 30 percent calm empty area on one side for text';

export const NEGATIF_COMMUN =
  'faces of patients, person facing the camera, clinical image, anatomy, blood, x-ray, logos, brand names, equipment brands, ' +
  'readable text, invented screen text, watermark, waxy skin, perfect symmetry, golden light, exaggerated background blur, ' +
  'deformed hands, extra fingers, floating instruments, incoherent instruments, cold studio lighting, empty sterile room';

export const MODELES_PROMPT: readonly ModelePrompt[] = [
  {
    id: 'salle-soins',
    version: 1,
    libelle: 'Salle de soins moderne',
    usage: 'Accueil, bandeaux',
    sujet: 'modern dental treatment room, plausible dental chair with spittoon, operating light and practitioner tray, instruments neatly placed on a tray, an open folder on the counter, a lab coat on a chair',
  },
  { id: 'accueil', version: 1, libelle: 'Accueil du cabinet', usage: 'Rubriques', sujet: 'bright reception area of a dental practice, welcome desk, a few waiting chairs, green plants, an open appointment book' },
  { id: 'bureau', version: 1, libelle: 'Bureau du praticien', usage: 'Rubriques, guides', sujet: 'practitioner office in a dental practice, wooden desk with an open folder and a laptop seen from the side, bookshelf, window' },
  {
    id: 'salle-formation',
    version: 1,
    libelle: 'Salle de formation',
    usage: 'Academy, actualités',
    sujet: 'training room for dental professionals, rows of tables, a presenter seen from behind, participants seen from behind or blurred',
  },
  {
    id: 'laboratoire',
    version: 1,
    libelle: 'Laboratoire de prothèse',
    usage: 'Lab, guides',
    sujet: 'dental prosthesis laboratory workbench, technician hands wearing gloves working on a plaster dental model, tools neatly arranged',
  },
  { id: 'mains-gantees', version: 1, libelle: 'Mains gantées et plateau', usage: 'Vignettes, guides', sujet: 'close-up of a dental professional gloved hands preparing instruments on a tray, no face visible' },
  { id: 'equipe-de-dos', version: 1, libelle: 'Équipe de dos', usage: 'Espace professionnel', sujet: 'dental team seen from behind walking in a bright corridor of a practice, slightly blurred' },
  {
    id: 'concept-cabinet',
    version: 1,
    libelle: 'Concept de cabinet',
    usage: 'Concepts, aménagement',
    sujet: 'concept of a future dental practice interior, open space with reception and one treatment room visible through glass, architectural editorial view',
  },
];

export const MODELE_IDS = MODELES_PROMPT.map((m) => m.id) as [string, ...string[]];

export function modelePrompt(id: string): ModelePrompt | undefined {
  return MODELES_PROMPT.find((m) => m.id === id);
}

/** Prompt final : sujet du modèle, style commun, puis précisions éventuelles de l'équipe. */
export function construirePrompt(m: ModelePrompt, precisions?: string): string {
  const p = precisions?.trim();
  return `${m.sujet}, ${STYLE_COMMUN}${p ? `, ${p}` : ''}`;
}

/** Minuscules sans accents, ponctuation réduite à des espaces (sauf « / » et « - », gardés pour « avant/après »). */
export function normaliser(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9/-]+/g, ' ')
    .trim();
}

const echapper = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Premier terme interdit trouvé (mot entier, pluriel compris), ou null. « marque » ne bloque pas « remarquable ». */
export function termeInterdit(texte: string, termes: readonly string[]): string | null {
  const t = ` ${normaliser(texte)} `;
  for (const terme of termes) {
    const n = normaliser(terme);
    if (!n) continue;
    if (new RegExp(`(^|[^a-z0-9])${echapper(n)}(s|es)?([^a-z0-9]|$)`).test(t)) return terme;
  }
  return null;
}
