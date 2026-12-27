import { and, eq, isNull, sql } from 'drizzle-orm';
import express from 'express';
import cookieParser from 'cookie-parser';
import { SignJWT } from 'jose';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { academyCourses, academyRegistrations, academySessions, accessRequests, consentTexts, emailUsage, jobApplications, leadConsents, leadEvents, leads, memberships, notifications, paymentEvents, payments, reports, staffNotifications, users } from '../src/db/schema.js';
import { CONTENT_INDEX } from '../src/modules/content/content.registry.js';
import { cmiClosed, computeHash } from '../src/modules/payments/cmi.js';
import { env } from '../src/config/env.js';
import { handleCallback, handleReturn } from '../src/modules/payments/payments.service.js';
import { dayPeriod, monthPeriod } from '../src/modules/emails/emails.service.js';
import { NDA_VERSION } from '../src/modules/transfer/transfer.nda.js';
import { envSchema } from '../src/config/env.schema.js';
import { createGlobalLimiter } from '../src/shared/middlewares/rateLimit.js';
import { devOutbox, sendMail, setMailTransport } from '../src/shared/email/mailer.js';
import { account, makeListing } from './annonces.helpers.js';
import { agent, flushOutbox, partnerShare, registeredAgent, resetDb, staffAgent, validUser } from './helpers.js';

/** Lot sécurité du 27/12/2026 (SECURITE_REVALIDATION.md) : un test par défaut reproduit. */
beforeEach(resetDb);
afterEach(() => setMailTransport());

const EMAIL = 'dr.amal@example.ma';
/** Seul type ouvert à un visiteur sans compte sur cette route. */
const visiteur = { rubric: 'transfer', type: 'cession_cabinet', name: 'Visiteur Inconnu', email: EMAIL, phone: '0699999999' };
const demande = (over: object = {}) => ({ rubric: 'finance', type: 'demande_financement', city: 'Casablanca', message: 'Achat d’un fauteuil', data: {}, ...over });
const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');

describe('E1 : accord coché par un visiteur à l’adresse d’un compte existant', () => {
  it('rien n’est accordé au nom du titulaire ; l’équipe lit les coordonnées saisies ; le titulaire confirme lui-même', async () => {
    const dr = await registeredAgent();
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const coche = await partnerShare();
    const partnerId = coche.partnerConsents[0]!.partnerId;
    const visitor = await agent();
    devOutbox.length = 0;
    const res = await visitor.post('/api/leads', { ...demande(coche), ...visiteur, partnerConsent: true });
    expect([res.status, Object.keys(res.body).sort()]).toEqual([201, ['callbackBy', 'id', 'reference']]);
    expect(await db.select().from(leadConsents)).toHaveLength(0);
    const [lead] = await db.select().from(leads);
    expect(lead!.partnerConsentAt).toBeNull();

    const saisies = { name: 'Visiteur Inconnu', email: EMAIL, phone: '+212699999999', source: 'form' };
    expect((await sales.get(`/api/admin/crm/leads/${lead!.id}`)).body.contact).toEqual(saisies);
    expect((await sales.get('/api/admin/crm/leads')).body.items[0].contact).toEqual(saisies);
    for (const m of devOutbox.filter((x) => x.tag === 'lead_alert')) expect(m.text).not.toContain('Bennani');
    expect(JSON.stringify(await db.select().from(staffNotifications))).not.toContain('Bennani');
    const csv = (await sales.get('/api/admin/ops/leads/export.csv')).text;
    expect(csv).toContain('Visiteur Inconnu');
    expect(csv).not.toContain('Bennani');
    const transmettre = () => sales.post(`/api/admin/crm/leads/${lead!.id}/activities`, { type: 'transferred_to_partner', body: 'Dossier envoyé', partnerId });
    expect((await transmettre()).body.code).toBe('NO_PARTNER_CONSENT');

    // Double clic : la même demande, pas une seconde
    await visitor.post('/api/leads', { ...demande(coche), ...visiteur }).expect(201);
    expect(await db.select().from(leads)).toHaveLength(1);
    expect(await db.select().from(leadConsents)).toHaveLength(0);

    const mine = (await dr.get(`/api/leads/mine/${lead!.id}`)).body;
    expect(mine.consentRequests).toMatchObject([{ partnerId }]);
    expect(await db.select().from(notifications).where(eq(notifications.type, 'lead.consent_requested'))).toHaveLength(1);
    await dr.post(`/api/leads/mine/${lead!.id}/consents`, { partnerId, consentVersion: mine.consentRequests[0].version }).expect(204);
    expect(await db.select().from(leadConsents)).toMatchObject([{ origin: 'space', partnerId }]);
    await transmettre().then((r) => expect(r.status).toBe(201));
  });

  it('compte pas encore confirmé : pas d’accord non plus ; visiteur sans compte et compte connecté : comme avant', async () => {
    const coche = await partnerShare();
    const visitor = await agent();
    await visitor.post('/api/auth/register', validUser()).expect(202);
    await visitor.post('/api/leads', { ...demande(coche), ...visiteur }).expect(201);
    expect(await db.select().from(leadConsents)).toHaveLength(0);
    await visitor.post('/api/leads', { ...demande(coche), ...visiteur, email: 'inconnu@example.ma' }).expect(201);
    expect(await db.select().from(leadConsents)).toHaveLength(1);
    const dr = await registeredAgent({ email: 'autre@example.ma' });
    await dr.post('/api/leads', demande(coche)).expect(201);
    expect(await db.select().from(leadConsents)).toHaveLength(2);
  });
});

