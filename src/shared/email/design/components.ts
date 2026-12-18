import { EMAIL_COLORS as C, FONT_STACK } from './theme.js';

export const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Attribut href sûr : http(s), mailto ou tel uniquement (sinon « # »). */
export function safeHref(href: string): string {
  const h = href.trim();
  return /^(https?:|mailto:|tel:)/i.test(h) ? h : '#';
}

/** Styles en ligne des éléments du corps (les clients qui ignorent <style> gardent la mise en forme). */
export const S = {
  p: `margin:0 0 16px 0;font-family:${FONT_STACK};font-size:16px;line-height:26px;color:${C.text};`,
  h1: `margin:0 0 16px 0;font-family:${FONT_STACK};font-size:24px;line-height:32px;font-weight:700;color:${C.navy};`,
  h2: `margin:24px 0 12px 0;font-family:${FONT_STACK};font-size:19px;line-height:27px;font-weight:700;color:${C.navy};`,
  h3: `margin:20px 0 8px 0;font-family:${FONT_STACK};font-size:16px;line-height:24px;font-weight:700;color:${C.navy};`,
  a: `color:${C.blue};text-decoration:underline;font-weight:600;`,
  list: `margin:0 0 16px 0;padding:0 0 0 22px;font-family:${FONT_STACK};font-size:16px;line-height:26px;color:${C.text};`,
  li: `margin:0 0 6px 0;`,
  blockquote: `margin:0 0 16px 0;padding:12px 16px;border-left:4px solid ${C.teal};background-color:${C.codeBg};font-family:${FONT_STACK};font-size:15px;line-height:24px;color:${C.text};`,
  hr: `border:0;border-top:1px solid ${C.border};margin:24px 0;height:0;`,
  img: `max-width:100%;height:auto;border:0;display:block;`,
  small: `margin:0 0 16px 0;font-family:${FONT_STACK};font-size:14px;line-height:22px;color:${C.muted};`,
} as const;

/**
 * Bouton « bulletproof » : lien stylé en ligne pour tous les clients, rectangle VML pour Outlook (Windows)
 * qui ignore padding et border-radius sur les liens. Toute la surface est cliquable.
 */
export function button(href: string, label: string): string {
  const url = escapeHtml(safeHref(href));
  const text = escapeHtml(label);
  // Largeur VML (Outlook ne sait pas dimensionner le rectangle sur son contenu)
  const vmlWidth = Math.min(520, Math.max(200, Math.round(label.length * 9.5) + 56));
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" class="btn-wrap" style="margin:8px 0 24px 0;border-collapse:separate;"><tr><td align="left">
<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${url}" style="height:50px;v-text-anchor:middle;width:${vmlWidth}px;" arcsize="20%" stroke="f" fillcolor="${C.blue}"><w:anchorlock/><center style="color:#ffffff;font-family:Arial,Helvetica,sans-serif;font-size:16px;font-weight:bold;">${text}</center></v:roundrect><![endif]-->
<!--[if !mso]><!--><a href="${url}" class="btn" target="_blank" style="display:inline-block;background-color:${C.blue};color:#ffffff;font-family:${FONT_STACK};font-size:16px;line-height:20px;font-weight:700;text-decoration:none;padding:15px 28px;border-radius:10px;mso-padding-alt:0;">${text}</a><!--<![endif]-->
</td></tr></table>`;
}

/**
 * Code à usage unique : gros chiffres espacés, sélectionnables d'un geste (user-select: all),
 * en un seul nœud texte pour que le copier-coller ne récupère pas d'espaces parasites.
 */
export function codeBlock(code: string, caption = 'Votre code'): string {
  const c = escapeHtml(code.replace(/\s+/g, ''));
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px 0;"><tr><td class="code-box" align="center" style="background-color:${C.codeBg};border:1px solid ${C.codeBorder};border-radius:12px;padding:20px 12px;">
<p class="muted" style="margin:0 0 6px 0;font-family:${FONT_STACK};font-size:13px;line-height:18px;letter-spacing:1px;text-transform:uppercase;color:${C.muted};">${escapeHtml(caption)}</p>
<p class="code" style="margin:0;font-family:${FONT_STACK};font-size:36px;line-height:44px;font-weight:700;letter-spacing:10px;padding-left:10px;color:${C.navy};-webkit-user-select:all;user-select:all;mso-line-height-rule:exactly;">${c}</p>
</td></tr></table>`;
}
