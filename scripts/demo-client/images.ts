/**
 * Illustrations des données d'exemple, générées localement (sharp) : dessins originaux de `dessins.ts`, un par type de contenu.
 * Aucune photo ni image d'un autre site. Pas de tampon « EXEMPLE » dans l'image (choix de Marouane, 20/12/2026) : le site marque déjà
 * chaque contenu d'exemple d'un badge « Exemple », et un tampon incrusté doublait ce marquage et gênait le bouton favori des cartes.
 */
import sharp from 'sharp';
import { CHANTIERS, dessinFourniture, LIEUX, MATERIEL, PROTHESES, THEMES } from './dessins.js';

/** `label` : famille du catalogue (« materiel »), nom du produit (« fourniture »), catégorie de l'article (« theme »), nom du laboratoire (« logo »). */
export type IllustrationKind = 'lieu' | 'chantier' | 'materiel' | 'fourniture' | 'theme' | 'prothese' | 'logo';

const FONDS = ['#F5EFE8', '#EEF2F1', '#EDEFF2', '#E6F6F5', '#FDF3EC'];
const TAILLES: Partial<Record<IllustrationKind, [number, number]>> = { theme: [1600, 900], logo: [900, 900] };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const initiales = (nom: string) => esc(nom.split(/\s+/).filter((x) => /^[A-Za-zÀ-ÿ]/.test(x) && x.length > 2).slice(0, 2).map((x) => x[0]!.toUpperCase()).join(''));

function dessin(kind: IllustrationKind, seed: number, label: string): string {
  switch (kind) {
    case 'lieu':
      return LIEUX[seed % LIEUX.length]!;
    case 'chantier':
      return CHANTIERS[seed % CHANTIERS.length]!;
    case 'prothese':
      return PROTHESES[seed % PROTHESES.length]!;
    case 'materiel':
      // Sous-famille (« radiologie-panoramique ») : dessin de sa famille
      return MATERIEL[Object.keys(MATERIEL).find((k) => label === k || label.startsWith(`${k}-`)) ?? 'autre']!;
    case 'fourniture':
      return dessinFourniture(label);
    case 'theme':
      return THEMES[label] ?? THEMES['actualites']!;
    case 'logo':
      return `<rect x="150" y="75" width="300" height="300" rx="40" fill="${seed % 2 ? '#067C77' : '#02315F'}"/><text x="300" y="262" font-family="DejaVu Sans, Arial, sans-serif" font-size="110" font-weight="700" fill="#FFFFFF" text-anchor="middle">${initiales(label)}</text>`;
  }
}

/** PNG prêt pour le pipeline d'images de l'API (réencodé en WebP à l'enregistrement). */
export async function illustration(kind: IllustrationKind, seed: number, label = ''): Promise<Buffer> {
  const [w, h] = TAILLES[kind] ?? [1200, 900];
  // Dessin centré dans son repère 600 × 450 ; le sol continue sur toute la largeur
  const sol = kind === 'logo' ? '' : `<rect x="-600" y="352" width="1800" height="400" fill="#02315F" opacity=".07"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="${FONDS[seed % FONDS.length]}"/><svg width="${w}" height="${h}" viewBox="0 0 600 450" overflow="visible">${sol}${dessin(kind, seed, label)}</svg></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}
