// Génère le logo PNG des e-mails (2x, fond blanc) depuis le SVG de la charte et l'écrit en base64
// dans src/shared/email/design/logo.generated.ts (aucun fichier binaire à copier au déploiement).
// Usage : node scripts/email-logo.mjs
import sharp from 'sharp';
import { readFile, writeFile } from 'node:fs/promises';
import process from 'node:process';

const SRC = 'docs/design/charte/wisal-logo-compact.svg';
const WIDTH = 180; // largeur affichée dans l'e-mail (px CSS)
const svg = await readFile(SRC);
const meta = await sharp(svg, { density: 600 }).metadata();
const height = Math.round((WIDTH * meta.height) / meta.width);
const png = await sharp(svg, { density: 600 })
  .resize(WIDTH * 2, height * 2, { fit: 'contain', background: '#ffffff' })
  .flatten({ background: '#ffffff' })
  .png({ compressionLevel: 9, palette: true, quality: 95 })
  .toBuffer();
await writeFile(
  'src/shared/email/design/logo.generated.ts',
  `// Fichier généré par scripts/email-logo.mjs depuis ${SRC} — ne pas modifier à la main.\n` +
    `export const LOGO_PNG_BASE64 = '${png.toString('base64')}';\n` +
    `/** Dimensions affichées (px CSS) ; l'image fait le double (écrans haute densité). */\n` +
    `export const LOGO_WIDTH = ${WIDTH};\nexport const LOGO_HEIGHT = ${height};\n`,
);
await writeFile('/tmp/emails-logo.png', png);
process.stdout.write(`logo ${WIDTH * 2}x${height * 2} : ${png.length} octets\n`);
