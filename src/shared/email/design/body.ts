import { button, codeBlock, S } from './components.js';

const decode = (s: string) =>
  s.replace(/&(amp|lt|gt|quot|#39|#x27|nbsp);/g, (_m, e: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#x27': "'", nbsp: ' ' })[e] ?? '');

const attr = (attrs: string, name: string) => attrs.match(new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i'))?.[1] ?? attrs.match(new RegExp(`\\b${name}\\s*=\\s*'([^']*)'`, 'i'))?.[1];

/** Remplace (ou ajoute) les attributs style et class d'une balise ouvrante. */
function restyle(attrs: string, style: string, cls: string): string {
  const rest = attrs.replace(/\s+(style|class)\s*=\s*("[^"]*"|'[^']*')/gi, '');
  return `${rest} class="${cls}" style="${style}"`;
}

/** Texte « secondaire » d'origine (gris) : conservé comme petite note, en couleur accessible. */
const isMutedStyle = (attrs: string) => /color\s*:\s*#(666|666666|777|888|5b6b7c|999)\b/i.test(attr(attrs, 'style') ?? '');

/**
 * Met en forme le corps d'un e-mail (HTML produit par le code ou par l'éditeur de l'admin, déjà nettoyé) :
 * - styles en ligne de la charte sur les éléments de texte (Gmail et Outlook ignorent souvent <style>) ;
 * - un paragraphe qui ne contient qu'un lien devient un bouton ;
 * - un paragraphe qui ne contient qu'un code de 4 à 8 chiffres devient le bloc « code » (gros, espacé, copiable).
 * Règles documentées pour l'équipe dans l'admin (Contenus → E-mails automatiques).
 */
export function styleBody(html: string): string {
  let out = html.replace(/<(p|h1|h2|h3|ul|ol|li|blockquote|a|img)\b([^>]*?)(\/?)>/gi, (_m, tag: string, attrs: string, selfClose: string) => {
    const t = tag.toLowerCase();
    // Note discrète saisie dans l'éditeur de l'admin (« Note ») : même rendu que l'ancien texte gris
    if (t === 'p' && /\bclass\s*=\s*"note"/i.test(attrs)) return `<p${restyle(attrs, S.small, 'muted')}>`;
    if (/\bclass\s*=\s*"(?:[^"]*\s)?(btn|code|keep|muted)(?:\s[^"]*)?"/.test(attrs)) return `<${tag}${attrs}${selfClose}>`;
    switch (t) {
      case 'p':
        return `<p${restyle(attrs, isMutedStyle(attrs) ? S.small : S.p, isMutedStyle(attrs) ? 'muted' : 'x-text')}>`;
      case 'h1':
      case 'h2':
      case 'h3':
        return `<${t}${restyle(attrs, S[t], 'x-heading')}>`;
      case 'ul':
      case 'ol':
        return `<${t}${restyle(attrs, S.list, 'x-text')}>`;
      case 'li':
        return `<li${restyle(attrs, S.li, 'x-text')}>`;
      case 'blockquote':
        return `<blockquote${restyle(attrs, S.blockquote, 'x-text x-quote')}>`;
      case 'img':
        return `<img${restyle(attrs, S.img, 'x-img')}${selfClose}>`;
      default:
        return `<a${restyle(attrs.replace(/\s+target\s*=\s*("[^"]*"|'[^']*')/gi, ''), S.a, 'x-link')} target="_blank">`;
    }
  });
  out = out.replace(/<hr\b[^>]*\/?>/gi, `<hr class="x-hr" style="${S.hr}">`);
  // Code seul dans un paragraphe → bloc code
  out = out.replace(/<p\b(?![^>]*\bclass="code")[^>]*>\s*(?:<(?:strong|b)>)?\s*(\d{4,8})\s*(?:<\/(?:strong|b)>)?\s*<\/p>/gi, (_m, code: string) => codeBlock(code));
  // Lien seul dans un paragraphe → bouton
  out = out.replace(/<p\b[^>]*>\s*<a\b([^>]*)>([^<]{1,90})<\/a>\s*<\/p>/gi, (m, attrs: string, label: string) => {
    const href = attr(attrs, 'href');
    return href ? button(decode(href), decode(label).trim()) : m;
  });
  return out;
}
