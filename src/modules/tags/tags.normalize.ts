/**
 * Normalisation des libellés de tags (dédoublonnage : casse, accents, ponctuation, pluriels simples).
 * Identique à la fonction SQL de la migration 0033_tags_reprise : « Implantologies », « IMPLANTOLOGIE » → « implantologie ».
 */
const FROM = 'àâäáãåçéèêëíìîïñóòôöõúùûüýÿ';
const TO = 'aaaaaaceeeeiiiinooooouuuuyy';

function fold(input: string): string {
  let out = '';
  for (const ch of input.toLowerCase().replace(/œ/g, 'oe').replace(/æ/g, 'ae')) {
    const i = FROM.indexOf(ch);
    out += i === -1 ? ch : TO[i];
  }
  return out;
}

export function normalizeTag(input: string): string {
  return fold(input)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((w) => (w.length >= 4 && /[sx]$/.test(w) ? w.slice(0, -1) : w))
    .join(' ');
}

/** Slug d'URL (sans retrait des pluriels) : « Accueil et salle d'attente » → « accueil-et-salle-dattente ». */
export function tagSlug(input: string): string {
  return fold(input)
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
}