it('E1 : les réponses ne disent pas si l’adresse a un compte, quel que soit l’ordre des cases', async () => {
  await registeredAgent();
  const { partnerConsents } = await partnerShare();
  const [oui, non] = [{ partnerConsents }, { partnerConsents: [] }];
  const suites: object[][] = [
    [{ partnerConsent: false }, { partnerConsent: true }, { partnerConsent: true }, { partnerConsent: false }, { partnerConsent: true }, { partnerConsent: true }],
    [oui, non, oui, oui, non, oui],
    [non, oui, {}, oui, { ...oui, partnerConsent: true }, non, { partnerConsent: true }, oui],
  ];
  const { createLead } = await import('../src/modules/leads/leads.service.js');
  const v = await agent();
  // Rang de la demande rendue à chaque envoi : 0, 0, 1… pour la même référence, la même, une autre
  const rangs = async (email: string, suite: object[], i: number, envoyer: (corps: Record<string, unknown>) => Promise<string>) => {
    const refs: string[] = [];
    for (const s of suite) refs.push(await envoyer({ ...demande({ message: `Suite ${i}`, ...s }), ...visiteur, email }));
    return refs.map((r) => [...new Set(refs)].indexOf(r));
  };
  const parRoute = async (corps: object) => { const r = await v.post('/api/leads', corps); expect(r.status).toBe(201); return r.body.reference as string; };
  const deux = suites[0]!.slice(0, 2);
  expect(await rangs(EMAIL, deux, 9, parRoute)).toEqual(await rangs('inconnu@example.ma', deux, 9, parRoute));
  // Suites longues : sans la route, limitée à cinq envois par heure et par adresse
  const direct = async ({ name, email, phone, ...input }: Record<string, unknown>) => (await createLead(db, { name, email, phone } as never, { partnerConsent: false, source: {}, ...input } as never)).reference;
  for (const [i, suite] of suites.entries()) {
    const inconnue = await rangs('inconnu@example.ma', suite, i, direct);
    expect(new Set(inconnue).size, `suite ${i}`).toBeGreaterThan(1);
    expect(await rangs(EMAIL, suite, i, direct), `suite ${i}`).toEqual(inconnue);
  }
  // Rien n'a été accordé au nom du titulaire
  expect(await db.select().from(leadConsents).innerJoin(leads, eq(leads.id, leadConsents.leadId)).where(eq(leads.guestEmail, EMAIL))).toHaveLength(0);
  expect(await db.select().from(leads).where(and(eq(leads.guestEmail, EMAIL), sql`${leads.partnerConsentAt} is not null`))).toHaveLength(0);
}, 60_000);

