/**
 * Compare deux contrats et liste ce qui casse un site ou un admin écrit pour l'ancien : route, champ ou valeur retirés, champ
 * devenu obligatoire, type changé, limite durcie, accès restreint ; pour une réponse vérifiée, champ retiré ou devenu facultatif.
 * Une garde affaiblie est signalée aussi : elle ne casse personne, mais ne doit jamais passer inaperçue.
 * Les choix imbriqués (`anyOf`, `oneOf`) sont comparés à toute profondeur. Une forme que ce fichier ne sait pas lire est signalée
 * dès qu'elle change, jamais jugée compatible.
 */
type S = {
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  properties?: Record<string, S>;
  required?: string[];
  additionalProperties?: S | boolean;
  propertyNames?: S;
  items?: S;
  prefixItems?: S[];
  anyOf?: S[];
  oneOf?: S[];
  title?: string;
  format?: string;
  pattern?: string;
} & { [mot: string]: unknown };
type Contenu = Record<string, { schema?: S }>;
type Operation = {
  'x-wisal-acces'?: string;
  'x-wisal-droits'?: string[];
  'x-wisal-csrf'?: boolean;
  parameters?: { name: string; in: string; required?: boolean; schema?: S }[];
  requestBody?: { content: Contenu };
  responses?: Record<string, { content?: Contenu }>;
};
type Contrat = { paths?: Record<string, Record<string, Operation>> };

const RANG: Record<string, number> = { public: 0, 'public, compte reconnu': 0, compte: 1, equipe: 2 };
const LIMITES_HAUTES = ['maximum', 'exclusiveMaximum', 'maxLength', 'maxItems', 'maxProperties'];
const LIMITES_BASSES = ['minimum', 'exclusiveMinimum', 'minLength', 'minItems', 'minProperties'];
/** Mots comparés plus bas, ou sans effet sur ce qui est accepté. Tout autre mot rend la forme illisible. */
const LUS = new Set(['type', 'enum', 'const', 'properties', 'required', 'additionalProperties', 'propertyNames', 'items', 'prefixItems', 'anyOf', 'oneOf', 'title', 'format', 'pattern', 'default', 'description', ...LIMITES_HAUTES, ...LIMITES_BASSES]);

const egal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const valeurs = (s: S): unknown[] | undefined => s.enum ?? ('const' in s ? [s.const] : undefined);
const types = (s: S): string[] => [s.type ?? []].flat();
const accepte = (large: string[], t: string) => !large.length || large.includes(t) || (t === 'integer' && large.includes('number'));
const illisibles = (...schemas: S[]) => [...new Set(schemas.flatMap((s) => Object.keys(s).filter((mot) => !LUS.has(mot))))];

/** Tous les choix possibles, mis à plat ; ce qui entoure un choix (titre, champs communs) vaut pour chacune de ses variantes. */
function variantes(s: S): S[] {
  const { anyOf, oneOf, ...autour } = s;
  if (!anyOf && !oneOf) return [s];
  // Les deux à la fois : la forme n'est pas mise à plat, `anyOf` ou `oneOf` restant dans une variante est traité comme illisible
  return (anyOf ?? oneOf)!.flatMap((v) => variantes({ ...autour, ...v, ...(anyOf && oneOf ? { 'anyOf + oneOf': oneOf } : {}), ...(autour.properties || v.properties ? { properties: { ...autour.properties, ...v.properties } } : {}), ...(autour.required || v.required ? { required: [...new Set([...(autour.required ?? []), ...(v.required ?? [])])] } : {}) }));
}

/** Chaque variante de `a` doit trouver sa place dans `b` ; sinon, les écarts avec la variante la plus proche. */
function parVariante(a: S, b: S, ou: string, comparer: (x: S, y: S) => string[]): string[] {
  if (egal(a, b)) return [];
  const cibles = variantes(b);
  return variantes(a).flatMap((va) => {
    const memeTitre = cibles.filter((vb) => va.title && vb.title === va.title);
    const essais = (memeTitre.length ? memeTitre : cibles).map((vb) => {
      if (egal(va, vb)) return [];
      const mots = illisibles(va, vb);
      return mots.length ? [`${ou} : forme non comparée (${mots.join(', ')}), à relire`] : comparer(va, vb);
    });
    return essais.sort((x, y) => x.length - y.length)[0] ?? [`${ou} : plus aucune forme acceptée`];
  });
}

/** Ce que `s` dit du champ `nom` : son schéma, celui des champs en plus, ou rien. */
const champ = (s: S, nom: string): S | undefined => s.properties?.[nom] ?? (typeof s.additionalProperties === 'object' ? s.additionalProperties : !s.properties && s.additionalProperties !== false ? {} : undefined);

