/**
 * File des e-mails des mesures (appelé par worker.mjs ; faux envoi, adresses en « .test »).
 *   file-emails.mts remplir <n>      n e-mails de newsletter, par le vrai chemin (journal puis file)
 *   file-emails.mts code             un code de connexion ; rend l'identifiant de sa ligne du journal
 *   file-emails.mts vider <n>        traite la file sans cadence, avec n envois à la fois ; rend la durée
 */
import { Worker, type Job } from 'bullmq';
import { sql } from 'drizzle-orm';
import { env } from '../../src/config/env.js';
import { db, pool } from '../../src/db/client.js';
import { traiterEmail } from '../../src/modules/emails/emails.worker.js';
import { setSetting } from '../../src/modules/settings/settings.service.js';
import { sendMail, setMailTransport, type Mail } from '../../src/shared/email/mailer.js';
import { closeQueues, fermerProducteur, getEmailQueue, QUEUES } from '../../src/shared/jobs/queues.js';
import { bullConnection } from '../../src/shared/jobs/redis.js';

if (!/^\/[a-z0-9_]*mesures/.test(new URL(env.DATABASE_URL).pathname) || env.RESEND_API_KEY) throw new Error('Réservé à la base « mesures », sans clé Resend');
const [action, n = '1'] = process.argv.slice(2);
const mail = (i: number, tag: string): Mail => ({ to: `compte.${i}@mesures.wisal.test`, subject: `Message fictif ${i}`, html: `<p>${'Contenu fictif des mesures. '.repeat(80)}</p>`, text: 'Contenu fictif des mesures.', tag });
const debut = performance.now();
const rendre = (o: Record<string, unknown>) => process.stdout.write(`\nRESULTAT ${JSON.stringify({ ms: Math.round(performance.now() - debut), ...o })}\n`);

if (action === 'remplir') {
  // Plafonds de l'offre gratuite levés : ils reporteraient la newsletter au lendemain
  const [equipe] = (await db.execute<{ id: string }>(sql`select id from users where kind = 'staff' order by id limit 1`)).rows;
  await setSetting(db, 'emails.quota', { proMode: true, dailyCap: 1_000_000, monthlyCap: 10_000_000, engagementDeferPct: 100, marketingDeferPct: 100, alertPct: 100 }, equipe!.id);
  for (let i = 0; i < Number(n); i += 20) await Promise.all(Array.from({ length: Math.min(20, Number(n) - i) }, (_, k) => sendMail(mail(1 + ((i + k) % 1000), 'newsletter_issue'))));
  rendre({ n: Number(n) });
} else if (action === 'code') {
  await sendMail(mail(1, 'login_code'));
  const { rows } = await db.execute<{ id: string }>(sql`select id from email_deliveries where template = 'login_code' order by created_at desc limit 1`);
  rendre({ id: rows[0]!.id });
} else if (action === 'vider') {
  setMailTransport(async () => ({ id: null }));
  const attendus = await getEmailQueue().getJobCountByTypes('waiting', 'prioritized');
  let faits = 0;
  const w = new Worker<Mail>(QUEUES.emails, (job: Job<Mail>, jeton) => traiterEmail(job, jeton), { connection: bullConnection, concurrency: Number(n), autorun: false });
  const fini = new Promise<void>((ok) => w.on('completed', () => { if (++faits === attendus) ok(); }));
  void w.run();
  if (attendus) await fini;
  rendre({ faits });
  await w.close();
} else throw new Error('Action attendue : remplir, code ou vider');
await closeQueues();
fermerProducteur();
await pool.end();
process.exit(0);
