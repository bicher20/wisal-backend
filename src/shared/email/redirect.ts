import { env } from '../../config/env.js';

/**
 * Environnement de recette (test.wisal.ma) : TOUS les e-mails partent vers une seule adresse (EMAIL_REDIRECT_TO),
 * jamais vers les vrais destinataires. Le destinataire d'origine est rappelé dans l'objet, en tête du texte et dans
 * l'en-tête X-Wisal-Destinataire-Origine. Vide (production) : aucun changement.
 * La liste de suppression et le journal des envois restent ceux du destinataire d'origine.
 */
export function redirectMail<T extends { to: string; subject: string; text: string; html: string; headers?: Record<string, string> }>(
  mail: T,
  target: string | undefined = env.EMAIL_REDIRECT_TO,
): T {
  if (!target) return mail;
  const headers = { ...(mail.headers ?? {}) };
  // Pas de désinscription en un clic pour l'adresse de recette (elle désinscrirait le destinataire d'origine)
  delete headers['List-Unsubscribe'];
  delete headers['List-Unsubscribe-Post'];
  headers['X-Wisal-Destinataire-Origine'] = mail.to;
  const bandeau = `Recette : e-mail destiné à ${mail.to}, redirigé vers ${target}.`;
  return {
    ...mail,
    to: target,
    subject: `[Recette → ${mail.to}] ${mail.subject}`,
    text: `(${bandeau})\n\n${mail.text}`,
    html: mail.html.replace(/<body([^>]*)>/i, (m) => `${m}<p style="background:#FFF4CE;color:#5C4400;padding:8px 12px;margin:0;font:14px sans-serif">${escape(bandeau)}</p>`),
    headers,
  };
}

function escape(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
