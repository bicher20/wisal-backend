import { env } from '../../../config/env.js';
import { logger } from '../../utils/logger.js';
import { LOGO_PNG_BASE64 } from './logo.generated.js';
import { LOGO_CID, LOGO_SRC_TOKEN } from './shell.js';

/** Nom versionné : changer le logo = changer le nom (les clients de messagerie gardent les images en cache). */
export const LOGO_FILE = 'wisal-logo-email-v1.png';
export const logoBuffer = () => Buffer.from(LOGO_PNG_BASE64, 'base64');

export function assetsBaseUrl(): string | undefined {
  const base = env.EMAIL_ASSETS_URL ?? (env.API_PUBLIC_URL ? `${env.API_PUBLIC_URL.replace(/\/$/, '')}/email-assets` : undefined);
  return base?.replace(/\/$/, '');
}
export const logoPublicUrl = () => {
  const base = assetsBaseUrl();
  return base ? `${base}/${LOGO_FILE}` : undefined;
};

let probe: { at: number; ok: boolean; url: string } | null = null;
const PROBE_TTL_MS = 10 * 60_000;
let probeOverride: ((url: string) => Promise<boolean>) | null = null;

/** Tests : simule la disponibilité de l'URL publique (null = vraie requête). */
export function setAssetsProbe(fn: ((url: string) => Promise<boolean>) | null) {
  probeOverride = fn;
  probe = null;
}

async function reachable(url: string): Promise<boolean> {
  if (probe && probe.url === url && Date.now() - probe.at < PROBE_TTL_MS) return probe.ok;
  let ok: boolean;
  try {
    if (probeOverride) ok = await probeOverride(url);
    else {
      const res = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(2500) });
      ok = res.ok && (res.headers.get('content-type') ?? '').startsWith('image/');
    }
  } catch {
    ok = false;
  }
  // Une adresse locale n'est jamais joignable par le destinataire
  if (/^https?:\/\/(localhost|127\.|0\.0\.0\.0|\[::1\])/i.test(url) && env.NODE_ENV === 'production') ok = false;
  if (!ok) logger.warn({ url }, 'logo des e-mails : adresse publique injoignable, logo joint en ligne (CID)');
  probe = { at: Date.now(), ok, url };
  return ok;
}

export type InlineAttachment = { filename: string; content: string; contentType: string; contentId: string };

/**
 * Logo : URL publique si elle répond (e-mail plus léger), sinon pièce jointe en ligne référencée par cid:.
 * Le HTML rendu contient toujours « cid:wisal-logo » ; le choix se fait au moment de l'envoi.
 */
export async function resolveLogo(html: string): Promise<{ html: string; attachments: InlineAttachment[] }> {
  if (!html.includes(LOGO_SRC_TOKEN)) return { html, attachments: [] };
  const url = logoPublicUrl();
  if (url && (await reachable(url))) return { html: html.split(LOGO_SRC_TOKEN).join(url), attachments: [] };
  return { html, attachments: [{ filename: 'wisal-logo.png', content: LOGO_PNG_BASE64, contentType: 'image/png', contentId: LOGO_CID }] };
}

/**
 * Aperçu dans l'admin ou capture : logo en data URI et sans la feuille Google Fonts (aucune requête réseau ;
 * la CSP stricte de l'admin s'applique aux iframes srcdoc). Le texte s'affiche alors avec la police de repli.
 */
export const inlineLogoForPreview = (html: string) =>
  html
    .split(LOGO_SRC_TOKEN)
    .join(`data:image/png;base64,${LOGO_PNG_BASE64}`)
    .replace(/<!--\[if !mso\]><!--><link href="https:\/\/fonts\.googleapis\.com[^>]*><!--<!\[endif\]-->/, '');
