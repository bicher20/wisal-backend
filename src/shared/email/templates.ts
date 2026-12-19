import { env } from '../../config/env.js';
import { renderShell } from './design/shell.js';

export { escapeHtml as escape } from './design/components.js';

/**
 * Les textes des e-mails sont des modèles modifiables (src/modules/emails/emails.catalog.ts, rendu src/shared/email/render.ts).
 *
 * Enveloppe commune de tous les e-mails (en-tête logo, mise en page compatible Outlook/Gmail/Apple Mail, mode sombre).
 * Le corps est mis en forme automatiquement (styles de la charte, lien seul → bouton, code seul → bloc code) ;
 * le pied de page est rempli à l'envoi selon le destinataire (voir mailer.ts).
 */
export function layout(title: string, bodyHtml: string, opts: { preheader?: string } = {}): string {
  return renderShell({ subject: title, bodyHtml, preheader: opts.preheader, homeUrl: env.WEB_URL });
}
