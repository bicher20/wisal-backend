/**
 * Illustrations des données d'exemple, générées localement (sharp) aux couleurs de la charte :
 * aplats sobres, aucun dégradé, aucune photo ni image d'un autre site. Chaque image porte la mention « EXEMPLE ».
 */
import sharp from 'sharp';

const BRAND = '#C2410C'; // terre cuite
const ACCENT = '#0F766E'; // vert
const ZINC = ['#F4F4F5', '#E4E4E7', '#D4D4D8', '#A1A1AA', '#52525B'];
const WALLS = ['#F5EFE8', '#EEF2F1', '#F4F1EC', '#EDEFF2'];

export type IllustrationKind = 'local' | 'objet' | 'logo' | 'couverture' | 'evenement' | 'chantier';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function badge(w: number) {
  return `<rect x="${w - 230}" y="28" width="200" height="56" rx="8" fill="#FFFFFF" stroke="${BRAND}" stroke-width="3"/>
  <text x="${w - 130}" y="66" font-family="DejaVu Sans, Arial, sans-serif" font-size="28" font-weight="700" fill="${BRAND}" text-anchor="middle">EXEMPLE</text>`;
}

function scene(kind: IllustrationKind, seed: number, label: string): { w: number; h: number; body: string } {
  const wall = WALLS[seed % WALLS.length]!;
  const s = seed % 5;
  switch (kind) {
    case 'local':
      return {
        w: 1200,
        h: 900,
        body: `<rect width="1200" height="900" fill="${wall}"/>
          <polygon points="0,650 1200,650 1200,900 0,900" fill="${ZINC[1 + (seed % 2)]}"/>
          <rect x="${110 + s * 40}" y="150" width="340" height="290" fill="#FFFFFF" stroke="${ZINC[2]}" stroke-width="10"/>
          <line x1="${280 + s * 40}" y1="150" x2="${280 + s * 40}" y2="440" stroke="${ZINC[2]}" stroke-width="8"/>
          <rect x="640" y="520" width="380" height="46" rx="10" fill="${ACCENT}"/>
          <rect x="960" y="410" width="60" height="150" rx="14" fill="${ACCENT}"/>
          <rect x="800" y="566" width="36" height="84" fill="${ZINC[4]}"/>
          <rect x="740" y="240" width="10" height="280" fill="${ZINC[3]}"/>
          <rect x="690" y="222" width="120" height="24" rx="6" fill="${BRAND}"/>
          <rect x="70" y="540" width="200" height="110" rx="6" fill="#FFFFFF" stroke="${ZINC[2]}" stroke-width="4"/>`,
      };
    case 'objet':
      return {
        w: 1000,
        h: 800,
        body: `<rect width="1000" height="800" fill="${wall}"/>
          <rect x="0" y="600" width="1000" height="200" fill="${ZINC[1]}"/>
          <rect x="${300 + s * 10}" y="${220 - s * 10}" width="${380 - s * 20}" height="${380 + s * 10}" rx="18" fill="${seed % 2 ? ACCENT : BRAND}"/>
          <rect x="${340 + s * 10}" y="${270 - s * 10}" width="${300 - s * 20}" height="90" rx="8" fill="#FFFFFF"/>
          <circle cx="490" cy="${470 + s * 6}" r="54" fill="#FFFFFF" opacity="0.9"/>`,
      };
    case 'logo': {
      const initials = esc(
        label
          .split(/\s+/)
          .filter((x) => /^[A-Za-zÀ-ÿ]/.test(x) && x.length > 2)
          .slice(0, 2)
          .map((x) => x[0]!.toUpperCase())
          .join(''),
      );
      return {
        w: 900,
        h: 900,
        body: `<rect width="900" height="900" fill="${wall}"/>
          <rect x="200" y="200" width="500" height="500" rx="40" fill="${seed % 2 ? ACCENT : BRAND}"/>
          <text x="450" y="520" font-family="DejaVu Sans, Arial, sans-serif" font-size="200" font-weight="700" fill="#FFFFFF" text-anchor="middle">${initials}</text>`,
      };
    }
    case 'couverture':
      return {
        w: 1600,
        h: 900,
        body: `<rect width="1600" height="900" fill="${seed % 2 ? '#F5EFE8' : '#EEF2F1'}"/>
          <rect x="120" y="300" width="${560 + s * 60}" height="30" rx="6" fill="${BRAND}"/>
          <rect x="120" y="370" width="420" height="22" rx="6" fill="${ZINC[3]}"/>
          <rect x="120" y="420" width="360" height="22" rx="6" fill="${ZINC[2]}"/>
          <rect x="1020" y="200" width="380" height="500" rx="16" fill="${ACCENT}"/>
          <rect x="1070" y="260" width="280" height="40" rx="6" fill="#FFFFFF"/>`,
      };
    case 'evenement':
      return {
        w: 1200,
        h: 800,
        body: `<rect width="1200" height="800" fill="${wall}"/>
          <rect x="200" y="160" width="800" height="360" rx="12" fill="${ACCENT}"/>
          <rect x="260" y="220" width="420" height="34" rx="6" fill="#FFFFFF"/>
          ${[0, 1, 2, 3, 4, 5].map((i) => `<circle cx="${260 + i * 130}" cy="640" r="44" fill="${i % 2 ? BRAND : ZINC[3]}"/>`).join('')}`,
      };
    case 'chantier':
      return {
        w: 1200,
        h: 900,
        body: `<rect width="1200" height="900" fill="${wall}"/>
          <rect x="0" y="640" width="1200" height="260" fill="${ZINC[2]}"/>
          <rect x="140" y="180" width="24" height="460" fill="${ZINC[4]}"/>
          <rect x="140" y="180" width="${520 + s * 40}" height="24" fill="${ZINC[4]}"/>
          <rect x="700" y="380" width="320" height="260" fill="${seed % 2 ? BRAND : ACCENT}"/>
          <rect x="300" y="520" width="260" height="120" fill="#FFFFFF" stroke="${ZINC[3]}" stroke-width="6"/>`,
      };
  }
}

/** PNG prêt pour le pipeline d'images de l'API (réencodé en WebP à l'enregistrement). */
export async function illustration(kind: IllustrationKind, seed: number, label = ''): Promise<Buffer> {
  const { w, h, body } = scene(kind, seed, label);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${body}${badge(w)}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}