it('E1 : un visiteur ne retire pas l’accord confirmé par le titulaire', async () => {
  // Adresse propre à cet essai : cinq envois par heure et par adresse, pour tout le fichier
  const email = 'titulaire@example.ma';
  const dr = await registeredAgent({ email });
  const coche = await partnerShare();
  const v = await agent();
  await v.post('/api/leads', { ...demande(coche), ...visiteur, email }).expect(201);
  const [lead] = await db.select().from(leads);
  await dr.post(`/api/leads/mine/${lead!.id}/consents`, coche.partnerConsents[0]).expect(204);
  const r = await v.post('/api/leads', { ...demande({ partnerConsents: [] }), ...visiteur, email });
  expect(r.body.reference).toBe(lead!.reference);
  expect(await db.select().from(leadConsents)).toMatchObject([{ origin: 'space', withdrawnAt: null }]);
  expect(await db.select().from(notifications).where(eq(notifications.type, 'lead.consent_withdrawn'))).toHaveLength(0);
});

describe('limites', () => {
  it('trente envois d’e-mail par heure et par adresse IP, quelle que soit l’adresse e-mail et la route', async () => {
    const v = await agent();
    for (let i = 0; i < 30; i++) expect((await v.post('/api/newsletter/subscribe', { email: `n${i}@example.ma` })).status).toBe(202);
    for (const [url, body] of [['/api/newsletter/subscribe', { email: 'n99@example.ma' }], ['/api/auth/register', validUser({ email: 'x@example.ma' })], ['/api/auth/forgot-password', { email: 'y@example.ma' }], ['/api/auth/resend-verification', { email: 'z@example.ma' }]] as const)
      expect((await v.post(url, body)).status, url).toBe(429);
    expect(await db.select().from(users)).toHaveLength(0);
  });

  it('signalement d’un visiteur : un seul ouvert par annonce et par adresse, dix par heure ; un second traitement ne change rien', async () => {
    const owner = await account('proprio@example.ma');
    const l = await makeListing(owner.id);
    const v = await agent();
    const signaler = (id: string, reason = 'fraud') => v.post(`/api/immo/listings/${id}/report`, { reason }).then((r) => r.status);
    expect(await Promise.all([signaler(l.id), signaler(l.id), signaler(l.id, 'already_rented')])).toEqual([202, 202, 202]);
    const [r] = await db.select().from(reports);
    expect(await db.select().from(reports)).toHaveLength(1);

    const [a, b] = [await staffAgent('nadia@wisal.ma', 'moderator'), await staffAgent('omar@wisal.ma', 'moderator')];
    await a.post(`/api/admin/moderation/reports/${r!.id}`, { status: 'resolved' }).expect(200);
    const second = await b.post(`/api/admin/moderation/reports/${r!.id}`, { status: 'dismissed' });
    expect([second.status, second.body.status, second.body.resolvedById]).toEqual([200, 'resolved', a.id]);
    // Traité : l'annonce peut être signalée de nouveau
    expect(await signaler(l.id)).toBe(202);
    expect(await db.select().from(reports)).toHaveLength(2);
    for (let i = 0; i < 6; i++) expect(await signaler((await makeListing(owner.id)).id)).toBe(202);
    expect(await signaler(l.id)).toBe(429);
  });

  it('lectures et écritures comptées à part ; une personne connectée a son compteur, pas celui de l’adresse', async () => {
    const app = express();
    app.use(cookieParser());
    app.use(createGlobalLimiter(2, undefined, undefined, 4));
    app.all('/', (_req, res) => void res.status(204).end());
    const token = (sub: string, key = process.env.JWT_SECRET!) => new SignJWT({ sid: 's', kind: 'staff' }).setProtectedHeader({ alg: 'HS256' }).setSubject(sub).setIssuer('wisal').setExpirationTime('5m').sign(new TextEncoder().encode(key));
    const serie = async (method: 'get' | 'post', n: number, at?: string) => {
      const out: number[] = [];
      for (let i = 0; i < n; i++) out.push((await request(app)[method]('/').set('Cookie', at ? [`wisal_at=${at}`] : [])).status);
      return out;
    };
    expect(await serie('get', 5)).toEqual([204, 204, 204, 204, 429]);
    // Les lectures n'ont pas entamé les écritures
    expect(await serie('post', 3)).toEqual([204, 204, 429]);
    // Même adresse IP, déjà bloquée : deux comptes connectés passent, chacun avec son compteur
    const [a, b] = [await token('a'), await token('b')];
    expect(await serie('get', 5, a)).toEqual([204, 204, 204, 204, 429]);
    expect(await serie('get', 1, b)).toEqual([204]);
    // Jeton forgé : l'adresse IP compte
    expect(await serie('get', 1, await token('c', 'x'.repeat(40)))).toEqual([429]);
  });
});

