import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { emailDeliveries, supplyOrders, users } from '../src/db/schema.js';
import { anonymizeAccount } from '../src/modules/account/account.service.js';
import { updateUser } from '../src/modules/admin-content/admin-accounts.service.js';
import { resendDelivery } from '../src/modules/emails/emails.service.js';
import { sendOrderEmail } from '../src/modules/supply/supply.emails.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { agent, partnerShare, registeredAgent, resetDb, staffAgent } from './helpers.js';

/** Compte de chaque e-mail (`email_deliveries.user_id`, migration 0061) ; lignes d'avant : tests/emails-attente.test.ts. */
beforeEach(resetDb);
const compte = async (email: string) => (await db.select().from(users).where(eq(users.email, email)))[0]!;
const lire = async (id: string) => (await db.select().from(emailDeliveries).where(eq(emailDeliveries.id, id)))[0]!;
const demande = async () => ({ rubric: 'finance', type: 'demande_financement', message: 'Un projet de cabinet.', data: {}, source: {}, ...(await partnerShare()) });
/** Modèle inconnu de l'ancienne liste : seul le compte de la ligne peut le rattacher. */
const ligne = async (userId: string | null, to: string, over: object = {}) =>
  (await db.insert(emailDeliveries).values({ template: 'modele_futur', recipients: [to], subject: 'S', audience: 'user', userId, payload: { subject: 'S', html: '<p>Bonjour Amal</p>', text: 't' }, ...over }).returning())[0]!.id;

it('chaque envoi du code dit de quel compte il s’agit', () => {
  const fichiers = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && !f.replaceAll('\\', '/').endsWith('shared/email/mailer.ts'));
  const oublis: string[] = [];
  let vus = 0;
  for (const f of fichiers) {
    const code = readFileSync(join('src', f), 'utf8');
    for (const m of code.matchAll(/\b(?:sendMail|inscrireMail)\((?=[^)])/g)) {
      let i = m.index + m[0].length;
      const debut = i;
      for (let n = 1; n; i++) n += code[i] === '(' ? 1 : code[i] === ')' ? -1 : 0;
      const appel = code.slice(debut, i - 1);
      if (/^\s*\{ to, subject, html/.test(appel)) continue; // exemple en commentaire (policy.ts)
      vus++;
      // `mail` : objet construit par requestConsents, seul endroit de son fichier qui porte ce modèle
      if (appel === 'mail' ? !/tag: 'consent_request', userId/.test(readFileSync('src/modules/consents/consents.service.ts', 'utf8')) : !/\buserId\b/.test(appel)) oublis.push(`${f} : ${appel.slice(0, 80)}`);
    }
  }
  expect(vus).toBeGreaterThan(25);
  expect(oublis).toEqual([]);
});

it('demande d’un compte ou d’un visiteur à la même adresse : seul l’e-mail du compte porte son identifiant', async () => {
  const dr = await registeredAgent();
  const u = await compte('dr.amal@example.ma');
  await dr.post('/api/leads', await demande()).expect(201);
  const v = await agent();
  await v.post('/api/leads', { ...(await demande()), rubric: 'transfer', type: 'cession_cabinet', name: 'Visiteur', email: 'visiteur@example.ma', phone: '0661223344' }).expect(201);
  const rows = await db.select({ t: emailDeliveries.template, u: emailDeliveries.userId }).from(emailDeliveries);
  const de = (t: string) => rows.filter((r) => r.t === t).map((r) => r.u);
  expect([de('verify_email'), de('lead_ack'), de('guest_lead_ack')]).toEqual([[u.id], [u.id], [null]]);
});

