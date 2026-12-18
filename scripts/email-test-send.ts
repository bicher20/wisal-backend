/**
 * Test d'envoi réel (workflow GitHub « Test envoi e-mail ») : rend depuis le dépôt le modèle « code de connexion »
 * et un modèle « notification » avec le gabarit commun, puis les envoie via Resend.
 * Usage : DESTINATAIRE=adresse RESEND_API_KEY=… npx tsx scripts/email-test-send.ts
 * La clé n'est jamais affichée ; seuls le statut et l'identifiant Resend sont écrits.
 */
import { appendFile } from 'node:fs/promises';
import { Resend } from 'resend';
import { sampleMail } from '../src/modules/emails/emails.previews.js';
import { resolveLogo } from '../src/shared/email/design/assets.js';

const to = process.env.DESTINATAIRE ?? '';
const key = process.env.RESEND_API_KEY ?? '';
if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) throw new Error('Adresse de destinataire invalide.');
if (!key) throw new Error('RESEND_API_KEY absente.');
const from = process.env.EMAIL_FROM ?? 'Wisal <noreply@mail.wisal.ma>';
const resend = new Resend(key);
const date = new Date().toISOString().slice(0, 16).replace('T', ' ');
const results: string[] = [];
let failed = false;

for (const sample of ['login_code', 'notification'] as const) {
  const mail = await sampleMail(sample, to, '[Test] ');
  const { html, attachments } = await resolveLogo(mail.html);
  const { data, error } = await resend.emails.send({
    from,
    to,
    subject: mail.subject,
    html,
    text: `${mail.text}\n\n(E-mail de test du gabarit Wisal envoyé le ${date} UTC.)`,
    ...(mail.headers && Object.keys(mail.headers).length ? { headers: mail.headers } : {}),
    ...(attachments.length ? { attachments } : {}),
    tags: [{ name: 'type', value: 'test_envoi' }],
  });
  if (error) {
    failed = true;
    results.push(`- ${sample} : REFUSÉ (${error.name} : ${error.message})`);
  } else {
    results.push(`- ${sample} : accepté, identifiant \`${data?.id}\`, logo ${attachments.length ? 'joint en ligne (CID)' : 'par URL publique'}`);
  }
  await new Promise((r) => setTimeout(r, 700)); // cadence Resend (2 requêtes/s)
}

process.stdout.write(`${results.join('\n')}\n`);
if (process.env.GITHUB_STEP_SUMMARY) {
  await appendFile(process.env.GITHUB_STEP_SUMMARY, `### Test du gabarit e-mail Wisal\n${results.join('\n')}\n- Expéditeur : ${from}\n- Vérifier la réception (boîte principale ou spam), le rendu clair/sombre et le détail dans Resend → Logs.\n`);
}
process.exit(failed ? 1 : 0);
