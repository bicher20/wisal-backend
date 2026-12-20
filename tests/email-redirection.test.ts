import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { env } from '../src/config/env.js';
import { emailDeliveries, emailSuppressions } from '../src/db/schema.js';
import { sendMail, setMailTransport, type Mail } from '../src/shared/email/mailer.js';
import { redirectMail } from '../src/shared/email/redirect.js';
import { layout } from '../src/shared/email/templates.js';
import { resetDb } from './helpers.js';

const cfg = env as { EMAIL_REDIRECT_TO?: string };
const mail = (over: Partial<Mail> = {}): Mail => ({ to: 'dr.salma@exemple.ma', subject: 'Votre demande', html: layout('Votre demande', '<p>Bonjour</p>'), text: 'Bonjour', tag: 'lead_ack', ...over });

beforeEach(resetDb);
afterEach(() => {
  setMailTransport();
  cfg.EMAIL_REDIRECT_TO = undefined;
});

describe('recette : redirection de tous les e-mails (EMAIL_REDIRECT_TO)', () => {
  it('sans redirection (production) : e-mail inchangé', () => {
    const m = { to: 'a@exemple.ma', subject: 'S', text: 'T', html: '<body><p>x</p></body>', headers: { 'List-Unsubscribe': '<https://x>' } };
    expect(redirectMail(m, undefined)).toBe(m);
  });

  it('avec redirection : adresse de recette, destinataire d’origine rappelé, désinscription retirée', () => {
    const r = redirectMail({ to: 'a@exemple.ma', subject: 'Code', text: 'Votre code', html: '<html><body class="x"><p>ok</p></body></html>', headers: { 'List-Unsubscribe': '<https://x>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click', 'X-Autre': '1' } }, 'recette@wisal.ma');
    expect(r.to).toBe('recette@wisal.ma');
    expect(r.subject).toBe('[Recette → a@exemple.ma] Code');
    expect(r.text.startsWith('(Recette : e-mail destiné à a@exemple.ma, redirigé vers recette@wisal.ma.)')).toBe(true);
    expect(r.html).toMatch(/<body class="x"><p style="[^"]+">Recette : e-mail destiné à a@exemple.ma/);
    expect(r.headers).toEqual({ 'X-Autre': '1', 'X-Wisal-Destinataire-Origine': 'a@exemple.ma' });
  });

  it('adresse d’origine échappée dans le bandeau HTML', () => {
    const r = redirectMail({ to: '"<b>"@exemple.ma', subject: 'S', text: 'T', html: '<body></body>' }, 'recette@wisal.ma');
    expect(r.html).toContain('&quot;&lt;b&gt;&quot;@exemple.ma');
    expect(r.html).not.toContain('<b>');
  });

  it('envoi réel : le fournisseur reçoit l’adresse de recette ; journal et suppression restent sur l’adresse d’origine', async () => {
    const envoyes: Mail[] = [];
    setMailTransport(async (m) => {
      envoyes.push(m);
      return { id: 're_1' };
    });
    cfg.EMAIL_REDIRECT_TO = 'recette@wisal.ma';
    expect(await sendMail(mail())).toMatchObject({ status: 'sent' });
    expect(envoyes).toHaveLength(1);
    expect(envoyes[0]!.to).toBe('recette@wisal.ma');
    expect(envoyes[0]!.subject).toBe('[Recette → dr.salma@exemple.ma] Votre demande');
    const [row] = await db.select().from(emailDeliveries);
    expect(row!.recipients).toEqual(['dr.salma@exemple.ma']);

    // Adresse d'origine en liste de suppression : rien ne part, même en recette
    await db.insert(emailSuppressions).values({ email: 'rejet@exemple.ma', reason: 'bounce' });
    expect(await sendMail(mail({ to: 'rejet@exemple.ma' }))).toMatchObject({ status: 'suppressed' });
    expect(envoyes).toHaveLength(1);
  });

  it('sans redirection : le vrai destinataire reçoit l’e-mail', async () => {
    const envoyes: Mail[] = [];
    setMailTransport(async (m) => {
      envoyes.push(m);
      return { id: 're_2' };
    });
    await sendMail(mail());
    expect(envoyes[0]!.to).toBe('dr.salma@exemple.ma');
    expect(envoyes[0]!.subject).toBe('Votre demande');
    expect(await db.select().from(emailDeliveries).where(eq(emailDeliveries.providerId, 're_2'))).toHaveLength(1);
  });
});
