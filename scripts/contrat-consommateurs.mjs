/**
 * Contrôle croisé : chaque appel d'API du site ou de l'admin (chemin et méthode) existe-t-il dans api.contrat.json ?
 *
 *   node scripts/contrat-consommateurs.mjs <api.contrat.json> <racine du site ou de l'admin> [--detail]
 *
 * Lecture seule du code TypeScript (src/, tests exclus), sans l'exécuter ni installer ses dépendances. Les chemins sont suivis à
 * travers constantes, conditions, paramètres de fonctions et attributs de composants. Ce qui ne peut pas être suivi est compté et
 * listé avec --detail, jamais présenté comme vérifié ; quand seul le type d'un paramètre donne ses valeurs (« renew » ou « archive »),
 * une valeur connue suffit. Limite : fonction renommée à l'import, ou passée à un composant enfant, non suivie. Code de sortie : 1 si un appel n'a pas de route, 2 si rien n'a été lu.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

// TypeScript du dépôt de ce script, sinon celui du dossier courant (contrôle lancé depuis la CI du site ou de l'admin)
function chargerTypeScript() {
  for (const base of [import.meta.url, pathToFileURL(path.join(process.cwd(), 'x.js')).href]) {
    try {
      return createRequire(base)('typescript');
    } catch {
      /* suivant */
    }
  }
  throw new Error('typescript introuvable : npm ci dans ce dépôt ou dans le dossier courant');
}
const ts = chargerTypeScript();

/** Fonctions qui appellent l'API avec le chemin en premier argument. Valeur : méthode imposée, sinon lue dans les options. */
const APPELS = { clientFetch: null, supplyFetch: null, api: null, apiResponse: null, apiWithNewFields: null, fetch: null, serverGet: 'GET', download: 'GET', openSignedLink: 'GET' };
/** Fichiers qui définissent ces fonctions : un chemin reçu en paramètre y est vérifié chez les appelants. */
const DEFINITIONS = /[\\/]lib[\\/](api|session-refresh|supply[\\/]client)\.tsx?$/;
const LIMITE = 60;
const INCONNU = '{}';