it('commande : rattachée au compte seulement si elle part à son adresse', async () => {
  await registeredAgent();
  const u = await compte('dr.amal@example.ma');
  for (const [code, email] of [['S-1', 'DR.amal@example.ma'], ['S-2', 'comptable@example.ma']] as const) {
    const [o] = await db.insert(supplyOrders).values({ code, userId: u.id, firstName: 'A', lastName: 'B', email, phone: '0661223344', address: 'rue', city: 'Rabat', subtotalCents: 1, totalCents: 1, paymentMethod: 'cod', sellerName: 'Wisal' }).returning();
    await sendOrderEmail(db, o!, 'received');
  }
  const rows = await db.select().from(emailDeliveries).where(eq(emailDeliveries.template, 'supply_order_received'));
  expect(Object.fromEntries(rows.map((r) => [r.recipients[0], r.userId]))).toEqual({ 'DR.amal@example.ma': u.id, 'comptable@example.ma': null });
});

describe('adresse changée puis compte supprimé', () => {
  it('e-mail déplacé, parti, puis second changement : effacé avec le compte (T1) ; ligne d’avant déplacée aussi ; le visiteur garde la sienne', async () => {
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    await registeredAgent();
    const u = await compte('dr.amal@example.ma');
    const attente = { status: 'deferred' as const, deferredUntil: new Date(Date.now() + 3600_000), createdAt: new Date(Date.now() - 60_000) };
    const nouvelle = await ligne(u.id, u.email, attente);
    const avant = await ligne(null, u.email, { ...attente, template: 'lead_ack' });
    const visiteur = await ligne(null, u.email, attente);
    await updateUser(db, u.id, { email: 'b@example.ma' }, boss.id);
    expect([(await lire(nouvelle)).recipients, (await lire(avant)).recipients, (await lire(visiteur)).recipients]).toEqual([['b@example.ma'], ['b@example.ma'], ['dr.amal@example.ma']]);
    await db.update(emailDeliveries).set({ status: 'sent', deferredUntil: null });
    await updateUser(db, u.id, { email: 'c@example.ma' }, boss.id);
    await anonymizeAccount(db, await compte('c@example.ma'), boss.id);
    const anonyme = { recipients: [`supprime-${u.id}@wisal.invalid`], payload: null };
    for (const id of [nouvelle, avant]) expect(await lire(id)).toMatchObject(anonyme);
    expect(await lire(visiteur)).toMatchObject({ recipients: ['dr.amal@example.ma'], payload: { subject: 'S' } });
    // Les deux avis de changement partis aux anciennes adresses aussi : ils portent son prénom
    const avis = await db.select().from(emailDeliveries).where(eq(emailDeliveries.template, 'account_email_changed'));
    expect(avis).toEqual([expect.objectContaining(anonyme), expect.objectContaining(anonyme)]);
    const reste = await db.select().from(emailDeliveries).where(and(isNull(emailDeliveries.userId), sql`${emailDeliveries.recipients}[1] like '%example.ma'`));
    expect(reste.map((r) => r.id)).toEqual([visiteur]);
  });

  it('renvoi : à l’adresse actuelle, la nouvelle ligne garde le compte ; l’avis de changement reste à l’ancienne', async () => {
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    await registeredAgent();
    const u = await compte('dr.amal@example.ma');
    const envoye = await ligne(u.id, u.email, { status: 'sent' });
    const relance = await ligne(u.id, u.email, { status: 'sent', priority: 'engagement' });
    await updateUser(db, u.id, { email: 'b@example.ma' }, boss.id);
    const [avis] = await db.select().from(emailDeliveries).where(eq(emailDeliveries.template, 'account_email_changed'));
    devOutbox.length = 0;
    const { id } = await resendDelivery(db, envoye, boss.id);
    expect(await lire(id)).toMatchObject({ recipients: ['b@example.ma'], userId: u.id, resentFromId: envoye });
    await resendDelivery(db, avis!.id, boss.id);
    expect(devOutbox.map((m) => m.to)).toEqual(['b@example.ma', 'dr.amal@example.ma']);
    await expect(resendDelivery(db, relance, boss.id)).rejects.toMatchObject({ code: 'ADDRESS_CHANGED' });
  });
});
