import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { db } from '../src/db/client.js';
import { users } from '../src/db/schema.js';
import { defaultParams, RULES } from '../src/modules/automations/automations.catalog.js';
import { termsRequired } from '../src/modules/auth/terms.js';
import { seedLegalDrafts } from '../src/modules/cms/legal/seed.js';
import { getSetting, SETTINGS } from '../src/modules/settings/settings.service.js';
import { companyLegalLine, formatAmount, legalTokens, resolveLegalHtml } from '../src/modules/site/site.service.js';
import { revalidationRequests } from '../src/shared/revalidate.js';
import { app, agent, registeredAgent, resetDb, staffAgent } from './helpers.js';

/**
 * Décisions de Marouane du 21/12/2026 (agent JURIDIQUE-CONTACT) : identité légale et contact réglables, ICE/IF affichés
 * seulement s'ils sont renseignés, bouton WhatsApp réglable, CGU v1 définitives (acceptation redemandée), durées de
 * conservation actives.
 */
beforeEach(resetDb);

const saved = { u: env.SITE_REVALIDATE_URL, t: env.REVALIDATE_TOKEN };
beforeAll(() => {
  (env as { SITE_REVALIDATE_URL?: string }).SITE_REVALIDATE_URL = 'http://site.test/api/revalidate';
  (env as { REVALIDATE_TOKEN?: string }).REVALIDATE_TOKEN = 'r'.repeat(40);
});
afterAll(() => {
  (env as { SITE_REVALIDATE_URL?: string }).SITE_REVALIDATE_URL = saved.u;
  (env as { REVALIDATE_TOKEN?: string }).REVALIDATE_TOKEN = saved.t;
});

const identity = () => structuredClone(SETTINGS['company.identity'].default);

