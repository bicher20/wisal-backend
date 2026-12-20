/**
 * Messages d'erreur métier visibles par l'utilisateur (« rien en dur ») : extraction depuis le code.
 *
 * Lit tous les `AppError.xxx(...)` / `new AppError(...)` / `vmsg(...)` (messages de validation) de `src/` et (re)génère
 * `src/modules/content/errors.generated.ts` : un message = une clé du dictionnaire (groupe « Messages d'erreur »),
 * avec le texte actuel comme valeur par défaut. Les codes d'erreur ne changent pas.
 *
 *   npx tsx scripts/errors-extract.ts          vérifie (code de sortie 1 si le fichier généré n'est plus à jour)
 *   npx tsx scripts/errors-extract.ts --write  régénère le fichier
 *
 * Messages acceptés : texte littéral, condition entre deux textes littéraux, ou gabarit `fmt('… {x} …', { x })`.
 * Un message construit autrement (`${…}`, variable) est refusé : le transformer en `fmt(...)`, ou justifier l'exception par
 * un commentaire « // erreur-dynamique : raison » sur la ligne précédente (message de validation technique, écran équipe).
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'src/modules/content/errors.generated.ts');

/** Messages par défaut des raccourcis d'AppError (src/shared/utils/AppError.ts). */
const DEFAULTS: Record<string, { code: string; message: string }> = {
  unauthorized: { code: 'UNAUTHORIZED', message: 'Authentification requise.' },
  forbidden: { code: 'FORBIDDEN', message: 'Accès refusé.' },
  notFound: { code: 'NOT_FOUND', message: 'Ressource introuvable.' },
  tooMany: { code: 'TOO_MANY_REQUESTS', message: 'Trop de tentatives. Réessayez plus tard.' },
};
const FIXED_CODE: Record<string, string> = { unauthorized: 'UNAUTHORIZED', forbidden: 'FORBIDDEN', notFound: 'NOT_FOUND', tooMany: 'TOO_MANY_REQUESTS' };

export type ErrorMessage = { key: string; codes: string[]; message: string; vars: string[]; modules: string[] };
type Found = { code: string; message: string; module: string };

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return files(p);
    return e.name.endsWith('.ts') && !e.name.endsWith('.d.ts') && !e.name.endsWith('.generated.ts') ? [p] : [];
  });
}

const moduleOf = (file: string) => {
  const rel = path.relative(path.join(ROOT, 'src'), file).split(path.sep);
  return rel[0] === 'modules' ? rel[1]! : rel[0] === 'shared' ? 'commun' : rel[0]!.replace(/\.ts$/, '');
};

/** Textes possibles d'une expression de message ; `null` si le message n'est pas lisible statiquement. */
function messages(e: ts.Expression): string[] | null {
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return [e.text];
  if (ts.isParenthesizedExpression(e)) return messages(e.expression);
  if (ts.isConditionalExpression(e)) {
    const a = messages(e.whenTrue);
    const b = messages(e.whenFalse);
    return a && b ? [...a, ...b] : null;
  }
  if (ts.isCallExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === 'fmt') {
    const t = e.arguments[0];
    return t && (ts.isStringLiteral(t) || ts.isNoSubstitutionTemplateLiteral(t)) ? [t.text] : null;
  }
  return null;
}

export function extract(): { found: Found[]; problems: string[] } {
  const found: Found[] = [];
  const problems: string[] = [];
  for (const file of files(path.join(ROOT, 'src'))) {
    const src = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const where = (n: ts.Node) => `${path.relative(ROOT, file)}:${src.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
    const add = (node: ts.Node, code: ts.Expression | string | undefined, msg: ts.Expression | undefined, fallback?: string) => {
      const c = typeof code === 'string' ? code : code && ts.isStringLiteral(code) ? code.text : null;
      if (!c) return problems.push(`${where(node)} : code d'erreur non littéral`);
      const ms = msg ? messages(msg) : fallback !== undefined ? [fallback] : null;
      // Exception justifiée sur la ligne précédente : « // erreur-dynamique : raison » (message de validation, écran équipe…)
      const line = src.getLineAndCharacterOfPosition(node.getStart()).line;
      const prev = src.text.split('\n')[line - 1] ?? '';
      if (!ms && /erreur-dynamique\s*:/.test(prev)) return;
      if (!ms) return problems.push(`${where(node)} : message non littéral (utiliser fmt('… {x} …', { x }))`);
      for (const m of ms) found.push({ code: c, message: m, module: moduleOf(file) });
    };
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ts.isIdentifier(n.expression.expression) && n.expression.expression.text === 'AppError') {
        const m = n.expression.name.text;
        if (m === 'badRequest' || m === 'conflict') add(n, n.arguments[0], n.arguments[1]);
        else if (m in FIXED_CODE) add(n, FIXED_CODE[m], n.arguments[0], DEFAULTS[m]!.message);
      } else if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'vmsg') {
        // Messages de validation (shared/validation/zod-fr.ts, errorHandler) : modifiables comme les erreurs métier
        add(n, 'VALIDATION_ERROR', n.arguments[0]);
      } else if (ts.isNewExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'AppError' && !file.endsWith(path.join('utils', 'AppError.ts'))) {
        add(n, n.arguments?.[1], n.arguments?.[2]);
      }
      ts.forEachChild(n, visit);
    };
    visit(src);
  }
  return { found, problems };
}

/** Clé stable : empreinte du texte par défaut (un texte identique utilisé à plusieurs endroits = une seule clé). */
export const errorKey = (message: string) => `erreur.${createHash('sha256').update(message).digest('hex').slice(0, 10)}`;

export function build(found: Found[]): ErrorMessage[] {
  const by = new Map<string, ErrorMessage>();
  for (const f of found) {
    const e = by.get(f.message) ?? { key: errorKey(f.message), codes: [], message: f.message, vars: [...new Set([...f.message.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!))], modules: [] };
    if (!e.codes.includes(f.code)) e.codes.push(f.code);
    if (!e.modules.includes(f.module)) e.modules.push(f.module);
    by.set(f.message, e);
  }
  return [...by.values()].map((e) => ({ ...e, codes: e.codes.sort(), modules: e.modules.sort() })).sort((a, b) => a.modules[0]!.localeCompare(b.modules[0]!) || a.message.localeCompare(b.message, 'fr'));
}

export function render(list: ErrorMessage[]): string {
  return `// Fichier généré par scripts/errors-extract.ts --write : ne pas modifier à la main.
// Messages d'erreur métier (AppError) avec leur texte par défaut ; modifiables dans l'admin (Libellés et listes > Messages d'erreur).
export type GeneratedError = { key: string; codes: string[]; message: string; vars: string[]; modules: string[] };

export const ERROR_MESSAGES: GeneratedError[] = [
${list.map((e) => `  ${JSON.stringify(e)},`).join('\n')}
];
`;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { found, problems } = extract();
  if (problems.length) {
    process.stderr.write(`Messages d'erreur non extractibles :\n${problems.join('\n')}\n`);
    process.exit(1);
  }
  const text = render(build(found));
  if (process.argv.includes('--write')) {
    writeFileSync(OUT, text);
    process.stdout.write(`errors-extract : ${build(found).length} messages écrits\n`);
  } else {
    let current = '';
    try {
      current = readFileSync(OUT, 'utf8');
    } catch {
      /* absent */
    }
    if (current !== text) {
      process.stderr.write('errors-extract : src/modules/content/errors.generated.ts n’est plus à jour (lancer avec --write)\n');
      process.exit(1);
    }
    process.stdout.write(`errors-extract : ${build(found).length} messages, fichier à jour\n`);
  }
}
