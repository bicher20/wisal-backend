/**
 * Couvertures des articles d'exemple (26/12/2026) : dessins originaux aux couleurs de la charte, sans photo ni image d'un autre site.
 * Repère 600 × 450. Jamais pour une annonce, un produit, un professionnel ou un laboratoire (27/12/2026) : un dessin n'est pas une photo.
 */
const M = '#02315F'; // marine
const S = '#067C77'; // sarcelle foncé
const S2 = '#06A8A2';
const S3 = '#BFE3E0';
const T = '#C2581B'; // terre cuite
const T2 = '#F0B48E';
const B = '#FFFFFF';
const G2 = '#CBD3DD';
const G3 = '#8E9AAA';
const SABLE = '#E4D6C5';

const r = (x: number, y: number, w: number, h: number, f: string, rx = 0) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${f}"/>`;
const c = (x: number, y: number, q: number, f: string) => `<circle cx="${x}" cy="${y}" r="${q}" fill="${f}"/>`;
const p = (d: string, f: string) => `<path d="${d}" fill="${f}"/>`;
const l = (d: string, s: string, w: number) => `<path d="${d}" fill="none" stroke="${s}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;

/** Couvertures d'articles, une par thème. */
export const THEMES: Record<string, string> = {
  installation: r(110, 54, 380, 300, B, 8) + l('M128 72h344v264H128Z', M, 10) + l('M128 200h120M300 200h172M300 72v84M300 244v92', M, 8) + l('M248 200a52 52 0 0 1 52-52', S2, 4) + r(152, 96, 66, 44, T2, 6) + r(388, 98, 26, 74, S2, 12) + c(212, 270, 24, S3) + r(150, 256, 34, 30, S3, 6) + r(356, 288, 92, 26, S3, 6) + c(342, 232, 10, T),
  'gestion-du-cabinet': r(120, 70, 300, 270, B, 14) + r(146, 98, 120, 16, M, 6) + r(146, 126, 180, 10, G2, 5) + [70, 110, 88, 140].map((h, i) => r(156 + i * 60, 312 - h, 38, h, [S3, S2, T2, S][i]!, 6)).join('') + l('M156 218l60-32 60 12 78-44', M, 7) + r(400, 196, 96, 136, M, 14) + r(414, 212, 68, 30, S3, 6) + [0, 1, 2].flatMap((y) => [0, 1, 2].map((x) => r(414 + x * 24, 254 + y * 22, 18, 15, y === 2 && x === 2 ? T : G2, 4))).join(''),
  equipement: r(96, 96, 264, 176, M, 16) + r(110, 110, 236, 138, S3, 8) + r(204, 272, 48, 50, G3) + r(156, 318, 144, 14, G3, 7) +
    p('M196 150c16-10 26 2 32 2s16-12 32-2c22 14 12 46 4 64-5 12-8 20-14 20-8 0-6-22-22-22s-14 22-22 22c-6 0-9-8-14-20-8-18-18-50 4-64Z', B) + l('M176 142v-14h14M280 142v-14h-14M176 226v14h14M280 226v14h-14', S, 6) +
    l('M396 330c70 0 84-40 84-86', G3, 7) + p('M438 88h58c12 0 20 10 18 22l-20 118c-2 10-8 16-18 16h-18c-10 0-16-6-18-16l-20-118c-2-12 6-22 18-22Z', B) + p('M438 88h58c12 0 20 10 18 22l-4 26h-86l-4-26c-2-12 6-22 18-22Z', S) + r(452, 60, 30, 34, M, 8) + c(467, 166, 10, S2),
  formation: p('M300 74 496 150 300 226 104 150Z', M) + p('M190 190v78c0 34 220 34 220 0v-78l-110 42Z', S) + l('M470 162v92', T, 8) + c(470, 266, 14, T) + r(176, 318, 248, 18, SABLE, 6) + r(196, 336, 214, 18, S2, 6),
  reglementation: r(160, 52, 230, 300, B, 14) + r(188, 86, 120, 16, M, 6) + [122, 146, 170, 194].map((y) => r(188, y, 174, 10, G2, 5)).join('') + p('M392 196l76 26v52c0 48-36 74-76 90-40-16-76-42-76-90v-52Z', S) + l('M360 276l24 26 42-52', B, 13),
  actualites: r(110, 76, 330, 264, B, 12) + r(134, 100, 282, 30, M, 6) + r(134, 146, 130, 100, S3, 8) + r(152, 200, 94, 46, S2, 6) + [150, 172, 194, 216].map((y) => r(282, y, 134, 10, G2, 5)).join('') + [266, 288, 310].map((y) => r(134, y, 282, 10, G2, 5)).join('') + p('M440 120h34c10 0 16 6 16 16v176c0 38-50 38-50 0Z', T2),
};
