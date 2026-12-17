import { randomInt } from 'node:crypto';

/** « Plateau médical à Maârif » → « plateau-medical-a-maarif ». */
export function slugify(input: string, max = 80): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
}

export function uniqueSlug(input: string): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  let suffix = '';
  for (let i = 0; i < 6; i++) suffix += alphabet[randomInt(0, alphabet.length)];
  return `${slugify(input)}-${suffix}`;
}
