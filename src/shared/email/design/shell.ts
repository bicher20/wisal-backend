import { escapeHtml } from './components.js';
import { styleBody } from './body.js';
import { LOGO_HEIGHT, LOGO_WIDTH } from './logo.generated.js';
import { EMAIL_COLORS as C, EMAIL_IDENTITY as ID, EMAIL_WIDTH, FONT_STACK } from './theme.js';

/** Identifiant de la pièce jointe en ligne du logo : remplacé par l'URL publique quand elle est joignable (voir assets.ts). */
export const LOGO_CID = 'wisal-logo';
export const LOGO_SRC_TOKEN = `cid:${LOGO_CID}`;
/** Emplacement du pied de page, rempli à l'envoi selon le destinataire (équipe / utilisateur, désinscription). */
export const FOOTER_SLOT = '<!--wisal:footer-->';

const DARK_CSS = `
:root{color-scheme:light dark;supported-color-schemes:light dark;}
@media (prefers-color-scheme: dark){
  .bg-page{background-color:${C.dark.page} !important;}
  .card{background-color:${C.dark.card} !important;border-color:${C.dark.border} !important;}
  .x-text,.x-text li{color:${C.dark.text} !important;}
  .x-heading{color:${C.dark.heading} !important;}
  .muted,.foot,.foot p{color:${C.dark.muted} !important;}
  .x-link,.foot a{color:${C.dark.link} !important;}
  .btn{background-color:${C.dark.button} !important;color:#ffffff !important;}
  .code-box,.x-quote{background-color:${C.dark.codeBg} !important;border-color:${C.dark.codeBorder} !important;}
  .code{color:#ffffff !important;}
  .x-hr{border-top-color:${C.dark.border} !important;}
}
[data-ogsc] .x-text,[data-ogsc] .x-text li{color:${C.dark.text} !important;}
[data-ogsc] .x-heading,[data-ogsc] .code{color:${C.dark.heading} !important;}
[data-ogsc] .muted,[data-ogsc] .foot p{color:${C.dark.muted} !important;}
[data-ogsc] .x-link,[data-ogsc] .foot a{color:${C.dark.link} !important;}
[data-ogsb] .bg-page{background-color:${C.dark.page} !important;}
[data-ogsb] .card{background-color:${C.dark.card} !important;}
[data-ogsb] .code-box,[data-ogsb] .x-quote{background-color:${C.dark.codeBg} !important;}
[data-ogsb] .btn{background-color:${C.dark.button} !important;}`;

const BASE_CSS = `
body,table,td,a{-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;}
table,td{mso-table-lspace:0pt;mso-table-rspace:0pt;}
img{-ms-interpolation-mode:bicubic;border:0;outline:none;text-decoration:none;}
a[x-apple-data-detectors]{color:inherit !important;text-decoration:none !important;font-size:inherit !important;font-family:inherit !important;font-weight:inherit !important;line-height:inherit !important;}
u + #body a{color:inherit;text-decoration:none;font-size:inherit;font-family:inherit;font-weight:inherit;line-height:inherit;}
#MessageViewBody a{color:inherit;text-decoration:none;font-size:inherit;font-family:inherit;font-weight:inherit;line-height:inherit;}
@media only screen and (max-width:620px){
  .container{width:100% !important;max-width:100% !important;}
  .px{padding-left:20px !important;padding-right:20px !important;}
  .outer{padding:12px 8px !important;}
  .code{font-size:30px !important;letter-spacing:7px !important;padding-left:7px !important;}
  .btn{display:block !important;text-align:center !important;}
  .btn-wrap{width:100% !important;}
}`;