describe('quota d’e-mails', () => {
  const regler = async (count: number) => void (await db.insert(emailUsage).values([{ kind: 'day', period: dayPeriod(), count }, { kind: 'month', period: monthPeriod(), count }]).onConflictDoUpdate({ target: [emailUsage.kind, emailUsage.period], set: { count } }));
  const mail = (tag: string, i = 0) => ({ to: `dr${i}@exemple.ma`, subject: 'S', html: '<p>x</p>', text: 'x', tag });
  const compte = async () => (await db.select().from(emailUsage).where(eq(emailUsage.kind, 'day')))[0]!.count;

  it('dix envois simultanés pour une place : un seul part ; un échec rend sa place', async () => {
    await regler(89);
    setMailTransport(async () => { await new Promise((ok) => setTimeout(ok, 50)); return { id: 'x' }; });
    const r = await Promise.all(Array.from({ length: 10 }, (_, i) => sendMail(mail('lead_ack', i))));
    expect(r.filter((x) => x?.status === 'sent')).toHaveLength(1);
    expect(await compte()).toBe(90);
    setMailTransport(async () => { throw new Error('refus'); });
    await expect(sendMail(mail('login_code'))).rejects.toThrow('refus');
    expect(await compte()).toBe(90);
  });

  it('les codes de connexion gardent leur part : inscriptions et envois ordinaires s’arrêtent avant le plafond', async () => {
    await regler(94);
    expect(await sendMail(mail('lead_ack'))).toMatchObject({ status: 'deferred' });
    expect(await sendMail(mail('verify_email'))).toMatchObject({ status: 'sent' });
    expect(await sendMail(mail('verify_email'))).toMatchObject({ status: 'failed' });
    for (const tag of ['login_code', 'login_otp', 'reset_password']) expect(await sendMail(mail(tag))).toMatchObject({ status: 'sent' });
  });
});

describe('paiement CMI : interrupteur et mode test', () => {
  const base = { NODE_ENV: 'production', CMI_ENABLED: true, CMI_TEST_AUTORISE: false, CMI_CLIENT_ID: '6', CMI_STORE_KEY: 'k', API_PUBLIC_URL: 'https://api.example.ma', CMI_TEST_MODE: false, CMI_GATEWAY_URL: 'https://payment.example.ma/fim' } as const;
  it.each([
    ['ouvert', {}, null],
    ['clés seules', { CMI_ENABLED: false }, 'off'],
    ['clé absente', { CMI_STORE_KEY: undefined }, 'incomplete'],
    ['mode test en production', { CMI_TEST_MODE: true }, 'test_in_production'],
    ['passerelle de test, mode test nié', { CMI_GATEWAY_URL: 'https://testpayment.cmi.co.ma/fim/est3Dgate' }, 'test_in_production'],
    ['recette autorisée', { CMI_TEST_MODE: true, CMI_TEST_AUTORISE: true }, null],
    ['poste de développement', { CMI_TEST_MODE: true, NODE_ENV: 'development' }, null],
  ] as const)('%s', (_nom, over, attendu) => expect(cmiClosed({ ...base, ...over })).toBe(attendu));

  it('fermé : un vrai rappel signé est refusé et noté « closed » sur le paiement ; un faux reste « rejected_hash »', async () => {
    const [p] = await db.insert(payments).values({ reference: 'WPTESTFERME0000000001', payableType: 'credit_pack', payableId: crypto.randomUUID(), payerEmail: EMAIL, amountCents: 10_000, expiresAt: new Date(Date.now() + 3600_000) }).returning();
    const champs = { oid: p!.reference, amount: '100.00', ProcReturnCode: '00', Response: 'Approved' };
    const HASH = computeHash(champs, process.env.CMI_STORE_KEY!);
    env.CMI_ENABLED = false;
    try {
      expect(await handleCallback(db, { ...champs, HASH })).toBe(false);
      expect((await handleReturn(db, 'fail', { ...champs, HASH })).valid).toBe(false);
      expect(await handleCallback(db, { ...champs, HASH: 'faux' })).toBe(false);
    } finally {
      env.CMI_ENABLED = true;
    }
    const events = await db.select().from(paymentEvents).where(eq(paymentEvents.reference, p!.reference));
    expect(events.map((e) => [e.source, e.outcome, e.hashValid, e.paymentId === p!.id]).sort()).toEqual([['callback', 'closed', true, true], ['callback', 'rejected_hash', false, false], ['return_fail', 'closed', true, true]]);
    expect((await db.select().from(payments).where(eq(payments.id, p!.id)))[0]!.status).toBe('created');
  });

  it('coupé par défaut', () => {
    const { CMI_ENABLED: _e, ...sans } = process.env;
    expect(envSchema.parse(sans)).toMatchObject({ CMI_ENABLED: false, CMI_TEST_AUTORISE: false });
  });
});

