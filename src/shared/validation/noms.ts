import { z } from 'zod';

/** Nom affiché : espaces normalisés, caractères invisibles retirés, pour que deux noms identiques à l'écran soient le même (W7). */
export const cleanName = (name: string) => name.normalize('NFKC').replace(/[\p{Cf}]/gu, '').replace(/[\s\p{Cc}]+/gu, ' ').trim();
/** Lettres latines mêlées à des lettres cyrilliques ou grecques, qui leur ressemblent. */
const mixedScripts = (name: string) => /\p{Script=Latin}/u.test(name) && /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(name);

/** Nom d'une structure ou d'un partenaire, que les clients lisent avant d'accepter de lui transmettre leurs coordonnées (W7, X5). */
export const structureName = z
  .string()
  .max(400)
  .transform(cleanName)
  .pipe(z.string().min(2).max(160).refine((v) => !mixedScripts(v), 'Ce nom mélange des lettres de plusieurs alphabets qui se ressemblent : ressaisissez-le.'));

const plain = (value: string) => cleanName(value).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
/** Même nom ou même ville, à la casse, aux accents et aux espaces en trop près (X2). */
export const sameName = (a: string | null, b: string | null) => plain(a ?? '') === plain(b ?? '');
/** Même numéro : les espaces ne comptent pas (« ord - 1 » et « ORD-1 »). */
export const sameNumber = (a: string | null, b: string | null) => plain(a ?? '').replace(/ /g, '') === plain(b ?? '').replace(/ /g, '');