/** Tout ce que l'ancien contrat permettait d'envoyer doit encore être accepté. */
function entree(a: S, b: S, ou: string): string[] {
  return parVariante(a, b, ou, (x, y) => {
    const libre = !types(x).length && !valeurs(x);
    if (libre && types(y).length) return [`${ou} : type ${types(y).join(' ou ')} imposé`];
    const change = types(x).filter((t) => !accepte(types(y), t));
    if (change.length) return [`${ou} : type ${change.join(' ou ')} refusé`];
    const out: string[] = [];
    const [vx, vy] = [valeurs(x), valeurs(y)];
    if (vy && !vx) out.push(`${ou} : limité à une liste de valeurs`);
    if (vx && vy) for (const v of vx) if (!vy.includes(v)) out.push(`${ou} : valeur ${JSON.stringify(v)} retirée`);
    // Une valeur prise dans une liste n'a pas d'autre limite utile
    if (!vx) {
      for (const [mots, durcie] of [[LIMITES_HAUTES, (p: number, q: number) => q < p], [LIMITES_BASSES, (p: number, q: number) => q > p]] as const)
        for (const mot of mots) {
          const [p, q] = [x[mot], y[mot]] as (number | undefined)[];
          if (q === undefined || (p === undefined && mot.startsWith('min') && q === 0 && mot !== 'minimum')) continue;
          if (p === undefined) out.push(`${ou} : ${mot} ${q} imposé`);
          else if (durcie(p, q)) out.push(`${ou} : ${mot} ${p} → ${q}`);
        }
      for (const mot of ['format', 'pattern'] as const) if (y[mot] && y[mot] !== x[mot]) out.push(`${ou} : ${mot} ${y[mot]} imposé`);
    }
    const [plusX, plusY] = [x.additionalProperties, y.additionalProperties];
    if (types(x).includes('object') && plusX !== false && plusY === false && (x.properties || plusX)) out.push(`${ou} : champs en plus refusés`);
    else if (typeof plusY === 'object') {
      if (typeof plusX === 'object') out.push(...entree(plusX, plusY, `${ou}{}`));
      else if (plusX !== false && !x.properties) out.push(`${ou} : champs en plus limités`);
    }
    if (y.propertyNames && !egal(x.propertyNames, y.propertyNames)) out.push(...entree(x.propertyNames ?? { type: 'string' }, y.propertyNames, `${ou}{nom}`));
    for (const [nom, s] of Object.entries(x.properties ?? {})) {
      const suite = champ(y, nom);
      out.push(...(suite ? entree(s, suite, `${ou}.${nom}`) : [`${ou}.${nom} : champ retiré`]));
    }
    for (const nom of y.required ?? []) if (!x.required?.includes(nom)) out.push(`${ou}.${nom} : devenu obligatoire`);
    out.push(...cases(x, y, ou, entree));
    if (y.items && !x.items && !x.prefixItems && !egal(y.items, {})) out.push(`${ou}[] : forme imposée`);
    return out;
  });
}

/** Éléments d'une liste, et cases d'une liste de longueur fixe. */
function cases(x: S, y: S, ou: string, comparer: typeof entree): string[] {
  const out = x.items && y.items ? comparer(x.items, y.items, `${ou}[]`) : [];
  if (!x.prefixItems && !y.prefixItems) return out;
  if (x.prefixItems?.length !== y.prefixItems?.length) return [...out, `${ou} : nombre de cases changé`];
  return [...out, ...x.prefixItems!.flatMap((s, i) => comparer(s, y.prefixItems![i]!, `${ou}[${i}]`))];
}

/** Tout ce que l'ancien contrat garantissait dans une réponse doit encore s'y trouver. */
function sortie(a: S, b: S, ou: string): string[] {
  // Chaque forme que la nouvelle réponse peut prendre doit être une forme que l'ancienne annonçait
  return parVariante(b, a, ou, (y, x) => {
    if (types(x).length && !types(y).length) return [`${ou} : type plus garanti`];
    const change = types(y).filter((t) => !accepte(types(x), t));
    if (change.length) return [`${ou} : peut maintenant valoir ${change.join(' ou ')}`];
    const out: string[] = [];
    const [vx, vy] = [valeurs(x), valeurs(y)];
    if (vx && !vy) out.push(`${ou} : n'est plus limité à une liste de valeurs`);
    if (vx && vy) for (const v of vy) if (!vx.includes(v)) out.push(`${ou} : peut maintenant valoir ${JSON.stringify(v)}`);
    if (x.format && y.format !== x.format) out.push(`${ou} : format ${x.format} plus garanti`);
    if (typeof x.additionalProperties === 'object') {
      if (typeof y.additionalProperties === 'object') out.push(...sortie(x.additionalProperties, y.additionalProperties, `${ou}{}`));
      else if (!y.properties) out.push(`${ou}{} : forme plus garantie`);
    }
    for (const [nom, s] of Object.entries(x.properties ?? {})) {
      const suite = y.properties?.[nom];
      if (!suite) out.push(`${ou}.${nom} : champ retiré`);
      else {
        if (x.required?.includes(nom) && !y.required?.includes(nom)) out.push(`${ou}.${nom} : n'est plus toujours présent`);
        out.push(...sortie(s, suite, `${ou}.${nom}`));
      }
    }
    out.push(...cases(x, y, ou, sortie));
    if (x.items && !y.items && !y.prefixItems) out.push(`${ou}[] : forme plus garantie`);
    return out;
  });
}

