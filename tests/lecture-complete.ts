import { expect } from 'vitest';
import { adresse, routes, type Route } from './contrat-essais.js';
import { resetLoginCodeLimitsForTests } from '../src/shared/middlewares/rateLimit.js';
import type { agent } from './helpers.js';

/**
 * Lit toutes les routes GET du contrat d'API pour une personne, comme le ferait quelqu'un qui essaie chaque adresse avec chaque identifiant
 * qu'il connaît. Une route ajoutée plus tard est lue sans rien écrire ici.
 */
export type Lecteur = { get: Awaited<ReturnType<typeof agent>>['get'] };
export type Lecture = { route: string; url: string; statut: number; texte: string; cache: string };
type Options = { ids: string[]; slugs: string[]; autres?: Record<string, string[]>; filtre?: (r: Route) => boolean; variantes?: (r: Route) => string[]; /** Adresses à relire, les autres sont passées. */ seules?: Set<string> | undefined };

/** Paramètres d'adresse qui ne sont ni un identifiant ni un nom de page. */
const USUELS: Record<string, string[]> = { rubric: ['transfer', 'immo', 'career'], section: ['transfer', 'immo', 'career', 'supply'], scheme: ['equip.category', 'career.specialty'], type: ['guide', 'article', 'faq', 'city', 'blog'], key: ['header', 'footer'], numero: ['1'], lang: ['fr', 'ar'] };
let n = 0;

export async function lireTout(p: Lecteur, o: Options): Promise<Lecture[]> {
  const lues: Lecture[] = [];
  for (const r of routes.filter((x) => x.methode === 'get' && (o.filtre?.(x) ?? true))) {
    const nom = /\{(\w+)\}/.exec(r.chemin)?.[1];
    const valeurs = !nom ? [''] : (o.autres?.[nom] ?? (/id$/i.test(nom) ? o.ids : nom === 'slug' ? o.slugs : (USUELS[nom] ?? ['essai'])));
    for (const v of valeurs) {
      // Deux paramètres (type et nom, projet et élément) : le second prend chaque valeur connue
      const seconds = (r.chemin.match(/\{/g) ?? []).length > 1 ? [...o.slugs, ...o.ids] : [''];
      for (const w of seconds)
        for (const q of o.variantes?.(r) ?? ['']) {
          const url = adresse(r, (x) => (x === nom ? v : w)) + (q && `?${q}`);
          if (o.seules && !o.seules.has(url)) continue;
          if (n % 200 === 0) await resetLoginCodeLimitsForTests();
          const res = await p.get(url).set('X-Forwarded-For', `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n++ & 255}`).buffer(true).parse((flux, cb) => {
            const m: Buffer[] = [];
            flux.on('data', (c: Buffer) => m.push(c));
            flux.on('end', () => cb(null, Buffer.concat(m)));
          });
          // Une limite atteinte ne prouverait rien
          expect(res.status, url).not.toBe(429);
          lues.push({ route: r.chemin, url, statut: res.status, texte: (res.body as Buffer).toString('utf8'), cache: String(res.headers['cache-control'] ?? '') });
        }
    }
  }
  return lues;
}

/** Adresses qui ont répondu : une relecture n'a pas à repasser par les milliers de refus. */
export const ouvertes = (lues: Lecture[]) => new Set(lues.filter((l) => l.statut === 200).map((l) => l.url));

/** Routes dont une réponse, réussie ou non, contient ce motif. */
export const contiennent = (lues: Lecture[], motif: RegExp) => [...new Set(lues.filter((l) => motif.test(l.texte)).map((l) => l.route))].sort();
