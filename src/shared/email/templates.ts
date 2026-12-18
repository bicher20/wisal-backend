import { env } from '../../config/env.js';

export const escape = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function layout(title: string, bodyHtml: string): string {
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>${escape(title)}</title></head>
<body style="margin:0;background:#f5f5f2;font-family:Arial,Helvetica,sans-serif;color:#1a1a1a">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:8px">
<tr><td style="padding:32px">
<div style="font-size:22px;font-weight:bold;margin-bottom:24px">Wisal</div>
${bodyHtml}
<p style="margin-top:32px;font-size:12px;color:#666">Wisal — Tout le dentaire, connecté. <a href="${env.WEB_URL}" style="color:#666">${env.WEB_URL.replace(/^https?:\/\//, '')}</a></p>
</td></tr></table></td></tr></table></body></html>`;
}

export function otpEmail(params: { firstName: string; code: string; purpose: 'verify_email' | 'reset_password' }) {
  const isVerify = params.purpose === 'verify_email';
  const subject = isVerify ? `${params.code} est votre code de confirmation Wisal` : `${params.code} est votre code de réinitialisation Wisal`;
  const intro = isVerify
    ? 'Voici votre code pour confirmer votre adresse email :'
    : 'Voici votre code pour choisir un nouveau mot de passe :';
  const html = layout(
    subject,
    `<p>Bonjour ${escape(params.firstName)},</p>
<p>${intro}</p>
<p style="font-size:32px;letter-spacing:8px;font-weight:bold;margin:24px 0">${params.code}</p>
<p>Ce code est valable 10 minutes. Ne le communiquez à personne : l'équipe Wisal ne vous le demandera jamais.</p>
<p style="color:#666">Si vous n'êtes pas à l'origine de cette demande, ignorez cet email.</p>`,
  );
  const text = `Bonjour ${params.firstName},\n\n${intro}\n\n${params.code}\n\nCe code est valable 10 minutes. Ne le communiquez à personne.\nSi vous n'êtes pas à l'origine de cette demande, ignorez cet email.\n\nWisal — ${env.WEB_URL}`;
  return { subject, html, text };
}

/** Connexion sans mot de passe : code demandé depuis « Recevoir un code par e-mail ». */
export function loginCodeEmail(params: { firstName: string; code: string }) {
  const subject = `${params.code} est votre code de connexion Wisal`;
  const html = layout(
    subject,
    `<p>Bonjour ${escape(params.firstName)},</p>
<p>Voici votre code pour vous connecter à Wisal sans mot de passe :</p>
<p style="font-size:32px;letter-spacing:8px;font-weight:bold;margin:24px 0">${params.code}</p>
<p>Ce code est valable 10 minutes et ne sert qu'une fois. Ne le communiquez à personne : l'équipe Wisal ne vous le demandera jamais.</p>
<p style="color:#666">Si vous n'avez rien demandé, ignorez cet email : personne ne peut se connecter sans ce code.</p>`,
  );
  const text = `Bonjour ${params.firstName},\n\nCode de connexion Wisal : ${params.code}\nValable 10 minutes, à usage unique. Ne le communiquez à personne.\nSi vous n'avez rien demandé, ignorez cet email.\n\nWisal — ${env.WEB_URL}`;
  return { subject, html, text };
}

export function loginOtpEmail(params: { firstName: string; code: string }) {
  const subject = `${params.code} est votre code de connexion Wisal`;
  const html = layout(
    subject,
    `<p>Bonjour ${escape(params.firstName)},</p>
<p>Une connexion à votre compte est demandée depuis un nouvel appareil. Voici votre code :</p>
<p style="font-size:32px;letter-spacing:8px;font-weight:bold;margin:24px 0">${params.code}</p>
<p>Ce code est valable 10 minutes. Si vous n'êtes pas à l'origine de cette connexion, changez votre mot de passe.</p>`,
  );
  const text = `Bonjour ${params.firstName},\n\nCode de connexion Wisal (nouvel appareil) : ${params.code}\nValable 10 minutes. Si ce n'est pas vous, changez votre mot de passe.`;
  return { subject, html, text };
}
