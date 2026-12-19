import { escapeHtml } from './design/components.js';
import { renderShell } from './design/shell.js';
import { htmlToText } from './design/text.js';

/**
 * Moteur des modèles d'e-mails modifiables (Contenus → E-mails automatiques, Automatisations).
 *
 * Syntaxe (documentée dans l'éditeur de l'admin) :
 * - `{{nom}}` : valeur insérée (échappée) ; les variables dont le nom finit par `Html` sont des fragments construits
 *   et échappés par le code (listes, tableaux) ;
 * - `{{#nom}}…{{/nom}}` : passage affiché seulement si la variable a une valeur ; `{{^nom}}…{{/nom}}` : seulement si elle
 *   est vide (même principe que Mustache/Handlebars, utilisés par Postmark, SendGrid, Customer.io) ;
 * - `{{bouton}}` : emplacement du bouton (texte du bouton réglé à part ; lien fixé par le code). Sans `{{bouton}}`,
 *   le bouton est placé à la fin du texte.
 * Un paragraphe resté vide (passage masqué) est retiré.
 */
export type TemplateParts = { subject: string; preheader?: string | null | undefined; body: string; buttonLabel?: string | null | undefined };
export type TemplateVars = Record<string, string | number | null | undefined>;

const SECTION = /\{\{([#^])\s*(\w+)\s*\}\}([\s\S]*?)\{\{\/\s*\2\s*\}\}/g;
const VAR = /\{\{\s*(\w+)\s*\}\}/g;
const BUTTON = /\{\{\s*bouton\s*\}\}/g;

const str = (v: TemplateVars[string]) => (v === null || v === undefined ? '' : String(v));

/** Applique les passages conditionnels (imbrication possible, de l'intérieur vers l'extérieur). */
export function applySections(s: string, vars: TemplateVars): string {
  let prev: string;
  let out = s;
  do {
    prev = out;
    out = out.replace(SECTION, (_m, kind: string, k: string, inner: string) => {
      const on = str(vars[k]) !== '';
      return (kind === '#' ? on : !on) ? inner : '';
    });
  } while (out !== prev);
  return out;
}

/** Remplace les variables ; `escape` : valeurs échappées pour le HTML (sauf fragments *Html). Variable inconnue → vide. */
export function fillVars(s: string, vars: TemplateVars, escape: boolean): string {
  return s.replace(VAR, (_m, k: string) => {
    const v = str(vars[k]);
    return escape && !k.endsWith('Html') ? escapeHtml(v) : v;
  });
}

/** Texte simple (objet, préheader, texte du bouton, cloche) : passages puis variables, espaces normalisés. */
export const fillText = (s: string, vars: TemplateVars) => fillVars(applySections(s, vars), vars, false).replace(/\s+/g, ' ').trim();

/** Corps HTML d'un modèle (avant l'enveloppe commune). */
export function renderBody(parts: TemplateParts, vars: TemplateVars, buttonUrl?: string | null): string {
  let body = applySections(parts.body, vars);
  const label = parts.buttonLabel ? fillText(parts.buttonLabel, vars) : '';
  const url = buttonUrl ? fillText(buttonUrl, vars) : '';
  const button = label && url ? `<a href="${escapeHtml(url)}">${escapeHtml(label)}</a>` : '';
  if (BUTTON.test(body)) body = body.replace(BUTTON, button);
  else if (button) body += `<p>${button}</p>`;
  BUTTON.lastIndex = 0;
  return fillVars(body, vars, true).replace(/<p\b[^>]*>\s*<\/p>\s*/gi, '');
}

/** E-mail complet : objet, HTML dans l'enveloppe commune (logo, mise en page, mode sombre), version texte. */
export function renderTemplate(parts: TemplateParts, vars: TemplateVars, opts: { buttonUrl?: string | null | undefined; homeUrl: string; clean?: ((html: string) => string) | undefined }) {
  let body = renderBody(parts, vars, opts.buttonUrl);
  if (opts.clean) body = opts.clean(body);
  const subject = fillText(parts.subject, vars);
  const preheader = parts.preheader ? fillText(parts.preheader, vars) : undefined;
  return { subject, html: renderShell({ subject, bodyHtml: body, preheader, homeUrl: opts.homeUrl }), text: htmlToText(body) };
}

/** Variables utilisées par un texte (noms des `{{x}}`, `{{#x}}`, `{{^x}}`), hors `{{bouton}}`. */
export function usedVars(s: string): Set<string> {
  const out = new Set<string>();
  for (const m of s.matchAll(/\{\{\s*[#^/]?\s*(\w+)\s*\}\}/g)) if (m[1] !== 'bouton') out.add(m[1]!);
  return out;
}

/** Erreurs de syntaxe : passages non refermés ou mal imbriqués, accolades isolées. */
export function syntaxErrors(s: string): string[] {
  const errors: string[] = [];
  const stack: string[] = [];
  for (const m of s.matchAll(/\{\{\s*([#^/]?)\s*(\w*)\s*\}\}/g)) {
    const [, kind, name] = m;
    if (!name) errors.push('Variable vide : « {{}} ».');
    else if (kind === '#' || kind === '^') stack.push(name);
    else if (kind === '/') {
      const open = stack.pop();
      if (open !== name) errors.push(open ? `Passage « ${open} » refermé par « {{/${name}}} ».` : `« {{/${name}}} » sans « {{#${name}}} » correspondant.`);
    }
  }
  for (const n of stack) errors.push(`Passage « {{#${n}}} » non refermé (ajoutez « {{/${n}}} »).`);
  const stripped = s.replace(/\{\{\s*[#^/]?\s*\w*\s*\}\}/g, '');
  if (/\{\{|\}\}/.test(stripped)) errors.push('Accolades « {{ » ou « }} » isolées : vérifiez l’orthographe des variables.');
  return errors;
}
