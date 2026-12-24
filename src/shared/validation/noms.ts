import { z } from 'zod';

/**
 * Nom affiché : espaces normalisés, caractères invisibles retirés, pour que deux noms identiques à l'écran soient le même (W7). Lettres de
 * style ramenées à leur forme simple ; signes ajoutés sur une lettre (barré, souligné…) retirés, sauf un accent qui forme une vraie lettre (Y5).
 */
export const cleanName = (name: string) => name.normalize('NFKC').replace(/\p{Cf}|[\u0300-\u036f]|[\u1ab0-\u1aff]|[\u1dc0-\u1dff]|[\u20d0-\u20ff]/gu, '').replace(/[\s\p{Cc}]+/gu, ' ').trim();
/** Lettres latines mêlées à des lettres cyrilliques ou grecques, qui leur ressemblent. */
const mixedScripts = (name: string) => /\p{Script=Latin}/u.test(name) && /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(name);

/** Lettres latines qui n'existent dans aucun nom d'usage courant (petites capitales, phonétique…). Accents européens et lettres amazighes acceptés. */
const fancyLetters = (name: string) => [...name].some((c) => /\p{Script=Latin}/u.test(c) && !/[A-Za-z\u00c0-\u017f\u01cd-\u01dc\u01e6-\u01e7\u0194\u0263\u0190\u025b\u0218-\u021b\u1e00-\u1eff\u00aa\u00ba]/u.test(c));
const named = (min: number, max: number) =>
  z
    .string()
    .max(400)
    .transform(cleanName)
    .pipe(
      z
        .string()
        .min(min)
        .max(max)
        .refine((v) => !mixedScripts(v), 'Ce nom mélange des lettres de plusieurs alphabets qui se ressemblent : ressaisissez-le.')
        .refine((v) => !fancyLetters(v), 'Ce nom contient des lettres décoratives : écrivez-le avec des lettres simples.'),
    );

/** Prénom ou nom d'une personne. */
export const personName = named(1, 80);

/** Nom d'une structure ou d'un partenaire, que les clients lisent avant d'accepter de lui transmettre leurs coordonnées (W7, X5). */
export const structureName = named(2, 160);

const plain = (value: string) => cleanName(value).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
/** Même nom ou même ville, à la casse, aux accents et aux espaces en trop près (X2). */
export const sameName = (a: string | null, b: string | null) => plain(a ?? '') === plain(b ?? '');
/** Même nom à un accent près : badge gardé, équipe avisée. */
export const accentOnly = (a: string, b: string) => sameName(a, b) && cleanName(a).toLowerCase() !== cleanName(b).toLowerCase();
/** Même numéro : les espaces ne comptent pas (« ord - 1 » et « ORD-1 »). */
export const sameNumber = (a: string | null, b: string | null) => plain(a ?? '').replace(/ /g, '') === plain(b ?? '').replace(/ /g, '');
