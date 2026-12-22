import { describe, expect, it } from 'vitest';
import { button, codeBlock, safeHref } from '../src/shared/email/design/components.js';
import { styleBody } from '../src/shared/email/design/body.js';
import { derivePreheader, FOOTER_SLOT, LOGO_SRC_TOKEN, renderFooter } from '../src/shared/email/design/shell.js';
import { htmlToText } from '../src/shared/email/design/text.js';
import { EMAIL_COLORS as C } from '../src/shared/email/design/theme.js';
import { inlineLogoForPreview, logoBuffer, resolveLogo, setAssetsProbe } from '../src/shared/email/design/assets.js';
import { layout } from '../src/shared/email/templates.js';
import { renderMail } from '../src/modules/emails/emails.templates.js';

const loginCodeEmail = (v: { firstName: string; code: string }) => renderMail(null, 'login_code', v);
import { prepareMail } from '../src/shared/email/mailer.js';
import { audienceFor, isCodeTag, journalSubject, normalizePriority, priorityFor } from '../src/shared/email/policy.js';
import { signSvix, verifySvix } from '../src/modules/emails/emails.webhook.js';
import { unsubscribeToken, verifyUnsubscribeToken } from '../src/modules/emails/emails.unsubscribe.js';

/** Rapport de contraste WCAG 2.1 entre deux couleurs #RRGGBB. */
function contrast(a: string, b: string) {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (l1! + 0.05) / (l2! + 0.05);
}

describe('gabarit commun des e-mails', () => {
  const html = layout('482915 est votre code', '<p>Bonjour Salma,</p><p>Voici votre code :</p><p>482915</p><p><a href="https://wisal.ma/x?a=1&amp;b=2">Ouvrir mon espace</a></p>');

  it('structure : tableaux 600 px, préheader, mode sombre, logo, emplacement du pied de page, aucun script', () => {
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).toContain('<meta name="color-scheme" content="light dark">');
    expect(html).toContain('<meta name="supported-color-schemes" content="light dark">');
    expect(html).toContain('@media (prefers-color-scheme: dark)');
    expect(html).toContain('width="600"');
    expect(html).toContain('max-width:600px');
    expect(html).toContain('@media only screen and (max-width:620px)');
    expect(html).toMatch(/<div class="preheader"[^>]*>Voici votre code/);
    expect(html).toContain(`src="${LOGO_SRC_TOKEN}"`);
    expect(html).toContain('alt="Wisal.ma"');
    expect(html).toContain(FOOTER_SLOT);
    expect(html).toContain('<!--[if mso]>');
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain('Lexend');
    expect(html).toContain('Arial, Helvetica');
    // Balises de tableau équilibrées
    expect((html.match(/<table\b/g) ?? []).length).toBe((html.match(/<\/table>/g) ?? []).length);
  });

  it('un code seul devient un bloc copiable, un lien seul devient un bouton « bulletproof »', () => {
    expect(html).toContain('class="code"');
    expect(html).toMatch(/user-select:all;[^>]*>482915<\/p>/);
    expect(html).toContain('<v:roundrect');
    expect(html).toContain('href="https://wisal.ma/x?a=1&amp;b=2"');
    expect(html).toMatch(/class="btn"[^>]*>Ouvrir mon espace<\/a>/);
  });

  it('les e-mails à code sont rendus avec le bloc code et un préheader explicite', async () => {
    const m = await loginCodeEmail({ firstName: 'Salma', code: '123456' });
    expect((m.html.match(/class="code"/g) ?? []).length).toBe(1);
    expect(m.html).toContain('Valable 10 minutes');
    expect(m.text).toContain('123456');
  });

  it('styles en ligne sur le contenu libre (éditeur de l’admin), liens dangereux neutralisés', () => {
    const out = styleBody('<h2>Titre</h2><p style="color:#666">Note</p><ul><li>Un</li></ul><p>Texte <a href="https://wisal.ma">lien</a> ici.</p>');
    expect(out).toMatch(/<h2 class="x-heading" style="[^"]*color:#02315F/);
    expect(out).toMatch(/<p class="muted" style="[^"]*font-size:14px/);
    expect(out).toMatch(/<li class="x-text"/);
    expect(out).toMatch(/<a href="https:\/\/wisal.ma" class="x-link" style="[^"]*" target="_blank">lien<\/a>/);
    expect(safeHref('javascript:alert(1)')).toBe('#');
    expect(button('javascript:alert(1)', 'X')).not.toContain('javascript:');
    expect(codeBlock('<b>12</b>')).not.toContain('<b>');
  });

  it('préheader déduit : salutation ignorée, 110 caractères au plus', () => {
    expect(derivePreheader('<p>Bonjour Salma,</p><p>Votre commande est confirmée.</p>')).toBe('Votre commande est confirmée.');
    expect(derivePreheader(`<p>${'mot '.repeat(60)}</p>`).length).toBeLessThanOrEqual(110);
  });

  it('contrastes AA (≥ 4,5:1) en clair et en sombre', () => {
    const pairs: [string, string][] = [
      [C.text, C.card],
      [C.muted, C.card],
      [C.muted, C.page],
      [C.blue, C.card],
      [C.blue, C.page],
      [C.navy, C.codeBg],
      ['#ffffff', C.blue],
      [C.dark.text, C.dark.card],
      [C.dark.muted, C.dark.card],
      [C.dark.muted, C.dark.page],
      [C.dark.link, C.dark.card],
      [C.dark.link, C.dark.page],
      ['#ffffff', C.dark.button],
      ['#ffffff', C.dark.codeBg],
    ];
    for (const [fg, bg] of pairs) expect(contrast(fg, bg), `${fg} sur ${bg}`).toBeGreaterThanOrEqual(4.5);
  });

  it('version texte : paragraphes, puces, liens lisibles', () => {
    const t = htmlToText('<h2>Commande</h2><p>Bonjour&nbsp;Salma,</p><ul><li>Un</li><li>Deux</li></ul><p><a href="https://wisal.ma/c">Suivre</a></p>');
    expect(t).toContain('Commande\n———');
    expect(t).toContain('Bonjour Salma,');
    expect(t).toContain('• Un\n• Deux');
    expect(t).toContain('Suivre : https://wisal.ma/c');
  });
});

