import { z } from 'zod';

/**
 * Nom affiché : espaces normalisés, caractères invisibles retirés, pour que deux noms identiques à l'écran soient le même (W7). Lettres de
 * style ramenées à leur forme simple ; signes ajoutés sur une lettre (barré, souligné…) retirés, sauf un accent qui forme une vraie lettre (Y5).
 * ε et γ grecs collés à une lettre latine : ɛ et ɣ amazighes, tapés ainsi faute de clavier (Z4).
 */
export const cleanName = (name: string) =>
  name
    .normalize('NFKC')
    .replace(/\p{Cf}|[\u0300-\u036f]|[\u1ab0-\u1aff]|[\u1dc0-\u1dff]|[\u20d0-\u20ff]/gu, '')
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .replace(/(?<=\p{Script=Latin})[εγΓ]|[εγΓ](?=\p{Script=Latin})/gu, (c) => ({ ε: 'ɛ', γ: 'ɣ', Γ: 'Ɣ' })[c]!)
    .trim();

const LATIN = /\p{Script=Latin}/u;
const LOOKALIKE = /[\p{Script=Cyrillic}\p{Script=Greek}]/u;
/** Lettres latines mêlées à des lettres cyrilliques ou grecques, qui leur ressemblent. */
const mixedScripts = (name: string) => LATIN.test(name) && LOOKALIKE.test(name);
/** Dans une marque : symbole grec seul (« α-Dent », « Cabinet Ω ») ou µ devant un mot (« µTech »). Jamais une majuscule grecque identique à une latine. */
const withoutSymbols = (name: string) => name.replace(/(?<!\p{L})(?:[αβγδελμπσφψωΓΔΘΛΞΠΣΦΨΩ](?!\p{L})|μ(?=\p{Script=Latin}))/gu, '');

/**
 * Lettres latines qu'aucune langue courante n'emploie dans un nom (petites capitales, phonétique…). Acceptées : accents européens et turcs,
 * vietnamien (ơ, ư), amazighe (ɛ, ɣ), azéri (ə), langues d'Afrique de l'Ouest (ɔ, ɓ, ɗ, ɖ, ƙ, ɲ, ƴ).
 */
const REAL = /[A-Za-z\u00aa\u00ba\u00c0-\u017f\u01a0\u01a1\u01af\u01b0\u01cd-\u01dc\u01de-\u01ed\u01f8-\u021b\u0226-\u0233\u1e00-\u1eff\u0190\u025b\u0194\u0263\u018f\u0259\u0186\u0254\u0181\u0253\u018a\u0257\u0189\u0256\u0198\u0199\u019d\u0272\u01b3\u01b4]/u;
const fancyLetters = (name: string) => [...name].some((c) => LATIN.test(c) && !REAL.test(c));
const named = (min: number, max: number, core: (name: string) => string = (n) => n) =>
  z
    .string()
    .max(400)
    .transform(cleanName)
    .pipe(
      z
        .string()
        .min(min)
        .max(max)
        .refine((v) => !mixedScripts(core(v)), 'Ce nom mélange des lettres de plusieurs alphabets qui se ressemblent : ressaisissez-le.')
        .refine((v) => !fancyLetters(v), 'Ce nom contient des lettres décoratives : écrivez-le avec des lettres simples.'),
    );

/** Prénom ou nom d'une personne. */
export const personName = named(1, 80);
/** Nom d'une structure ou d'un partenaire, que les clients lisent avant d'accepter de lui transmettre leurs coordonnées (W7, X5). */
export const structureName = named(2, 160, withoutSymbols);

/**
 * Modification : le formulaire renvoie souvent tout, et un nom enregistré avant ces règles ne doit pas bloquer le reste. Le nom n'est donc
 * contrôlé que s'il change, avec la fiche sous les yeux (`checkedNames`).
 */
export const nameEdit = z.string().trim().max(400);
const PERSON = { firstName: personName, lastName: personName };
const STRUCTURE = { name: structureName };
function checked<T extends object>(rules: Record<string, z.ZodType<string>>, data: T, before: object): T {
  const old = before as Record<string, unknown>;
  const sent = data as Record<string, unknown>;
  const changed = Object.keys(rules).filter((k) => sent[k] !== undefined && sent[k] !== old[k]);
  return { ...data, ...z.object(Object.fromEntries(changed.map((k) => [k, rules[k]!]))).parse(Object.fromEntries(changed.map((k) => [k, sent[k]]))) };
}
export const checkedPerson = <T extends object>(data: T, before: object) => checked(PERSON, data, before);
export const checkedStructure = <T extends object>(data: T, before: object) => checked(STRUCTURE, data, before);

const plain = (value: string) => cleanName(value).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
/** Même nom ou même ville, à la casse, aux accents et aux espaces en trop près (X2). */
export const sameName = (a: string | null, b: string | null) => plain(a ?? '') === plain(b ?? '');
/** Même nom à un accent près : badge gardé, équipe avisée. */
export const accentOnly = (a: string, b: string) => sameName(a, b) && cleanName(a).toLowerCase() !== cleanName(b).toLowerCase();
/** Même numéro : les espaces ne comptent pas (« ord - 1 » et « ORD-1 »). */
export const sameNumber = (a: string | null, b: string | null) => plain(a ?? '').replace(/ /g, '') === plain(b ?? '').replace(/ /g, '');