/** Qui peut appeler la route : plus strict casse un appelant, moins strict ouvre une porte. */
function acces(a: Operation, b: Operation): string[] {
  const out: string[] = [];
  const [avant, apres] = [a['x-wisal-acces'] ?? 'public', b['x-wisal-acces'] ?? 'public'];
  const [ra, rb] = [RANG[avant], RANG[apres]];
  if (ra === undefined || rb === undefined) return avant === apres ? [] : [`accès ${avant} → ${apres}, à relire`];
  if (rb > ra) out.push(`accès restreint (${apres})`);
  else if (rb < ra) out.push(`garde affaiblie (${avant} → ${apres})`);
  else if (avant === 'public, compte reconnu' && apres === 'public') out.push('compte connecté plus reconnu');
  if (ra === rb) {
    const [da, db] = [a['x-wisal-droits'] ?? [], b['x-wisal-droits'] ?? []];
    for (const d of da) if (!db.includes(d)) out.push(`garde affaiblie (droit ${d} retiré)`);
    for (const d of db) if (!da.includes(d)) out.push(`accès restreint (droit ${d})`);
  }
  if (!a['x-wisal-csrf'] && b['x-wisal-csrf']) out.push('accès restreint (jeton CSRF exigé)');
  if (a['x-wisal-csrf'] && !b['x-wisal-csrf']) out.push('garde affaiblie (jeton CSRF plus exigé)');
  return out;
}

export function ruptures(ancien: object, nouveau: object): string[] {
  const [avant, apres] = [ancien, nouveau] as Contrat[] as [Contrat, Contrat];
  const out: string[] = [];
  // Le nom d'un paramètre de chemin ne change rien pour l'appelant
  const forme = (chemin: string) => chemin.replace(/\{\w+\}/g, '{}');
  const nouveaux = new Map(Object.entries(apres.paths ?? {}).map(([c, ops]) => [forme(c), ops]));
  for (const [chemin, ops] of Object.entries(avant.paths ?? {})) {
    for (const [methode, a] of Object.entries(ops)) {
      const cle = `${methode.toUpperCase()} ${chemin}`;
      const b = nouveaux.get(forme(chemin))?.[methode];
      if (!b) {
        out.push(`${cle} : route retirée`);
        continue;
      }
      out.push(...acces(a, b).map((r) => `${cle} : ${r}`));
      const parametres = (o: Operation, ou: string): S => {
        const ps = (o.parameters ?? []).filter((p) => p.in === ou).map((p, i) => ({ ...p, name: ou === 'path' ? String(i + 1) : p.name }));
        return { type: 'object', properties: Object.fromEntries(ps.map((p) => [p.name, p.schema ?? {}])), required: ps.filter((p) => p.required).map((p) => p.name) };
      };
      for (const [ou, nom] of [['path', 'chemin'], ['query', 'requête'], ['header', 'en-tête']] as const) out.push(...entree(parametres(a, ou), parametres(b, ou), `${cle} : ${nom}`));
      const [ca, cb] = [a.requestBody?.content ?? {}, b.requestBody?.content ?? {}];
      if (!Object.keys(ca).length) for (const { schema } of Object.values(cb).slice(0, 1)) out.push(...corpsNouveau(schema ?? {}, `${cle} : corps`));
      else if (!Object.keys(cb).length) out.push(`${cle} : corps retiré`);
      else
        for (const [format, { schema }] of Object.entries(ca)) {
          if (!cb[format]) out.push(`${cle} : corps ${format} refusé`);
          else out.push(...entree(schema ?? {}, cb[format].schema ?? {}, `${cle} : corps`));
        }
      for (const [statut, r] of Object.entries(a.responses ?? {})) {
        const garantie = r.content?.['application/json']?.schema;
        if (!garantie) continue;
        const suite = b.responses?.[statut]?.content?.['application/json']?.schema;
        out.push(...(suite ? sortie(garantie, suite, `${cle} : réponse ${statut}`) : [`${cle} : réponse ${statut} : schéma retiré`]));
      }
    }
  }
  return [...new Set(out)];
}

/** Corps décrit pour la première fois : l'appelant n'envoyait rien, seuls les champs obligatoires le gênent. */
const corpsNouveau = (schema: S, ou: string): string[] => {
  const choix = variantes(schema).map((v) => (types(v).some((t) => t !== 'object') ? [`${ou} : devenu obligatoire`] : (v.required ?? []).map((nom) => `${ou}.${nom} : devenu obligatoire`)));
  return choix.sort((x, y) => x.length - y.length)[0] ?? [];
};