describe('finalisation et pied de page', () => {
  it('transactionnel : préférences, éditeur, pas de désinscription ni d’en-tête List-Unsubscribe', async () => {
    const m = await prepareMail({ to: 'a@exemple.ma', ...(await loginCodeEmail({ firstName: 'A', code: '111222' })), tag: 'login_code' });
    expect(m.priority).toBe('critical');
    expect(m.html).not.toContain(FOOTER_SLOT);
    // Ligne légale construite depuis Paramètres › Société et contact (21/12/2026) ; ICE et IF absents tant qu'ils sont vides
    expect(m.html).toContain('Édité par ALL MEDICAL, société à responsabilité limitée à associé unique (SARL AU)');
    expect(m.html).toContain('RC Meknès n° 39985');
    expect(m.html).not.toMatch(/ICE|\{societe\}/);
    expect(m.html).toContain('Préférences de notification');
    expect(m.html).not.toContain('Se désinscrire');
    expect(m.headers?.['List-Unsubscribe']).toBeUndefined();
    expect(m.text).toContain('Édité par ALL MEDICAL, société'); // texte du dictionnaire email.pied.editeur (admin-14)
    expect(m.text).toContain('Siège : Rue 13 n° C4, Hay Moulay Ismail RCD, Meknès');
  });

  it('non transactionnel (engagement, marketing) : lien et en-têtes de désinscription en un clic', async () => {
    const mk = await prepareMail({ to: 'c@exemple.ma', subject: 'Offre', html: layout('Offre', '<p>Nouveautés</p>'), text: 'Nouveautés', tag: 'lead_ack', priority: 'marketing' });
    expect(mk.headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    const m = await prepareMail({ to: 'b@exemple.ma', subject: 'Alerte', html: layout('Alerte', '<p>Nouvelles annonces</p>'), text: 'Nouvelles annonces', tag: 'search_alert' });
    expect(m.priority).toBe('engagement');
    expect(m.headers?.['List-Unsubscribe']).toMatch(/^<http.+\/api\/emails\/unsubscribe\?t=.+>$/);
    expect(m.headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(m.html).toContain('Se désinscrire');
    expect(m.text).toContain('Se désinscrire : http');
  });

  it('équipe : pied de page vers les réglages des notifications de l’admin', () => {
    const f = renderFooter({ audience: 'team', preferencesUrl: 'https://admin.wisal.ma/parametres/notifications', homeUrl: 'https://wisal.ma' });
    expect(f).toContain('membre de l’équipe');
    expect(f).toContain('Régler les notifications de l’équipe');
  });

  it('logo : URL publique si joignable, sinon pièce jointe en ligne (CID)', async () => {
    const html = layout('S', '<p>x</p>');
    setAssetsProbe(async () => false);
    const cid = await resolveLogo(html);
    expect(cid.html).toContain('src="cid:wisal-logo"');
    expect(cid.attachments[0]).toMatchObject({ contentId: 'wisal-logo', contentType: 'image/png', filename: 'wisal-logo.png' });
    setAssetsProbe(async () => true);
    const url = await resolveLogo(html);
    expect(url.attachments).toHaveLength(0);
    expect(url.html).toMatch(/src="http[^"]+\/email-assets\/wisal-logo-email-v1\.png"/);
    setAssetsProbe(null);
    expect(inlineLogoForPreview(html)).toContain('src="data:image/png;base64,');
    expect(html).toContain('fonts.googleapis.com');
    expect(inlineLogoForPreview(html)).not.toContain('fonts.googleapis.com');
    expect(logoBuffer().subarray(1, 4).toString()).toBe('PNG');
  });
});

describe('classement des e-mails', () => {
  it('priorités, public, masquage des codes dans le journal', () => {
    expect(priorityFor('login_code')).toBe('critical');
    expect(priorityFor('reset_password')).toBe('critical');
    expect(priorityFor('supply_order_confirmed')).toBe('critical');
    expect(priorityFor('lab_order_status')).toBe('critical');
    expect(priorityFor('lead_ack')).toBe('business');
    expect(priorityFor('academy_reminder_d1')).toBe('business');
    expect(priorityFor('search_alert')).toBe('engagement');
    expect(priorityFor('daily_digest')).toBe('engagement');
    expect(priorityFor('newsletter')).toBe('marketing');
    expect(priorityFor('campaign_rentree')).toBe('marketing');
    expect(normalizePriority('normal')).toBe('business');
    expect(normalizePriority('low')).toBe('engagement');
    expect(normalizePriority('n-importe')).toBeUndefined();
    expect(audienceFor('lead_alert')).toBe('team');
    expect(audienceFor('lead_ack')).toBe('user');
    expect(isCodeTag('staff_invite')).toBe(true);
    expect(journalSubject('482915 est votre code de connexion Wisal', 'login_code')).toBe('•••••• est votre code de connexion Wisal');
    expect(journalSubject('Commande 2026 confirmée', 'supply_order_confirmed')).toBe('Commande 2026 confirmée');
  });
});

describe('signatures', () => {
  const secret = `whsec_${Buffer.from('secret-de-test-resend-32-octets!').toString('base64')}`;
  it('webhook Svix : valide, falsifié, trop ancien, signatures multiples', () => {
    const now = 1_766_000_000;
    const body = '{"type":"email.delivered"}';
    const sig = signSvix(secret, 'msg_1', String(now), body);
    expect(verifySvix(secret, { id: 'msg_1', timestamp: String(now), signature: `v1,${sig}` }, body, now)).toBe(true);
    expect(verifySvix(secret, { id: 'msg_1', timestamp: String(now), signature: `v1,autre v1,${sig}` }, body, now)).toBe(true);
    expect(verifySvix(secret, { id: 'msg_1', timestamp: String(now), signature: `v1,${sig}` }, `${body} `, now)).toBe(false);
    expect(verifySvix(secret, { id: 'msg_2', timestamp: String(now), signature: `v1,${sig}` }, body, now)).toBe(false);
    expect(verifySvix(secret, { id: 'msg_1', timestamp: String(now), signature: `v1,${sig}` }, body, now + 301)).toBe(false);
    expect(verifySvix(secret, { id: 'msg_1', timestamp: String(now), signature: undefined }, body, now)).toBe(false);
  });
  it('désinscription : jeton lié à l’adresse, falsification refusée', () => {
    const t = unsubscribeToken('Salma@Exemple.ma');
    expect(verifyUnsubscribeToken(t)).toBe('salma@exemple.ma');
    const [enc, sig] = t.split('.');
    expect(verifyUnsubscribeToken(`${Buffer.from('autre@exemple.ma').toString('base64url')}.${sig}`)).toBeNull();
    expect(verifyUnsubscribeToken(`${enc}.x${sig!.slice(1)}`)).toBeNull();
    expect(verifyUnsubscribeToken('n-importe-quoi')).toBeNull();
  });
});
