// Logo Wisal.ma redessiné en vectoriel à partir du logo fourni par le client (lettres converties en tracés : aucune police requise)
import opentype from 'opentype.js';
import sharp from 'sharp';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
const W8 = Number(process.env.WEIGHT ?? 700);
const lex = (w) => opentype.parse(readFileSync(`node_modules/@fontsource/lexend/files/lexend-latin-${w}-normal.woff`).buffer);
const bold = lex(W8), med = lex(600);
const C = { navy: '#02315F', blue: '#054A87', teal: '#06A8A2', tealDark: '#027373', white: '#FFFFFF' };

function textPath(font, str, x, y, size, ls = 0) {
  if (!ls) return font.getPath(str, x, y, size).toPathData(2);
  let d = '', cx = x;
  for (const ch of str) {
    d += font.getPath(ch, cx, y, size).toPathData(2);
    cx += font.getAdvanceWidth(ch, size) + ls;
  }
  return d;
}
const width = (font, str, size, ls = 0) => [...str].reduce((s, ch) => s + font.getAdvanceWidth(ch, size) + ls, 0) - ls;

// Le W : trois bandes inclinées (deux bleues, une sarcelle passant derrière la seconde)
function mark(dark = false) {
  const b1 = dark ? C.white : 'url(#gBlue1)', b2 = dark ? C.white : 'url(#gBlue2)', t = dark ? C.teal : 'url(#gTeal)';
  return `
  <path d="M386 160 H437 L352 350 H300 L363 176 Q369 160 386 160 Z" fill="${t}" stroke="${dark ? C.teal : C.teal}" stroke-width="0" />
  <path d="M68 168 H133 Q143 168 148 178 L232 352 Q235 360 230 367 L222 380 H162 Q152 380 148 371 L64 177 Q61 168 68 168 Z" fill="${b1}"/>
  <path d="M190 170 H255 Q265 170 270 180 L352 352 Q355 360 350 368 L344 380 H284 Q274 380 270 371 L186 179 Q183 170 190 170 Z" fill="${b2}"/>`;
}
const defs = `<defs>
  <linearGradient id="gBlue1" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#054A87"/><stop offset="1" stop-color="#064C8A"/></linearGradient>
  <linearGradient id="gBlue2" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#054A87"/><stop offset="0.55" stop-color="#054A87"/><stop offset="1" stop-color="#03335F"/></linearGradient>
  <linearGradient id="gTeal" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#06A8A2"/><stop offset="1" stop-color="#039C99"/></linearGradient>
  <linearGradient id="gMa" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#06A8A2"/><stop offset="1" stop-color="#027373"/></linearGradient>
</defs>`;

const TARGET = 1015, LS = -2;
const SIZE = 257 * TARGET / (width(bold, 'Wisal.ma', 257, -2 * 257 / 257));
function word(x0, base, dark) {
  const ww = width(bold, 'Wisal', SIZE, LS) + LS;
  return { d: `<path d="${textPath(bold, 'Wisal', x0, base, SIZE, LS)}" fill="${dark ? C.white : C.navy}"/><path d="${textPath(bold, '.ma', x0 + ww, base, SIZE, LS)}" fill="${dark ? C.teal : 'url(#gMa)'}"/>`, w: TARGET };
}
function full(dark = false) {
  const base = 332, x0 = 500;
  const { d: wordD, w: totalW } = word(x0, base, dark);
  const tagSize = 41;
  const tag = 'L’ÉCOSYSTÈME DENTAIRE AU MAROC';
  const tw0 = width(med, tag, tagSize);
  const ls = (totalW - 8 - tw0) / ([...tag].length - 1);
  const tagD = textPath(med, tag, x0 + 6, 396, tagSize, ls);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="40 120 ${x0 + totalW + 30 - 40} 300" role="img" aria-label="Wisal.ma — L’écosystème dentaire au Maroc">
  <title>Wisal.ma — L’écosystème dentaire au Maroc</title>${defs}${mark(dark)}
  <rect x="461" y="143" width="5" height="258" rx="2" fill="${dark ? C.white : C.navy}"/>
  ${wordD}
  <path d="${tagD}" fill="${dark ? C.white : C.navy}"/></svg>`;
}
function compact(dark = false) {
  // version horizontale sans slogan pour l'en-tête du site
  const x0 = 485;
  const { d, w } = word(x0, 332, dark);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="50 140 ${x0 + w + 20 - 50} 250" role="img" aria-label="Wisal.ma"><title>Wisal.ma</title>${defs}${mark(dark)}${d}</svg>`;
}
const markOnly = (dark = false) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="50 150 400 245" role="img" aria-label="Wisal"><title>Wisal</title>${defs}${mark(dark)}</svg>`;
const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="112" fill="#FFFFFF"/><g transform="translate(36 60) scale(1.02)">${defs}${mark(false).replace(/\n/g,'')}</g></svg>`;

mkdirSync('out', { recursive: true });
const files = { 'wisal-logo.svg': full(), 'wisal-logo-blanc.svg': full(true), 'wisal-logo-compact.svg': compact(), 'wisal-logo-compact-blanc.svg': compact(true), 'wisal-symbole.svg': markOnly(), 'wisal-symbole-blanc.svg': markOnly(true), 'wisal-icone.svg': icon };
for (const [n, s] of Object.entries(files)) writeFileSync('out/' + n, s);
await sharp(Buffer.from(full())).resize(1600).flatten({ background: '#fff' }).png().toFile('/tmp/redraw.png');
const orig = await sharp('/mnt/user-data/uploads/2dcaba85-image.jpg').resize(1600).png().toBuffer();
const red = await sharp('/tmp/redraw.png').resize(1600, 533, { fit: 'contain', background: '#fff' }).png().toBuffer();
await sharp({ create: { width: 1600, height: 1080, channels: 3, background: '#ddd' } }).composite([{ input: orig, top: 0, left: 0 }, { input: red, top: 547, left: 0 }]).png().toFile('/tmp/compare-logo.png');
console.log('ok');