describe('E3 : le cédant ne lit le nom et le message du repreneur qu’avec son accord', () => {
  const MESSAGE = 'Chirurgien-dentiste, projet d’installation à Casablanca.';
  async function room(accord: boolean) {
    const seller = await account('cedant@example.ma');
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const buyer = await account('repreneur@example.ma', { accountType: 'buyer', organizationName: undefined, firstName: 'Yasmine', lastName: 'Alaoui' });
    const l = await makeListing(seller.id, { rubric: 'transfer' });
    const texte = (await buyer.get('/api/transfer/share-consent')).body as { version: string; text: string };
    const r = await buyer.post(`/api/transfer/listings/${l.id}/access`, { message: MESSAGE, acceptNda: true, ndaVersion: NDA_VERSION, ...(accord ? { shareConsentVersion: texte.version } : {}) });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    await sales.post(`/api/admin/transfer/access-requests/${r.body.id}`, { decision: 'prequalify' }).expect(200);
    const vues = async () => [(await seller.get('/api/transfer/my-access-requests')).body.items[0], (await seller.get(`/api/transfer/my-listings/${l.id}/access-requests`)).body.items[0]];
    return { seller, sales, buyer, l, id: r.body.id as string, texte, vues, partage: `/api/transfer/my-requests/${r.body.id}/share` };
  }

  it('sans accord : demande anonyme avec le type de compte, l’équipe voit tout ; accord donné puis retiré', async () => {
    const s = await room(false);
    for (const v of await s.vues()) {
      expect(v).toMatchObject({ identityShared: false, message: null, buyer: { id: s.id, firstName: 'Repreneur (nom non communiqué)', lastName: '', accountType: 'buyer' } });
      expect(JSON.stringify(v)).not.toMatch(new RegExp(`Yasmine|Alaoui|installation|${s.buyer.id}`));
    }
    expect((await s.sales.get('/api/admin/transfer/access-requests?status=prequalified')).body.items[0]).toMatchObject({ message: MESSAGE, buyer: { firstName: 'Yasmine' }, identityShared: false });
    // Un autre compte ne peut pas consentir à sa place
    expect((await s.seller.post(s.partage, { consentVersion: s.texte.version })).status).toBe(404);
    expect((await s.buyer.post(s.partage, { consentVersion: 'a' })).body.code).toBe('CONSENT_TEXT_CHANGED');
    await s.buyer.post(s.partage, { consentVersion: s.texte.version }).expect(204);
    for (const v of await s.vues()) expect(v).toMatchObject({ identityShared: true, message: MESSAGE, buyer: { firstName: 'Yasmine', lastName: 'Alaoui' } });
    expect((await s.buyer.get('/api/transfer/my-requests')).body.items[0].shareConsentAt).toEqual(expect.any(String));
    const [avant] = await db.select().from(accessRequests);
    await s.buyer.send('delete', s.partage).expect(204);
    await s.buyer.send('delete', s.partage).expect(204);
    for (const v of await s.vues()) expect(v).toMatchObject({ identityShared: false, message: null });
    // La date de l'accord reste comme preuve
    expect((await db.select().from(accessRequests))[0]).toMatchObject({ shareConsentAt: avant!.shareConsentAt, shareWithdrawnAt: expect.any(Date) });
    expect((await s.buyer.get('/api/transfer/my-requests')).body.items[0].shareConsentAt).toBeNull();
  });

  it('accord dès la demande : daté, texte exact gardé ; journal des lectures sans nom ni adresse IP après retrait', async () => {
    const s = await room(true);
    expect((await db.select().from(accessRequests))[0]).toMatchObject({ shareConsentAt: expect.any(Date), shareConsentVersion: s.texte.version, shareWithdrawnAt: null });
    expect(await db.select().from(consentTexts)).toMatchObject([{ version: s.texte.version, body: s.texte.text }]);
    await s.seller.a.post(`/api/transfer/my-listings/${s.l.id}/documents`).set('X-CSRF-Token', s.seller.csrf).attach('file', pdf, 'Bilan.pdf').expect(201);
    await s.seller.post(`/api/transfer/my-listings/${s.l.id}/access-requests/${s.id}`, { decision: 'approve' }).expect(200);
    await flushOutbox();
    const docs = async (ag: typeof s.seller) => (await ag.get(`/api/transfer/listings/${s.l.id}/documents`)).body;
    const lien = (await s.buyer.get(`/api/transfer/documents/${(await docs(s.buyer)).items[0].id}/link`)).body.url as string;
    await s.buyer.get(lien).expect(200);
    expect((await docs(s.seller)).accessLog).toMatchObject([{ userId: s.buyer.id, ip: null }]);
    await s.buyer.send('delete', s.partage).expect(204);
    expect((await docs(s.seller)).accessLog).toMatchObject([{ userId: null, ip: null }]);
  });
});

