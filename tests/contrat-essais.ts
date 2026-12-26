import { readFileSync } from 'node:fs';

/** Routes de l'API lues dans son contrat (à jour et complet : tests/api-contrat.test.ts), et corps plausibles tirés de leurs schémas. */
export type Schema = { type?: string; const?: unknown; enum?: unknown[]; anyOf?: Schema[]; oneOf?: Schema[]; allOf?: Schema[]; properties?: Record<string, Schema>; required?: string[]; items?: Schema; prefixItems?: Schema[]; format?: string; pattern?: string; minLength?: number; maxLength?: number; minimum?: number; exclusiveMinimum?: number; maximum?: number; minItems?: number };
type Parametre = { name: string; in: string; required?: boolean; schema: Schema };
type Operation = { 'x-wisal-acces': string; 'x-wisal-droits'?: string[]; 'x-wisal-csrf'?: boolean; parameters?: Parametre[]; requestBody?: { content: Record<string, { schema: Schema }> } };
export type Route = { methode: 'get' | 'post' | 'put' | 'patch' | 'delete'; chemin: string; cle: string; acces: string; droits: string[]; csrf: boolean; chemins: Parametre[]; requete: Parametre[]; corps?: Schema; fichier: boolean };

export const routes: Route[] = Object.entries((JSON.parse(readFileSync('api.contrat.json', 'utf8')) as { paths: Record<string, Record<string, Operation>> }).paths).flatMap(([chemin, ops]) =>
  Object.entries(ops).map(([methode, o]) => ({
    methode: methode as Route['methode'],
    chemin,
    cle: `${methode.toUpperCase()} ${chemin}`,
    acces: o['x-wisal-acces'],
    droits: o['x-wisal-droits'] ?? [],
    csrf: o['x-wisal-csrf'] === true,
    chemins: (o.parameters ?? []).filter((p) => p.in === 'path'),
    requete: (o.parameters ?? []).filter((p) => p.in === 'query'),
    ...(o.requestBody ? { corps: Object.values(o.requestBody.content)[0]!.schema } : {}),
    fichier: Boolean(o.requestBody?.content['multipart/form-data']),
  })),
);

/** Adresse de la route, chaque paramètre remplacé par `valeur(nom)`. */
export const adresse = (r: Route, valeur: (nom: string) => string) => r.chemin.replace(/\{(\w+)\}/g, (_x, nom: string) => encodeURIComponent(valeur(nom)));

const TEXTES = ['Texte d’essai assez long pour passer les longueurs minimales des formulaires.', 'essai', 'essai-essai', 'essai_essai', 'ESSAI1', 'ESSAI123', 'https://exemple.ma/page', '/essai', 'cms/essai', '0612345678', '+212612345678', '123456', '10:00', '2027-05', '2027-05-10', '#112233', 'fr', 'AB-0142', 'a', '1'];

/** Valeur qui suit le schéma. `tout` : champs facultatifs compris. `uuid` : identifiant mis dans chaque champ UUID. */
export function remplir(s: Schema, o: { tout: boolean; uuid: string }, nom = ''): unknown {
  if (s.const !== undefined) return s.const;
  if (s.enum) return s.enum[0];
  const choix = s.anyOf ?? s.oneOf;
  if (choix) return remplir(choix.find((c) => c.type !== 'null') ?? choix[0]!, o, nom);
  if (s.allOf) return Object.assign({}, ...s.allOf.map((c) => remplir(c, o, nom) as object));
  switch (s.type) {
    case 'object':
      return Object.fromEntries(Object.entries(s.properties ?? {}).filter(([k]) => o.tout || s.required?.includes(k)).map(([k, v]) => [k, remplir(v, o, k)]));
    case 'array':
      return s.prefixItems ? s.prefixItems.map((x) => remplir(x, o, nom)) : Array.from({ length: Math.max(s.minItems ?? 0, o.tout ? 1 : 0) }, () => remplir(s.items ?? {}, o, nom));
    case 'integer':
    case 'number':
      return Math.max(s.minimum ?? 1, s.exclusiveMinimum !== undefined ? s.exclusiveMinimum + 1 : 1, 1) > (s.maximum ?? Infinity) ? s.maximum : Math.max(s.minimum ?? 1, s.exclusiveMinimum !== undefined ? s.exclusiveMinimum + 1 : 1, 1);
    case 'boolean':
      return true;
    case 'null':
      return null;
    default: {
      if (s.format === 'uuid') return o.uuid;
      if (s.format === 'email') return 'essai@example.ma';
      if (s.format === 'date-time') return new Date(Date.now() + 5 * 24 * 3600_000).toISOString();
      if (s.format === 'date') return '2027-05-10';
      if (s.format === 'uri') return 'https://exemple.ma/page';
      if (/phone/i.test(nom)) return '0612345678';
      const re = s.pattern ? new RegExp(s.pattern, 'u') : undefined;
      const bon = (t: string) => t.length >= (s.minLength ?? 0) && t.length <= (s.maxLength ?? Infinity) && (!re || re.test(t));
      return TEXTES.find(bon) ?? TEXTES[0]!.repeat(Math.ceil((s.minLength ?? 1) / TEXTES[0]!.length)).slice(0, s.maxLength);
    }
  }
}
