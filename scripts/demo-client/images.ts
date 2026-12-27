/**
 * Couverture d'un article d'exemple, générée localement (sharp) : dessin original de `dessins.ts`, un par catégorie d'actualité.
 * Aucune photo ni image d'un autre site. Une fiche d'exemple (annonce, produit, professionnel, laboratoire) n'a pas d'image : le site
 * écrit « Photo à venir » (27/12/2026).
 */
import sharp from 'sharp';
import { THEMES } from './dessins.js';

const FONDS = ['#F5EFE8', '#EEF2F1', '#EDEFF2', '#E6F6F5', '#FDF3EC'];
const [L, H] = [1600, 900];

/** PNG prêt pour le pipeline d'images de l'API (réencodé en WebP à l'enregistrement). */
export async function couverture(seed: number, theme: string): Promise<Buffer> {
  // Dessin centré dans son repère 600 × 450 ; le sol continue sur toute la largeur
  const sol = `<rect x="-600" y="352" width="1800" height="400" fill="#02315F" opacity=".07"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${L}" height="${H}"><rect width="${L}" height="${H}" fill="${FONDS[seed % FONDS.length]}"/><svg width="${L}" height="${H}" viewBox="0 0 600 450" overflow="visible">${sol}${THEMES[theme] ?? THEMES['actualites']!}</svg></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}
