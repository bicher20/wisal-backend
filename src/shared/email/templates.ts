import { env } from '../../config/env.js';
import { codeBlock, escapeHtml as escape } from './design/components.js';
import { renderShell } from './design/shell.js';

export { escapeHtml as escape } from './design/components.js';

/**
 * Enveloppe commune de tous les e-mails (en-tête logo, mise en page compatible Outlook/Gmail/Apple Mail, mode sombre).
 * Le corps est mis en forme automatiquement (styles de la charte, lien seul → bouton, code seul → bloc code) ;
 * le pied de page est rempli à l'envoi selon le destinataire (voir mailer.ts).
 */
export function layout(title: string, bodyHtml: string, opts: { preheader?: string } = {}): string {
  return renderShell({ subject: title, bodyHtml, preheader: opts.preheader, homeUrl: env.WEB_URL });
}

const codeHtml = (code: string) => codeBlock(code, 'Votre code');

export function otpEmail(params: { firstName: string; code: string; purpose: 'verify_email' | 'reset_password' }) {
  const isVerify = params.purpose === 'verify_email';
  const subject = isVerify ? `${params.code} est votre code de confirmation Wisal` : `${params.code} est votre code de réinitialisation Wisal`;
  const title = isVerify ? 'Confirmez votre adresse e-mail' : 'Choisissez un nouveau mot de passe';
  const intro = isVerify ? 'Voici votre code pour confirmer votre adresse e-mail :' : 'Voici votre code pour choisir un nouveau mot de passe :';
  const html = layout(
    subject,
    `<h1>${title}</h1>
<p>Bonjour ${escape(params.firstName)},</p>
<p>${intro}</p>
${codeHtml(params.code)}
<p>Ce code est valable <strong>10 minutes</strong>. Ne le communiquez à personne : l’équipe Wisal ne vous le demandera jamais.</p>
<p style="color:#666">Si vous n’êtes pas à l’origine de cette demande, ignorez cet e-mail.</p>`,
    { preheader: `${intro.replace(/ :$/, '')}. Valable 10 minutes.` },
  );
  const text = `Bonjour ${params.firstName},\n\n${intro}\n\n    ${params.code}\n\nCe code est valable 10 minutes. Ne le communiquez à personne : l’équipe Wisal ne vous le demandera jamais.\nSi vous n’êtes pas à l’origine de cette demande, ignorez cet e-mail.`;
  return { subject, html, text };
}

/** Connexion sans mot de passe : code demandé depuis « Recevoir un code par e-mail ». */
export function loginCodeEmail(params: { firstName: string; code: string }) {
  const subject = `${params.code} est votre code de connexion Wisal`;
  const html = layout(
    subject,
    `<h1>Votre code de connexion</h1>
<p>Bonjour ${escape(params.firstName)},</p>
<p>Saisissez ce code pour vous connecter à Wisal.ma sans mot de passe :</p>
${codeHtml(params.code)}
<p>Il est valable <strong>10 minutes</strong> et ne sert qu’une fois. Ne le communiquez à personne : l’équipe Wisal ne vous le demandera jamais.</p>
<p style="color:#666">Vous n’avez rien demandé ? Ignorez cet e-mail : personne ne peut se connecter sans ce code.</p>`,
    { preheader: 'Votre code pour vous connecter à Wisal.ma. Valable 10 minutes.' },
  );
  const text = `Bonjour ${params.firstName},\n\nVotre code de connexion Wisal.ma :\n\n    ${params.code}\n\nValable 10 minutes, à usage unique. Ne le communiquez à personne.\nVous n’avez rien demandé ? Ignorez cet e-mail : personne ne peut se connecter sans ce code.`;
  return { subject, html, text };
}

export function loginOtpEmail(params: { firstName: string; code: string }) {
  const subject = `${params.code} est votre code de connexion Wisal`;
  const html = layout(
    subject,
    `<h1>Connexion depuis un nouvel appareil</h1>
<p>Bonjour ${escape(params.firstName)},</p>
<p>Une connexion à votre compte est demandée depuis un appareil que nous ne connaissons pas. Voici votre code :</p>
${codeHtml(params.code)}
<p>Ce code est valable <strong>10 minutes</strong>.</p>
<p style="color:#666">Ce n’est pas vous ? Ne communiquez pas ce code et changez votre mot de passe.</p>`,
    { preheader: 'Code de connexion pour un nouvel appareil. Valable 10 minutes.' },
  );
  const text = `Bonjour ${params.firstName},\n\nCode de connexion Wisal.ma (nouvel appareil) :\n\n    ${params.code}\n\nValable 10 minutes. Ce n’est pas vous ? Changez votre mot de passe.`;
  return { subject, html, text };
}