function fichiers(dossier) {
  return readdirSync(dossier, { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.tsx?$/.test(f) && !/(\.test\.|\.d\.ts$|__tests__|[\\/]test[\\/])/.test(f))
    .map((f) => path.join(dossier, f));
}

export function relever(racine) {
  const src = existsSync(path.join(racine, 'src')) ? path.join(racine, 'src') : racine;
  const sources = fichiers(src).map((f) => ts.createSourceFile(f, readFileSync(f, 'utf8'), ts.ScriptTarget.Latest, true, f.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS));
  const appelsDe = new Map(); // nom de fonction → appels
  const balises = new Map(); // composant → attributs JSX
  const constantes = new Map(); // constante exportée → déclaration
  const types = new Map(); // alias de type → définition
  const noter = (table, cle, v) => table.set(cle, [...(table.get(cle) ?? []), v]);
  const parcourir = (n, f) => {
    f(n);
    ts.forEachChild(n, (c) => parcourir(c, f));
  };
  for (const s of sources)
    parcourir(s, (n) => {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) noter(appelsDe, n.expression.text, n);
      if ((ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && ts.isIdentifier(n.tagName)) noter(balises, n.tagName.text, n.attributes);
      if (ts.isTypeAliasDeclaration(n)) types.set(n.name.text, n.type);
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && n.parent.parent.parent === s) noter(constantes, n.name.text, n);
    });

  /** Enveloppes sans effet sur les appels : parenthèses, « as », useCallback(fonction, […]). */
  const enveloppe = (n) => ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isSatisfiesExpression(n);
  const memorise = (n) => ts.isCallExpression(n) && /^(React\.)?useCallback$/.test(n.expression.getText());
  function fonctionDe(e) {
    while (e && (enveloppe(e) || memorise(e))) e = enveloppe(e) ? e.expression : e.arguments[0];
    return e && (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) ? e : undefined;
  }
  function nomDe(fn) {
    if (ts.isFunctionDeclaration(fn)) return fn.name?.text;
    let p = fn.parent;
    while (enveloppe(p) || memorise(p)) p = p.parent;
    return ts.isVariableDeclaration(p) && ts.isIdentifier(p.name) && fonctionDe(p.initializer) === fn ? p.name.text : fn.name?.text;
  }

  /** Déclaration visible d'un nom : constante, paramètre ou champ de paramètre, du plus proche au plus large. */
  function declaration(id) {
    for (let p = id.parent; p; p = p.parent) {
      if (ts.isFunctionLike(p))
        for (const [i, param] of p.parameters.entries()) {
          if (ts.isIdentifier(param.name) && param.name.text === id.text) return { fn: p, i, type: param.type, defaut: param.initializer };
          if (ts.isObjectBindingPattern(param.name)) for (const e of param.name.elements) if (ts.isIdentifier(e.name) && e.name.text === id.text) return { fn: p, i, type: param.type, champ: (e.propertyName ?? e.name).text, defaut: e.initializer };
        }
      if (ts.isBlock(p) || ts.isSourceFile(p))
        for (const st of p.statements) if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && d.name.text === id.text && d.initializer) return { init: d.initializer };
    }
    const ailleurs = constantes.get(id.text) ?? [];
    return ailleurs.length === 1 ? { init: ailleurs[0].initializer } : undefined;
  }

  /** `'a' | 'b'` écrit dans le type d'un paramètre (ou d'un champ de son objet) : une des valeurs, sans savoir laquelle. */
  function choixDuType(type, champ) {
    while (type && ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && types.has(type.typeName.text)) type = types.get(type.typeName.text);
    if (champ) {
      const membre = type && ts.isTypeLiteralNode(type) ? type.members.find((m) => m.name && ts.isIdentifier(m.name) && m.name.text === champ) : undefined;
      return choixDuType(membre?.type);
    }
    const parts = type && ts.isUnionTypeNode(type) ? type.types : type ? [type] : [];
    return parts.length && parts.every((x) => ts.isLiteralTypeNode(x) && ts.isStringLiteral(x.literal)) ? parts.map((x) => x.literal.text) : undefined;
  }
  /** `(['a', 'b'] as const).map((x) => …)` : x vaut chaque élément. */
  function tableauParcouru({ fn, i, champ }) {
    const appel = fn.parent;
    if (i !== 0 || champ || !ts.isCallExpression(appel) || !ts.isPropertyAccessExpression(appel.expression) || !['map', 'forEach', 'flatMap'].includes(appel.expression.name.text)) return undefined;
    let t = appel.expression.expression;
    while (ts.isParenthesizedExpression(t) || ts.isAsExpression(t)) t = t.expression;
    return ts.isArrayLiteralExpression(t) ? [...t.elements] : undefined;
  }

  /** Textes possibles d'une expression ; INCONNU remplace une partie non lisible. Vide : `undefined` écrit tel quel. */
  function textes(e, vus = new Set()) {
    if (!e || vus.has(e) || vus.size > 40) return [INCONNU];
    const suite = new Set(vus).add(e);
    const t = (x) => textes(x, suite);
    if (ts.isStringLiteralLike(e)) return [e.text];
    if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e)) return t(e.expression);
    if (ts.isConditionalExpression(e)) return [...t(e.whenTrue), ...t(e.whenFalse)];
    if (ts.isTemplateExpression(e)) return e.templateSpans.reduce((acc, sp) => combiner(acc, t(sp.expression).map((v) => v + sp.literal.text)), [e.head.text]);
    if (ts.isBinaryExpression(e)) {
      const op = e.operatorToken.kind;
      if (op === ts.SyntaxKind.PlusToken) return combiner(t(e.left), t(e.right));
      if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) return [...t(e.left), ...t(e.right)];
      if (op === ts.SyntaxKind.AmpersandAmpersandToken) return t(e.right);
    }
    if (ts.isIdentifier(e)) {
      if (e.text === 'undefined') return [];
      const d = declaration(e);
      if (!d) return [INCONNU];
      if (d.init) return t(d.init);
      const parcouru = tableauParcouru(d);
      if (parcouru) return parcouru.flatMap(t);
      const choix = choixDuType(d.type, d.champ);
      if (choix) return [`{${choix.join('|')}}`];
      const recus = arguments_(d);
      const valeurs = recus.flatMap((x) => (x ? t(x) : []));
      if (d.defaut) valeurs.push(...t(d.defaut));
      return valeurs.length ? [...new Set(valeurs)] : [INCONNU];
    }
    if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression)) {
      const choix = choixDuType(declaration(e.expression)?.type, e.name.text);
      if (choix) return [`{${choix.join('|')}}`];
    }
    // new URL(chemin, base), withQuery(chemin, …), url(chemin) : le chemin est le premier argument
    if ((ts.isNewExpression(e) || ts.isCallExpression(e)) && e.arguments?.length) {
      const chemins = t(e.arguments[0]).filter((v) => v.includes('/api/'));
      if (chemins.length) return chemins;
    }
    return [INCONNU];
  }
  const combiner = (a, b) => {
    const r = [...new Set(a.flatMap((x) => (b.length ? b : ['']).map((y) => x + y)))];
    return r.length > LIMITE ? [...new Set(a.map((x) => x + INCONNU))].slice(0, LIMITE) : r;
  };
  /** Fichier qui a sa propre fonction, ou constante, de ce nom : ses appels ne visent pas celle d'un autre fichier. */
  const aLaSienne = (s, nom) => s.statements.some((st) => (ts.isFunctionDeclaration(st) && st.name?.text === nom) || (ts.isVariableStatement(st) && st.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === nom)));
  /** Fonction de ce nom déclarée dans un bloc autour de l'appel (`const post = …` dans un composant) : elle cache toutes les autres. */
  function fonctionLocale(appel, nom) {
    for (let p = appel.parent; p && !ts.isSourceFile(p); p = p.parent) {
      if (!ts.isBlock(p)) continue;
      for (const st of p.statements) {
        if (ts.isFunctionDeclaration(st) && st.name?.text === nom) return st;
        const d = ts.isVariableStatement(st) ? st.declarationList.declarations.find((x) => ts.isIdentifier(x.name) && x.name.text === nom) : undefined;
        const fn = fonctionDe(d?.initializer);
        if (fn) return fn;
      }
    }
    return undefined;
  }
  /** Appels qui visent vraiment cette fonction : deux fichiers peuvent en avoir chacun une du même nom (`post`). */
  function appelants(fn, nom) {
    return (appelsDe.get(nom) ?? []).filter((c) => {
      const locale = fonctionLocale(c, nom);
      return locale ? locale === fn : c.getSourceFile() === fn.getSourceFile() || !aLaSienne(c.getSourceFile(), nom);
    });
  }
  /** Expressions passées par les appelants pour un paramètre (ou un champ de son objet, attributs JSX compris). */
  function arguments_({ fn, i, champ }) {
    const nom = nomDe(fn);
    if (!nom) return [];
    const champDe = (objet) => {
      const p = objet && ts.isObjectLiteralExpression(objet) ? objet.properties.find((x) => x.name && ts.isIdentifier(x.name) && x.name.text === champ) : undefined;
      return p ? (ts.isPropertyAssignment(p) ? p.initializer : p.name) : undefined;
    };
    const parAppel = appelants(fn, nom).map((c) => (champ ? champDe(c.arguments[i]) : c.arguments[i]));
    const parBalise = champ && i === 0 ? (balises.get(nom) ?? []).map((attrs) => attrs.properties.find((a) => ts.isJsxAttribute(a) && a.name.text === champ)?.initializer).map((v) => (v && ts.isJsxExpression(v) ? v.expression : v)) : [];
    return [...parAppel, ...parBalise];
  }

  function methodes(options) {
    if (!options) return ['GET'];
    if (!ts.isObjectLiteralExpression(options)) {
      const d = ts.isIdentifier(options) ? declaration(options) : undefined;
      if (d?.init) return methodes(d.init);
      const recus = d?.fn ? arguments_(d) : [];
      return recus.length ? [...new Set(recus.flatMap((o) => methodes(o)))] : null;
    }
    const champ = (nom) => options.properties.find((p) => p.name && ts.isIdentifier(p.name) && p.name.text === nom);
    const m = champ('method');
    if (m) {
      const v = textes(ts.isPropertyAssignment(m) ? m.initializer : m.name).map((x) => x.toUpperCase());
      return v.length && v.every((x) => /^[A-Z]+$/.test(x)) ? [...new Set(v)] : null;
    }
    if (options.properties.some(ts.isSpreadAssignment)) return null;
    return champ('body') || champ('form') ? ['POST'] : ['GET'];
  }

  const releves = [];
  const nonLus = [];
  for (const s of sources) {
    const definition = DEFINITIONS.test(s.fileName);
    const ou = (n) => `${path.relative(racine, s.fileName).replaceAll('\\', '/')}:${s.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
    const lus = new Set();
    parcourir(s, (n) => {
      const nom = ts.isCallExpression(n) && ts.isIdentifier(n.expression) ? n.expression.text : undefined;
      if (!nom || !(nom in APPELS) || !n.arguments.length || (definition && !n.arguments[0].getText().includes('/api/'))) return;
      parcourir(n.arguments[0], (x) => lus.add(x));
      const lisibles = textes(n.arguments[0]);
      const chemins = lisibles.filter((c) => c.includes('/api/')).map((c) => c.slice(c.indexOf('/api/')));
      // Adresse entièrement lue et hors de l'API : rien à vérifier. Sinon, comptée comme non lue
      if (!chemins.length) return void (lisibles.some((c) => c.includes(INCONNU)) && nonLus.push(`${ou(n)} ${nom}(${n.arguments[0].getText().slice(0, 60)})`));
      const m = APPELS[nom] ? [APPELS[nom]] : methodes(n.arguments[1]);
      const uniques = new Set(chemins);
      // `id ? PATCH /x/{id} : POST /x` : chemin et méthode changent ensemble, une méthode connue par chemin suffit
      for (const chemin of uniques) releves.push({ chemin, methodes: m, ou: ou(n), liees: uniques.size > 1 && (m?.length ?? 0) > 1 });
    });
    // Autres mentions : liens (GET), chemins passés à un composant ou rangés dans une table (méthode inconnue)
    parcourir(s, (n) => {
      if (lus.has(n) || !(ts.isStringLiteralLike(n) || ts.isTemplateExpression(n)) || ts.isTemplateExpression(n.parent?.parent ?? n)) return;
      for (const t of new Set(textes(n))) {
        const m = /^(?:https?:\/\/[^/]+|\{\})?(\/api\/.+)$/.exec(t);
        if (!m) continue;
        let p = n.parent;
        while (ts.isConditionalExpression(p) || ts.isParenthesizedExpression(p) || ts.isJsxExpression(p)) p = p.parent;
        const lien = ts.isJsxAttribute(p) && ['href', 'action', 'src'].includes(p.name.text) && /^[a-z]/.test(p.parent.parent.tagName.getText());
        releves.push({ chemin: m[1], methodes: lien ? ['GET'] : null, ou: ou(n), mention: !lien });
      }
    });
  }
  return { releves, nonLus, fichiers: sources.length };
}

/** Compare les relevés au contrat. Une mention sans méthode peut aussi être le début d'une route (base d'adresse). */
export function comparer(contrat, releves) {
  const routes = Object.entries(contrat.paths).map(([p, ops]) => {
    const libres = Object.values(ops).some((o) => o.parameters?.some((x) => x['x-wisal-plusieurs-segments']));
    return { segments: p.split('/').slice(1), methodes: Object.keys(ops).map((m) => m.toUpperCase()), libres };
  });
  // Une partie illisible tient lieu d'identifiant : elle ne désigne jamais une route au nom fixe, sinon retirer
  // /jobs/{slug} passerait inaperçu tant que /jobs/for-me existe
  const echappe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const segment = (route, appel) => {
    if (/^\{\w+\}$/.test(route)) return true;
    if (appel === INCONNU) return false;
    return new RegExp(`^${appel.split(/(\{[^}]*\})/).map((x) => (x === INCONNU ? '.*' : x.startsWith('{') ? `(?:${x.slice(1, -1).split('|').map(echappe).join('|')})` : echappe(x))).join('')}$`).test(route);
  };
  const convient = (r, segs, prefixe) => (segs.length === r.segments.length || (prefixe && segs.length < r.segments.length) || (r.libres && segs.length > r.segments.length)) && r.segments.slice(0, segs.length).every((x, i) => segment(x, segs[i]));
  const absents = [];
  let sansMethode = 0;
  for (const r of releves) {
    // Requête retirée ; « /api/x${suite} » : la partie collée au dernier segment est une requête
    const segs = r.chemin.split(/[?#]/)[0].replace(/([^/{}])(\{\})+$/, '$1').replace(/(\{[^}]+\})(\{\})+$/, '$1').replace(/(\{\})+/g, INCONNU).replace(/\/$/, '').split('/').slice(1);
    const candidats = routes.filter((x) => convient(x, segs, r.mention));
    const chemin = `/${segs.join('/')}`;
    if (!candidats.length) absents.push({ ...r, chemin, raison: 'chemin inconnu' });
    else if (!r.methodes) sansMethode++;
    else {
      const connues = new Set(candidats.flatMap((c) => c.methodes));
      if (r.liees && r.methodes.some((m) => connues.has(m))) continue;
      for (const m of r.methodes) if (!connues.has(m)) absents.push({ ...r, chemin, raison: `méthode ${m} inconnue (${[...connues].join(', ')})` });
    }
  }
  return { absents, sansMethode };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dire = (texte) => process.stdout.write(`${texte}\n`);
  const [contrat, racine] = process.argv.slice(2);
  if (!contrat || !racine || !existsSync(racine)) {
    dire('usage : node scripts/contrat-consommateurs.mjs <api.contrat.json> <racine> [--detail]');
    process.exit(2);
  }
  const { releves, nonLus, fichiers: n } = relever(racine);
  const { absents, sansMethode } = comparer(JSON.parse(readFileSync(contrat, 'utf8')), releves);
  const appels = releves.filter((r) => !r.mention);
  dire(`${n} fichiers, ${appels.length} appels et liens relevés, ${releves.length - appels.length} autres mentions d'un chemin ; méthode non lisible : ${sansMethode} ; appels au chemin non lisible : ${nonLus.length}`);
  if (process.argv.includes('--detail')) for (const x of [...nonLus.map((y) => `chemin non lisible : ${y}`), ...appels.filter((r) => !r.methodes).map((r) => `méthode non lisible : ${r.ou} ${r.chemin}`)]) dire(`  ${x}`);
  for (const a of absents) dire(`SANS ROUTE  ${a.ou}  ${a.methodes?.join('/') ?? '?'} ${a.chemin} : ${a.raison}`);
  if (!appels.length) {
    dire('Aucun appel relevé : dossier ou extraction en défaut');
    process.exit(2);
  }
  dire(absents.length ? `APPELS_SANS_ROUTE ${absents.length}` : 'APPELS_CONNUS_DU_CONTRAT');
  process.exit(absents.length ? 1 : 0);
}