describe('identité de la société : valeurs du 21/12/2026, jamais de CIN ni de date de naissance', () => {
  it('valeurs par défaut : ALL MEDICAL, SARL AU, 100 000 MAD, RC Meknès 39985, siège, directeur ; ICE et IF vides', () => {
    const d = identity();
    expect(d).toMatchObject({ name: 'ALL MEDICAL', capitalMad: 100_000, rcNumber: '39985', ice: '', taxId: '' });
    expect(d.rcCourt.fr).toBe('Tribunal de première instance de Meknès');
    expect(d.address.fr).toBe('Rue 13 n° C4, Hay Moulay Ismail RCD, Meknès, Maroc');
    expect(d.publicationDirector.fr).toBe('M. Mouhsine Chbiki, gérant');
    expect(Object.keys(d).join(' ')).not.toMatch(/cin|birth|naissance/i);
    expect(formatAmount(100000)).toBe('100\u00a0000');
  });

  it('ligne légale (PDF, e-mails) : ICE et IF ajoutés seulement s’ils sont renseignés', () => {
    const d = identity();
    const without = companyLegalLine(d);
    expect(without).toContain('ALL MEDICAL, société à responsabilité limitée à associé unique (SARL AU) au capital de 100\u00a0000 MAD · RC Meknès n° 39985');
    expect(without).not.toMatch(/ICE|IF |compléter/i);
    const withIds = companyLegalLine({ ...d, ice: '001234567000089', taxId: '12345678' });
    expect(withIds).toContain('ICE 001234567000089');
    expect(withIds).toContain('IF 12345678');
  });

  it('jetons des textes légaux : ligne au jeton vide retirée, valeurs échappées, jeton inconnu laissé visible', () => {
    const contact = SETTINGS['contact.public'].default;
    const html = '<ul><li>RC : {{societe.rc}}</li><li>ICE : {{societe.ice}}</li><li>IF : {{societe.if}}</li></ul><p>Directeur : {{societe.directeur}}</p><p>{{inconnu.x}}</p><table><tr><td>ICE</td><td>{{societe.ice}}</td></tr></table>';
    const out = resolveLegalHtml(html, legalTokens(identity(), contact, 'v1', 'fr'));
    expect(out).toBe('<ul><li>RC : 39985</li></ul><p>Directeur : M. Mouhsine Chbiki, gérant</p><p>{{inconnu.x}}</p><table></table>');
    const evil = resolveLegalHtml('<p>{{societe.nom}}</p>', legalTokens({ ...identity(), name: '<script>x</script>' }, contact, 'v1', 'fr'));
    expect(evil).toBe('<p>&lt;script&gt;x&lt;/script&gt;</p>');
    const ar = resolveLegalHtml('<p>{{societe.tribunal}}</p>', legalTokens(identity(), contact, 'v1', 'ar'));
    expect(ar).toBe('<p>المحكمة الابتدائية بمكناس</p>');
  });

  it('pages légales publiées : identité affichée, ligne ICE absente puis présente après réglage dans l’admin ; site revalidé', async () => {
    await seedLegalDrafts(db);
    const visitor = request(app);
    const ml = async (locale = 'fr') => JSON.stringify((await visitor.get(`/api/cms/pages/legal/mentions-legales?locale=${locale}`)).body.blocks);
    let fr = await ml();
    expect(fr).toContain('Meknès, n° 39985 (Tribunal de première instance de Meknès)');
    expect(fr).toContain('M. Mouhsine Chbiki, gérant');
    expect(fr).toContain('Rue 13 n° C4, Hay Moulay Ismail RCD, Meknès');
    expect(fr).toContain('+212 6 61 94 31 27');
    expect(fr).toContain('tel:+212661943127');
    expect(fr).not.toMatch(/ICE\)|IF\)|\{\{|COMPLÉTER/);
    expect(await ml('ar')).not.toMatch(/ICE\)|\{\{|يُستكمل/);

    const boss = await staffAgent('boss@wisal.ma', 'super_admin');
    // ICE invalide (14 chiffres) refusé ; vide accepté
    const bad = await boss.a.put('/api/admin/settings/company.identity').set('X-CSRF-Token', boss.csrf).send({ value: { ...identity(), ice: '12345678901234' } });
    expect(bad.status).toBe(400);
    revalidationRequests.length = 0;
    const ok = await boss.a.put('/api/admin/settings/company.identity').set('X-CSRF-Token', boss.csrf).send({ value: { ...identity(), ice: '001234567000089', taxId: '12345678' } });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(revalidationRequests.flat()).toEqual(expect.arrayContaining(['site-info', 'cms-legal']));
    fr = await ml();
    expect(fr).toContain('(ICE) : 001234567000089');
    expect(fr).toContain('(IF) : 12345678');
    expect(await ml('ar')).toContain('001234567000089');
    // Personne d'autre que les gestionnaires des réglages ne peut changer l'identité
    const dr = await registeredAgent({ email: 'dr.id@example.ma' });
    expect((await dr.a.put('/api/admin/settings/company.identity').set('X-CSRF-Token', dr.csrf).send({ value: identity() })).status).toBe(403);
  });
});

describe('GET /api/site/info : contact, WhatsApp et identité publics', () => {
  it('valeurs par défaut : téléphone et WhatsApp +212 6 61 94 31 27, 7 j/7 9 h – 19 h, e-mails, pas d’ICE tant qu’il est vide', async () => {
    const r = await request(app).get('/api/site/info');
    expect(r.status).toBe(200);
    expect(r.body.contact).toMatchObject({ phone: '+212 6 61 94 31 27', phoneHref: 'tel:+212661943127', email: 'contact@wisal.ma', privacyEmail: 'donnees@wisal.ma', hours: { fr: '7 j/7, 9 h – 19 h' } });
    expect(r.body.whatsapp).toMatchObject({ number: '212661943127', floating: true, paymentButton: true, include: ['/'] });
    expect(r.body.whatsapp.exclude).toContain('/connexion');
    expect(r.body.whatsapp.messages.listing).toContain('{titre}');
    expect(r.body.company).toMatchObject({ name: 'ALL MEDICAL', rcNumber: '39985' });
    expect(r.body.company).not.toHaveProperty('ice');
    expect(r.body.company).not.toHaveProperty('taxId');
    expect(r.body.termsVersion).toBe('v1');
  });

  it('réglages contact et WhatsApp : validés (numéro, adresses, pages), modifiables, désactivables', async () => {
    const boss = await staffAgent('boss@wisal.ma', 'super_admin');
    const put = (key: string, value: unknown) => boss.a.put(`/api/admin/settings/${key}`).set('X-CSRF-Token', boss.csrf).send({ value });
    const wa = structuredClone(SETTINGS['whatsapp.widget'].default);
    expect((await put('whatsapp.widget', { ...wa, number: '06 61' })).status).toBe(400);
    expect((await put('whatsapp.widget', { ...wa, include: ['supply'] })).status).toBe(400);
    expect((await put('contact.public', { ...SETTINGS['contact.public'].default, email: 'pas-une-adresse' })).status).toBe(400);
    revalidationRequests.length = 0;
    expect((await put('whatsapp.widget', { ...wa, number: '+212 5 22 00 00 00', include: ['/immo', '/supply'], messages: { ...wa.messages, page: 'Salam Wisal ({lien})' } })).status).toBe(200);
    expect(revalidationRequests.flat()).toContain('site-info');
    let info = (await request(app).get('/api/site/info')).body;
    expect(info.whatsapp).toMatchObject({ number: '212522000000', include: ['/immo', '/supply'], messages: { page: 'Salam Wisal ({lien})' } });
    expect((await put('contact.public', { ...SETTINGS['contact.public'].default, hours: { fr: 'Lun-sam, 9 h – 18 h', ar: 'من الإثنين إلى السبت' } })).status).toBe(200);
    expect((await request(app).get('/api/site/info')).body.contact.hours.fr).toBe('Lun-sam, 9 h – 18 h');
    // Bouton flottant coupé, bouton de paiement gardé ; puis tout coupé → null
    expect((await put('whatsapp.widget', { ...wa, enabled: false })).status).toBe(200);
    info = (await request(app).get('/api/site/info')).body;
    expect(info.whatsapp).toMatchObject({ floating: false, paymentButton: true });
    expect((await put('whatsapp.widget', { ...wa, enabled: false, paymentButton: false })).status).toBe(200);
    expect((await request(app).get('/api/site/info')).body.whatsapp).toBeNull();
  });

  it('vendeur Fournitures : mentions et contact repris de l’identité (plus de « [à compléter] »), ICE ajouté une fois renseigné', async () => {
    let seller = (await request(app).get('/api/supply/meta')).body.seller;
    expect(seller.legalMentions).toContain('RC Meknès n° 39985');
    expect(seller.legalMentions).not.toMatch(/compléter|ICE/i);
    expect(seller).toMatchObject({ contactEmail: 'contact@wisal.ma', contactPhone: '+212 6 61 94 31 27' });
    const boss = await staffAgent('boss@wisal.ma', 'super_admin');
    await boss.a.put('/api/admin/settings/company.identity').set('X-CSRF-Token', boss.csrf).send({ value: { ...identity(), ice: '001234567000089' } });
    seller = (await request(app).get('/api/supply/meta')).body.seller;
    expect(seller.legalMentions).toContain('ICE 001234567000089');
  });
});

describe('CGU v1 définitives : acceptation redemandée', () => {
  it('version réglée par défaut « v1 » : un compte qui avait accepté la version provisoire (cgu:1 ou sans version) doit accepter la v1', async () => {
    expect(await getSetting(db, 'legal.termsVersion')).toBe('v1');
    const at = new Date();
    expect(termsRequired({ kind: 'customer', termsAcceptedAt: at, termsVersion: 'cgu:1;conditions:v1;confidentialite:v1' }, 'v1')).toBe(true);
    expect(termsRequired({ kind: 'customer', termsAcceptedAt: at, termsVersion: 'conditions:v3;confidentialite:v2' }, 'v1')).toBe(true);
    expect(termsRequired({ kind: 'customer', termsAcceptedAt: at, termsVersion: 'cgu:v1;conditions:v1;confidentialite:v1' }, 'v1')).toBe(false);

    // Parcours réel : inscription (accepte la v1), puis un compte ancien (cgu:1) est bloqué en écriture jusqu'à l'acceptation
    const dr = await registeredAgent({ email: 'dr.v1@example.ma' });
    const [u] = await db.select().from(users).where(eq(users.email, 'dr.v1@example.ma'));
    expect(u!.termsVersion).toMatch(/^cgu:v1;/);
    expect((await dr.get('/api/auth/me')).body.termsRequired).toBe(false);
    await db.update(users).set({ termsVersion: 'cgu:1;conditions:brouillon-v1;confidentialite:brouillon-v1' }).where(eq(users.id, u!.id));
    expect((await dr.get('/api/auth/me')).body.termsRequired).toBe(true);
    const blocked = await dr.post('/api/favorites', {});
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('TERMS_REQUIRED');
    expect((await dr.post('/api/auth/accept-terms')).status).toBe(200);
    const [after] = await db.select().from(users).where(eq(users.id, u!.id));
    expect(after!.termsVersion).toMatch(/^cgu:v1;/);
    expect((await dr.get('/api/auth/me')).body.termsRequired).toBe(false);
  });
});

describe('durées de conservation activées (21/12/2026)', () => {
  it('candidatures 24 mois, comptes inactifs 24 mois + 30 j (actif), journal des e-mails 12 mois, audit 5 ans', async () => {
    expect((await getSetting(db, 'storage.retention')).cvApplicationMonths).toBe(24);
    expect(await getSetting(db, 'emails.retentionMonths')).toBe(12);
    expect(await getSetting(db, 'audit.retentionMonths')).toBe(60);
    const inactive = RULES.find((r) => r.key === 'inactive_accounts')!;
    expect(inactive.defaultEnabled).toBe(true);
    expect(defaultParams(inactive)).toMatchObject({ inactiveMonths: 24, graceDays: 30 });
  });

  it('heures de l’équipe : 7 j/7, 9 h – 19 h', async () => {
    const bh = await getSetting(db, 'leads.businessHours');
    expect(Object.keys(bh.days).sort()).toEqual(['1', '2', '3', '4', '5', '6', '7']);
    expect(Object.values(bh.days).every((h) => h![0] === 9 && h![1] === 19)).toBe(true);
  });
});

describe('agent utilitaire', () => {
  it('le visiteur lit les infos sans session ni CSRF', async () => {
    const v = await agent();
    expect((await v.get('/api/site/info')).status).toBe(200);
  });
});
