import { importPKCS8, SignJWT } from 'jose';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { leads, users } from '../src/db/schema.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { agent, registeredAgent, resetDb, staffAgent, validUser } from './helpers.js';

beforeEach(resetDb);

async function googleToken(claims: Record<string, unknown>, aud = 'wisal-test.apps.googleusercontent.com') {
  const key = await importPKCS8(process.env.TEST_GOOGLE_PRIVATE_KEY!, 'RS256');
  return new SignJWT({ email_verified: true, ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .setIssuer('https://accounts.google.com')
    .setAudience(aud)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(key);
}

describe('chat utilisateur ↔ équipe Wisal', () => {
  it('conversation, réponse, non-lus, notifications et emails', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    await setSetting(db, 'leads.teamEmails', ['equipe@wisal.ma'], sales.id);
    const dr = await registeredAgent();
    const conv = await dr.post('/api/chat', { subject: 'Question sur un local', body: 'Bonjour, le local de Maârif est-il encore disponible ?' });
    expect(conv.status).toBe(201);
    expect(devOutbox.some((m) => m.to === 'equipe@wisal.ma' && m.tag === 'chat_team')).toBe(true);

    const inbox = await sales.get('/api/admin/chat?unread=true');
    expect(inbox.body.items).toHaveLength(1);
    await sales.post(`/api/admin/chat/${conv.body.id}/messages`, { body: 'Bonjour, oui, je vous appelle cet après-midi.' }).expect(201);
    expect((await sales.get('/api/admin/chat?unread=true')).body.items).toHaveLength(0);
    expect(devOutbox.some((m) => m.to === 'dr.amal@example.ma' && m.tag === 'chat_reply')).toBe(true);

    expect((await dr.get('/api/chat/unread')).body.unread).toBe(1);
    const thread = await dr.get(`/api/chat/${conv.body.id}`);
    expect(thread.body.messages.map((m: { fromStaff: boolean }) => m.fromStaff)).toEqual([false, true]);
    expect((await dr.get('/api/chat/unread')).body.unread).toBe(0);
    // Assignée automatiquement à celui qui a répondu
    expect(thread.body.conversation.assigneeId).toBe(sales.id);
  });

  it('personne d’autre ne lit la conversation ; un membre sans rôle « sales » ne voit que les siennes', async () => {
    const dr = await registeredAgent();
    const other = await registeredAgent({ email: 'autre@example.ma' });
    const junior = await staffAgent('junior@wisal.ma', 'staff');
    const conv = await dr.post('/api/chat', { subject: 'Facture', body: 'Bonjour' });
    expect((await other.get(`/api/chat/${conv.body.id}`)).status).toBe(404);
    expect((await junior.get(`/api/admin/chat/${conv.body.id}`)).status).toBe(403);
    expect((await junior.get('/api/admin/chat')).body.items).toHaveLength(0);
  });
});

describe('demande de crédits', () => {
  it('crée un lead pour l’équipe, une seule demande ouverte à la fois', async () => {
    const dr = await registeredAgent();
    const res = await dr.post('/api/credits/request', { packKey: 'pro', message: 'Je recrute deux assistantes.' });
    expect(res.status).toBe(201);
    const [lead] = await db.select().from(leads);
    // Rubrique dédiée « Compte » (et non Career) : visible ainsi dans « Mes demandes » et filtrable dans le CRM.
    expect(lead).toMatchObject({ rubric: 'account', type: 'demande_credits' });
    expect((await dr.post('/api/credits/request', {})).body.code).toBe('REQUEST_PENDING');
    const mine = await dr.get('/api/leads/mine');
    expect(mine.body.items[0]).toMatchObject({ rubric: 'account', rubricLabel: 'Compte', title: 'Achat de crédits' });
    expect((await dr.get(`/api/leads/mine/${lead!.id}`)).body).toMatchObject({ rubric: 'account', rubricLabel: 'Compte' });
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const crm = await sales.get('/api/admin/crm/leads?rubric=account');
    expect(crm.status).toBe(200);
    expect(crm.body.items.map((l: { reference: string }) => l.reference)).toEqual([res.body.reference]);
    expect((await sales.get('/api/admin/crm/leads?rubric=career')).body.items).toHaveLength(0);
  });

  it('le formulaire public de demande n’accepte pas la rubrique interne « account »', async () => {
    const dr = await registeredAgent();
    const res = await dr.post('/api/leads', { rubric: 'account', type: 'demande_credits', partnerConsent: false });
    expect(res.status).toBe(400);
  });
});

describe('connexion Google', () => {
  it('première connexion : profil à compléter, puis compte actif avec crédits', async () => {
    const ag = await agent();
    const first = await ag.post('/api/auth/google', { credential: await googleToken({ sub: 'g-123', email: 'Dr.Nora@gmail.com', given_name: 'Nora', family_name: 'Idrissi' }) });
    expect(first.status).toBe(202);
    expect(first.body.profile).toMatchObject({ email: 'dr.nora@gmail.com', firstName: 'Nora' });
    const done = await ag.post('/api/auth/google/complete', { token: first.body.token, phone: '0611223344', accountType: 'practitioner', organizationName: 'Cabinet Nora', city: 'Tanger', acceptTerms: true });
    expect(done.status).toBe(201);
    const me = await ag.get('/api/auth/me');
    expect(me.body).toMatchObject({ email: 'dr.nora@gmail.com', status: 'active', credits: 10 });
    // Connexion suivante : directe
    const again = await (await agent()).post('/api/auth/google', { credential: await googleToken({ sub: 'g-123', email: 'dr.nora@gmail.com' }) });
    expect(again.status).toBe(200);
  });

  it('nom reçu de Google : même règle que l’inscription ; décoré ou absent, la personne le saisit elle-même (Z5)', async () => {
    const ag = await agent();
    const suite = (token: string, over: object = {}) => ag.post('/api/auth/google/complete', { token, phone: '0611223344', accountType: 'practitioner', organizationName: 'Cabinet Nora', acceptTerms: true, ...over });
    const premiere = async (sub: string, noms: object) => (await ag.post('/api/auth/google', { credential: await googleToken({ sub, email: `${sub}@gmail.com`, ...noms }) }).expect(202)).body as { token: string; profile: object };
    const decore = await premiere('g-deco', { given_name: 'ɴora', family_name: 'I\u0336drissi' });
    expect(decore.profile).toMatchObject({ firstName: null, lastName: 'Idrissi' });
    const refus = await suite(decore.token);
    expect([refus.status, refus.body.code]).toEqual([400, 'NAME_REQUIRED']);
    // Le même jeton sert encore : aucun compte bloqué
    const cree = await suite(decore.token, { firstName: 'Nora' });
    expect([cree.status, cree.body.user.firstName, cree.body.user.lastName]).toEqual([201, 'Nora', 'Idrissi']);
    const sans = await premiere('g-sans', { given_name: 'Madonna' });
    expect((await suite(sans.token)).body.code).toBe('NAME_REQUIRED');
  });

  it('rattache un compte existant par email et active un compte en attente', async () => {
    const ag = await agent();
    await ag.post('/api/auth/register', validUser()).expect(202);
    const res = await ag.post('/api/auth/google', { credential: await googleToken({ sub: 'g-777', email: 'dr.amal@example.ma' }) });
    expect(res.status).toBe(200);
    const [u] = await db.select().from(users).where(eq(users.email, 'dr.amal@example.ma'));
    expect(u).toMatchObject({ status: 'active', googleSub: 'g-777' });
  });

  it('refuse les jetons invalides, une autre audience, un email non vérifié et l’équipe Wisal', async () => {
    const ag = await agent();
    expect((await ag.post('/api/auth/google', { credential: await googleToken({ sub: 'x', email: 'a@b.ma' }, 'autre-appli') })).body.code).toBe('GOOGLE_INVALID');
    expect((await ag.post('/api/auth/google', { credential: await googleToken({ sub: 'x', email: 'a@b.ma', email_verified: false }) })).body.code).toBe('GOOGLE_INVALID');
    expect((await ag.post('/api/auth/google', { credential: 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.signaturefausse' })).body.code).toBe('GOOGLE_INVALID');
    await staffAgent('sara@wisal.ma', 'moderator');
    expect((await ag.post('/api/auth/google', { credential: await googleToken({ sub: 'g-s', email: 'sara@wisal.ma' }) })).body.code).toBe('GOOGLE_NOT_FOR_STAFF');
  });
});