it('E4 : aucun texte par défaut n’annonce un envoi des coordonnées à l’annonceur', () => {
  const textes = ['site.immo.coordonnees_destinataires', 'site.immo.vos_coordonnees_ne_sont_transmises_qu_a', 'site.immo.vos_coordonnees_ne_sont_transmises_qu_a_2'].map((k) => JSON.stringify(CONTENT_INDEX.get(k)));
  for (const t of textes) {
    expect(t).toContain('Vos coordonnées vont à l’équipe Wisal');
    expect(t).not.toMatch(/Wisal et à l’annonceur/);
  }
});

it('E5 : compte supprimé, l’équipe est chargée de prévenir le partenaire déjà servi, pas les autres', async () => {
  const dr = await account(EMAIL);
  const sales = await staffAgent('karim@wisal.ma', 'sales');
  const coche = await partnerShare();
  const partnerId = coche.partnerConsents[0]!.partnerId;
  const { id } = (await dr.post('/api/leads', demande(coche)).expect(201)).body;
  await dr.post('/api/leads', demande({ ...coche, message: 'Jamais transmise' })).expect(201);
  await sales.post(`/api/admin/crm/leads/${id}/activities`, { type: 'transferred_to_partner', body: 'Dossier envoyé', partnerId }).expect(201);
  await dr.send('delete', '/api/account', { password: 'MotDePasse2026', confirm: 'SUPPRIMER' }).expect(204);
  const alertes = await db.select().from(staffNotifications).where(sql`${staffNotifications.payload}->>'kind' = 'consent_withdrawn'`);
  expect(alertes.map((a) => a.payload)).toMatchObject([{ leadId: id, partnerId }]);
  expect(await db.select().from(leadConsents).where(isNull(leadConsents.withdrawnAt))).toHaveLength(0);
});

