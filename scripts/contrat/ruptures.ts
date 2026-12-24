/**
 * Compare deux contrats et liste ce qui casse un site ou un admin écrit pour l'ancien : route, champ ou valeur retirés, champ
 * devenu obligatoire, type changé, accès restreint ; pour une réponse vérifiée, champ retiré ou devenu facultatif.
 * Non signalé : une limite de longueur ou de montant durcie, un droit d'équipe remplacé par un autre.
 */
type S = { type?: string | string[]; enum?: unknown[]; const?: unknown; properties?: Record<string, S>; required?: string[]; items?: S; anyOf?: S[]; oneOf?: S[]; title?: string };
type Contenu = Record<string, { schema?: S }>;
type Operation = { 'x-wisal-acces'?: string; parameters?: { name: string; in: string; required?: boolean; schema?: S }[]; requestBody?: { content: Contenu }; responses?: Record<string, { content?: Contenu }> };
type Contrat = { paths?: Record<string, Record<string, Operation>> };

const RANG: Record<string, number> = { public: 0, 'public, compte reconnu': 0, compte: 1, equipe: 2 };
const variantes = (s: S): S[] => s.anyOf ?? s.oneOf ?? [s];
const valeurs = (s: S): unknown[] | undefined => s.enum ?? ('const' in s ? [s.const] : undefined);
const types = (s: S): string[] => [s.type ?? []].flat();
const accepte = (large: string[], t: string) => !large.length || large.includes(t) || (t === 'integer' && large.includes('number'));

/** Chaque variante de `a` doit trouver sa place dans `b` ; sinon, les écarts avec la variante la plus proche. */
function parVariante(a: S, b: S, comparer: (x: S, y: S) => string[]): string[] {
  return variantes(a).flatMap((va) => {
    const memeTitre = variantes(b).filter((vb) => va.title && vb.title === va.title);
    const essais = (memeTitre.length ? memeTitre : variantes(b)).map((vb) => comparer(va, vb));
    return essais.sort((x, y) => x.length - y.length)[0] ?? [];
  });
}

/** Tout ce que l'ancien contrat permettait d'envoyer doit encore être accepté. */
function entree(a: S, b: S, ou: string): string[] {
  return parVariante(a, b, (x, y) => {
    const out: string[] = [];
    const change = types(x).filter((t) => !accepte(types(y), t));
    if (change.length) return [`${ou} : type ${change.join(' ou ')} refusé`];
    const [vx, vy] = [valeurs(x), valeurs(y)];
    if (vy && !vx && types(x).length) out.push(`${ou} : limité à une liste de valeurs`);
    if (vx && vy) for (const v of vx) if (!vy.includes(v)) out.push(`${ou} : valeur ${JSON.stringify(v)} retirée`);
    for (const [nom, s] of Object.entries(x.properties ?? {})) {
      const suite = y.properties?.[nom];
      if (suite) out.push(...entree(s, suite, `${ou}.${nom}`));
      else if (y.properties) out.push(`${ou}.${nom} : champ retiré`);
    }
    for (const nom of y.required ?? []) if (!x.required?.includes(nom)) out.push(`${ou}.${nom} : devenu obligatoire`);
    if (x.items && y.items) out.push(...entree(x.items, y.items, `${ou}[]`));
    return out;
  });
}

/** Tout ce que l'ancien contrat garantissait dans une réponse doit encore s'y trouver. */
function sortie(a: S, b: S, ou: string): string[] {
  return parVariante(b, a, (y, x) => {
    const change = types(y).filter((t) => !accepte(types(x), t));
    if (change.length) return [`${ou} : peut maintenant valoir ${change.join(' ou ')}`];
    const out: string[] = [];
    for (const [nom, s] of Object.entries(x.properties ?? {})) {
      const suite = y.properties?.[nom];
      if (!suite) out.push(`${ou}.${nom} : champ retiré`);
      else {
        if (x.required?.includes(nom) && !y.required?.includes(nom)) out.push(`${ou}.${nom} : n'est plus toujours présent`);
        out.push(...sortie(s, suite, `${ou}.${nom}`));
      }
    }
    if (x.items && y.items) out.push(...sortie(x.items, y.items, `${ou}[]`));
    return out;
  });
}

export function ruptures(avant: Contrat, apres: Contrat): string[] {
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
      if ((RANG[b['x-wisal-acces'] ?? ''] ?? 0) > (RANG[a['x-wisal-acces'] ?? ''] ?? 0)) out.push(`${cle} : accès restreint (${b['x-wisal-acces']})`);
      const requete = (o: Operation): S => {
        const ps = (o.parameters ?? []).filter((p) => p.in === 'query');
        return { type: 'object', properties: Object.fromEntries(ps.map((p) => [p.name, p.schema ?? {}])), required: ps.filter((p) => p.required).map((p) => p.name) };
      };
      out.push(...entree(requete(a), requete(b), `${cle} : requête`));
      const [ca, cb] = [a.requestBody?.content ?? {}, b.requestBody?.content ?? {}];
      if (!Object.keys(ca).length) for (const { schema } of Object.values(cb).slice(0, 1)) out.push(...entree({ type: 'object', properties: {} }, schema ?? {}, `${cle} : corps`));
      else if (Object.keys(cb).length) {
        for (const [format, { schema }] of Object.entries(ca)) {
          if (!cb[format]) out.push(`${cle} : corps ${format} refusé`);
          else out.push(...entree(schema ?? {}, cb[format].schema ?? {}, `${cle} : corps`));
        }
      }
      for (const [statut, r] of Object.entries(a.responses ?? {})) {
        const ancien = r.content?.['application/json']?.schema;
        if (!ancien) continue;
        const nouveau = b.responses?.[statut]?.content?.['application/json']?.schema;
        out.push(...(nouveau ? sortie(ancien, nouveau, `${cle} : réponse ${statut}`) : [`${cle} : réponse ${statut} : schéma retiré`]));
      }
    }
  }
  return [...new Set(out)];
}