/** Texte d'aperçu : premier paragraphe utile du corps (hors salutation), 110 caractères au plus. */
export function derivePreheader(bodyHtml: string): string {
  const paras = [...bodyHtml.matchAll(/<(p|li)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((m) =>
    m[2]!.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim(),
  );
  const first = paras.find((t) => t && !/^(bonjour|bonsoir|cher|chère|madame|monsieur)\b[^.!?]{0,40},?$/i.test(t)) ?? '';
  const plain = first.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  return plain.length > 110 ? `${plain.slice(0, 107).replace(/\s+\S*$/, '')}…` : plain;
}

export type RenderOptions = {
  subject: string;
  bodyHtml: string;
  /** Texte d'aperçu affiché après l'objet dans la boîte de réception ; déduit du corps si absent. */
  preheader?: string | undefined;
  /** Lien du logo (site public). */
  homeUrl: string;
};

/**
 * Enveloppe commune de tous les e-mails Wisal : tableaux (Outlook compris), 600 px ramenés à 100 % sur mobile,
 * préheader, en-tête clair avec logo, carte de contenu, pied de page rempli à l'envoi, mode sombre.
 */
export function renderShell(o: RenderOptions): string {
  const pre = escapeHtml(o.preheader ?? derivePreheader(o.bodyHtml));
  // Caractères invisibles : empêchent le client d'afficher le début du corps après le préheader
  const filler = '&#847;&zwnj;&nbsp;'.repeat(60);
  return `<!DOCTYPE html>
<html lang="fr" dir="ltr" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no, date=no, address=no, email=no, url=no">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(o.subject)}</title>
<!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:AllowPNG/><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><style>table,td,p,a,h1,h2,h3,li,span{font-family:Arial,Helvetica,sans-serif !important;}</style><![endif]-->
<!--[if !mso]><!--><link href="https://fonts.googleapis.com/css2?family=Lexend:wght@400;600;700&amp;display=swap" rel="stylesheet"><!--<![endif]-->
<style>${BASE_CSS}${DARK_CSS}
</style>
</head>
<body id="body" class="bg-page" style="margin:0;padding:0;width:100%;background-color:${C.page};word-spacing:normal;">
<div class="preheader" style="display:none;max-height:0;max-width:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:${C.page};opacity:0;">${pre}${filler}</div>
<div role="article" aria-roledescription="email" aria-label="${escapeHtml(o.subject)}" lang="fr" dir="ltr">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="bg-page" style="background-color:${C.page};">
<tr><td align="center" class="outer" style="padding:32px 12px;">
<!--[if mso]><table role="presentation" width="${EMAIL_WIDTH}" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" class="container" width="${EMAIL_WIDTH}" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:${EMAIL_WIDTH}px;margin:0 auto;">
<tr><td style="background-color:${C.teal};height:4px;line-height:4px;font-size:4px;border-radius:12px 12px 0 0;">&nbsp;</td></tr>
<tr><td class="px" style="background-color:#ffffff;padding:24px 40px 20px 40px;border-left:1px solid ${C.border};border-right:1px solid ${C.border};">
<a href="${escapeHtml(o.homeUrl)}" target="_blank" style="text-decoration:none;"><img src="${LOGO_SRC_TOKEN}" width="${LOGO_WIDTH}" height="${LOGO_HEIGHT}" alt="${ID.brand}" style="display:block;width:${LOGO_WIDTH}px;max-width:100%;height:auto;border:0;font-family:${FONT_STACK};font-size:22px;font-weight:700;color:${C.navy};"></a>
</td></tr>
<tr><td class="card px" style="background-color:${C.card};padding:28px 40px 32px 40px;border:1px solid ${C.border};border-top:1px solid ${C.border};border-radius:0 0 12px 12px;">
${styleBody(o.bodyHtml)}
</td></tr>
<tr><td class="px foot" style="padding:24px 40px 8px 40px;">
${FOOTER_SLOT}
</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr>
</table>
</div>
</body>
</html>`;
}

export type FooterOptions = {
  audience: 'user' | 'team';
  /** Préférences de notification (espace personnel ou réglages de l'équipe). */
  preferencesUrl: string;
  /** Lien de désinscription en un clic : e-mails non transactionnels uniquement. */
  unsubscribeUrl?: string | undefined;
  homeUrl: string;
};

const FP = `margin:0 0 8px 0;font-family:${FONT_STACK};font-size:13px;line-height:20px;color:${C.muted};`;
const FA = `color:${C.blue};text-decoration:underline;`;

export function renderFooter(f: FooterOptions): string {
  const why =
    f.audience === 'team'
      ? 'Vous recevez cet e-mail en tant que membre de l’équipe Wisal.ma.'
      : f.unsubscribeUrl
        ? 'Vous recevez cet e-mail car vous êtes inscrit(e) à ce type de messages sur Wisal.ma.'
        : 'Vous recevez cet e-mail suite à une action liée à votre compte ou à votre demande sur Wisal.ma.';
  const links = [
    `<a href="${escapeHtml(f.preferencesUrl)}" target="_blank" style="${FA}">${f.audience === 'team' ? 'Régler les notifications de l’équipe' : 'Préférences de notification'}</a>`,
    ...(f.unsubscribeUrl ? [`<a href="${escapeHtml(f.unsubscribeUrl)}" target="_blank" style="${FA}">Se désinscrire</a>`] : []),
  ].join(' &nbsp;·&nbsp; ');
  return `<p style="${FP}">${why}</p>
<p style="${FP}">${links}</p>
<p style="${FP}"><a href="${escapeHtml(f.homeUrl)}" target="_blank" style="${FA}font-weight:600;">${ID.brand}</a> — ${ID.slogan}<br>Édité par ${ID.publisher}, ${ID.city}</p>`;
}