describe('E6 et comptes suspendus', () => {
  const H = 3600_000;
  async function formation() {
    const org = await account('organisme@example.ma', { accountType: 'training_org', organizationName: 'Implanto Academy' });
    await flushOutbox();
    const [m] = await db.select({ id: memberships.organizationId }).from(memberships).where(eq(memberships.userId, org.id));
    const [c] = await db.insert(academyCourses).values({ slug: 'chirurgie', title: 'Chirurgie guidée', summary: 's', description: 'd', theme: 'implantologie', format: 'in_person', durationHours: 7, organizationId: m!.id, createdById: org.id, status: 'published', publishedAt: new Date() } as typeof academyCourses.$inferInsert).returning();
    const [s] = await db.insert(academySessions).values({ courseId: c!.id, startsAt: new Date(Date.now() + 240 * H), endsAt: new Date(Date.now() + 246 * H), city: 'Rabat', capacity: 3, price: 0 } as typeof academySessions.$inferInsert).returning();
    return { org, courseId: c!.id, sessionId: s!.id };
  }

  it('sans la preuve de lecture : inscription acceptée, nom seul pour l’organisme ; avec : coordonnées', async () => {
    const f = await formation();
    const [ancien, nouveau] = [await registeredAgent({ email: 'ancien@example.ma' }), await registeredAgent({ email: 'nouveau@example.ma' })];
    await ancien.post(`/api/academy/sessions/${f.sessionId}/register`, {}).expect(201);
    const { version } = (await nouveau.get(`/api/academy/courses/${f.courseId}/contact-notice`)).body;
    await nouveau.post(`/api/academy/sessions/${f.sessionId}/register`, { contactNoticeVersion: version }).expect(201);
    const { items } = (await f.org.get(`/api/academy/manage/sessions/${f.sessionId}/registrations`)).body;
    expect(items).toMatchObject([{ contactShared: false, firstName: 'Amal', email: null, phone: null }, { contactShared: true, email: 'nouveau@example.ma' }]);
    expect(await db.select().from(academyRegistrations).where(eq(academyRegistrations.status, 'confirmed'))).toHaveLength(2);
  });

  it('responsable de formation ou recruteur suspendu : aucun e-mail nominatif', async () => {
    const f = await formation();
    const job = await makeListing(f.org.id, { rubric: 'career' });
    await db.update(users).set({ status: 'disabled' }).where(eq(users.id, f.org.id));
    const dr = await registeredAgent({ firstName: 'Salma', accountType: 'candidate', organizationName: undefined });
    devOutbox.length = 0;
    await dr.post(`/api/academy/sessions/${f.sessionId}/register`, {}).expect(201);
    const r = await dr.a.post(`/api/career/jobs/${job.id}/apply`).set('X-CSRF-Token', dr.csrf).attach('cv', pdf, 'CV.pdf');
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(await db.select().from(jobApplications)).toHaveLength(1);
    expect(devOutbox.filter((m) => m.to === 'organisme@example.ma')).toEqual([]);
  });
});

it('CRM : changement d’étape et attribution rejoués sans effet', async () => {
  const sales = await staffAgent('karim@wisal.ma', 'super_admin');
  const dr = await registeredAgent();
  const { id } = (await dr.post('/api/leads', demande()).expect(201)).body;
  const n = async (type: 'stage_changed' | 'assigned') => (await db.select().from(leadEvents).where(and(eq(leadEvents.leadId, id), eq(leadEvents.type, type)))).length;
  const etape = (body: object) => sales.post(`/api/admin/crm/leads/${id}/stage`, body).then((r) => r.status);
  expect([await etape({ stage: 'contacted', seenStage: 'new' }), await etape({ stage: 'contacted', seenStage: 'new' })]).toEqual([200, 200]);
  expect(await n('stage_changed')).toBe(1);
  // Une note ajoutée est un vrai geste
  expect(await etape({ stage: 'contacted', note: 'Rappel fait' })).toBe(200);
  expect(await n('stage_changed')).toBe(2);
  const [s] = await db.select({ id: users.id }).from(users).where(eq(users.email, 'karim@wisal.ma'));
  for (let i = 0; i < 2; i++) await sales.post(`/api/admin/crm/leads/${id}/assign`, { assigneeId: s!.id }).expect(200);
  expect(await n('assigned')).toBe(1);
});
