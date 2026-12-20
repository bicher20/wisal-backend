import { EMAIL_IDENTITY as ID } from './theme.js';
import { EMAIL_FOOTER_DEFAULTS, type EmailFooterTexts } from './footer.constants.js';

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#x27': "'", nbsp: ' ', rsquo: '’', laquo: '«', raquo: '»', hellip: '…', mdash: '—', ndash: '–', middot: '·' };
const decode = (s: string) =>
  s.replace(/&(#\d+|#x[0-9a-f]+|\w+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n === 847 || n === 8204 ? '' : String.fromCodePoint(n);
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });

/**
 * Version texte brut d'un corps HTML : paragraphes séparés, listes à puces, liens sous la forme
 * « libellé : https://… », titres soulignés. Utilisée pour les modèles modifiés dans l'admin.
 */
export function htmlToText(html: string): string {
  let s = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(style|head|title|script)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<div class="preheader"[\s\S]*?<\/div>/i, '');
  s = s.replace(/<a\b[^>]*href\s*=\s*"([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, inner: string) => {
    const label = decode(inner.replace(/<[^>]+>/g, '')).trim();
    const url = decode(href);
    if (!label || label === url || url.startsWith('#')) return url.startsWith('#') ? label : url;
    return `${label} : ${url}`;
  });
  s = s
    .replace(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/gi, (_m, t: string) => {
      const title = decode(t.replace(/<[^>]+>/g, '')).trim();
      return `\n\n${title}\n${'—'.repeat(Math.min(40, Math.max(3, title.length)))}\n\n`;
    })
    .replace(/<li\b[^>]*>/gi, '\n• ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<hr\b[^>]*>/gi, '\n\n──────────\n\n')
    .replace(/<\/(p|div|ul|ol|blockquote|table|tr)>/gi, '\n\n')
    .replace(/<[^>]+>/g, '');
  return decode(s)
    .split('\n')
    .map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export type TextFrame = { homeUrl: string; preferencesUrl: string; unsubscribeUrl?: string | undefined; audience: 'user' | 'team' };

/** Encadre la version texte : en-tête de marque, pied de page identique à la version HTML. */
export function frameText(body: string, f: TextFrame, t: EmailFooterTexts = EMAIL_FOOTER_DEFAULTS): string {
  const lines = [
    `${ID.brand} — ${t.slogan}`,
    '',
    body.trim(),
    '',
    '——',
    `${f.audience === 'team' ? t.preferences_equipe : t.preferences} : ${f.preferencesUrl}`,
    ...(f.unsubscribeUrl ? [`${t.desinscription} : ${f.unsubscribeUrl}`] : []),
    `${ID.brand} — ${t.editeur} — ${f.homeUrl}`,
  ];
  return lines.join('\n');
}
