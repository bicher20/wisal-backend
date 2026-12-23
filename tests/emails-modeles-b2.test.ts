import { describe, expect, it } from 'vitest';
import { renderMail } from '../src/modules/emails/emails.templates.js';
import { audienceFor } from '../src/shared/email/policy.js';

/** Modèles demandés par le lot B2 (C-3) : chaque variante dit une seule chose, sans balise restante. */
const commun = { firstName: 'Salma', course: 'Implantologie', where: 'samedi 16 janvier 2027 à 09:00', link: 'https://wisal.ma/espace/academy' };
const propre = (m: { html: string; subject: string }) => expect(m.html + m.subject).not.toMatch(/\{\{|undefined/);

describe('modèles d’e-mail Academy et remboursement', () => {
  it.each([
    [{ refunded: '1', paidOnline: '' }, 'est remboursé'],
    [{ refunded: '', paidOnline: '1' }, 'examine votre remboursement'],
    [{ refunded: '', paidOnline: '' }, 'directement avec lui'],
  ])('inscription annulée %j', async (v, attendu) => {
    const m = await renderMail(null, 'academy_registration_cancelled', { ...commun, ...v });
    propre(m);
    expect(m.subject).toBe('Inscription annulée : Implantologie');
    expect(['est remboursé', 'examine votre remboursement', 'directement avec lui'].filter((t) => m.text.includes(t))).toEqual([attendu]);
  });

  it('session modifiée : inscrit ou en liste d’attente, avec ou sans lien de connexion', async () => {
    const inscrit = await renderMail(null, 'academy_session_changed', { ...commun, waitlisted: '', onlineUrl: 'https://visio.test/a' });
    const attente = await renderMail(null, 'academy_session_changed', { ...commun, waitlisted: '1', onlineUrl: '' });
    [inscrit, attente].forEach(propre);
    expect(inscrit.text).toContain('à laquelle vous êtes inscrit(e)');
    expect(inscrit.html).toContain('https://visio.test/a');
    expect(attente.text).toContain('en liste d’attente');
    expect(attente.text).not.toContain('Lien de connexion');
  });

  it('remboursement à examiner : adressé à l’équipe, avec référence, objet et montant', async () => {
    const m = await renderMail(null, 'refund_review', { reference: 'WSL1', object: 'Formation : Implantologie', amount: '2 500 MAD', reason: '', link: 'https://admin.wisal.ma/paiements' });
    propre(m);
    for (const t of ['WSL1', 'Formation : Implantologie', '2 500 MAD']) expect(m.text).toContain(t);
    expect(m.text).not.toContain('Raison');
    expect(audienceFor('refund_review')).toBe('team');
  });
});
