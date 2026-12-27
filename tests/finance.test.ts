import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { leads, users } from '../src/db/schema.js';
import { enqueueTuples, PLATFORM, userRef } from '../src/modules/authz/authz.service.js';
import { capacity, monthlyPayment, simulate } from '../src/modules/finance/finance.service.js';
import { agent, flushOutbox, login, registeredAgent, resetDb, staffAgent } from './helpers.js';

beforeEach(resetDb);
const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');

describe('calculs', () => {
  it('mensualité classique (500 000 MAD, 7 ans, 6 %)', () => {
    // Formule d'annuité : 500000 × 0,005 / (1 − 1,005^−84) ≈ 7 304,28
    expect(monthlyPayment(500_000, 6, 84)).toBeCloseTo(7304.28, 1);
  });
  it('taux nul et tableau d’amortissement soldé', () => {
    const s = simulate({ type: 'credit', amount: 120_000, durationMonths: 12, annualRate: 0, downPayment: 0, residualPercent: 0 });
    expect(s.monthlyPayment).toBe(10_000);
    expect(s.totalCost).toBe(0);
    expect(s.schedule.at(-1)?.remaining).toBe(0);
  });
  it('leasing avec valeur résiduelle', () => {
    const s = simulate({ type: 'leasing', amount: 400_000, durationMonths: 48, annualRate: 7, downPayment: 40_000, residualPercent: 5 });
    expect(s.financed).toBe(360_000);
    expect(s.residualValue).toBe(18_000);
    expect(s.schedule).toHaveLength(48);
    expect(s.schedule.at(-1)?.remaining).toBe(18_000);
    expect(s.monthlyPayment).toBeLessThan(monthlyPayment(360_000, 7, 48));
  });
  // Mêmes valeurs que l'essai du site (src/lib/finance/__tests__) : les deux calculs et leurs arrondis restent identiques
  it('valeurs de référence partagées avec le site', () => {
    expect(simulate({ type: 'credit', amount: 500_000, durationMonths: 84, annualRate: 6.5, downPayment: 0, residualPercent: 0 })).toMatchObject({ financed: 500_000, monthlyPayment: 7424.72, totalCost: 123676.33, totalPaid: 623676.33 });
    expect(simulate({ type: 'leasing', amount: 300_000, durationMonths: 60, annualRate: 7.25, downPayment: 30_000, residualPercent: 5 })).toMatchObject({ financed: 270_000, monthlyPayment: 5190.88, residualValue: 13_500, totalCost: 54952.72, totalPaid: 324952.72 });
    expect(simulate({ type: 'credit', amount: 800_000, durationMonths: 90, annualRate: 6.5, downPayment: 0, residualPercent: 0 })).toMatchObject({ monthlyPayment: 11254.49, totalPaid: 1012903.81 });
    expect(capacity({ monthlyIncome: 40_000, monthlyCharges: 3_000, durationMonths: 120, annualRate: 6.5, maxDebtRatio: 0.4 })).toEqual({ maxMonthlyPayment: 13_000, maxLoan: 1_144_000, maxDebtRatio: 0.4, annualRate: 6.5 });
  });
  it('capacité d’emprunt', () => {
    const c = capacity({ monthlyIncome: 40_000, monthlyCharges: 4_000, durationMonths: 84, annualRate: 6, maxDebtRatio: 0.4 });
    expect(c.maxMonthlyPayment).toBe(12_000);
    expect(c.maxLoan).toBe(821_000); // 12000 × (1 − 1,005^−84) / 0,005 ≈ 821 437
  });
});

describe('API Finance', () => {
  it('simulateur public avec taux indicatif par défaut et avertissement', async () => {
    const { a } = await agent();
    const meta = await a.get('/api/finance/meta');
    expect(meta.body.indicativeRates.credit).toEqual({ min: 5.5, max: 7.5 });
    const ag = await agent();
    const sim = await ag.post('/api/finance/simulate', { type: 'credit', amount: 500_000, durationMonths: 84 });
    expect(sim.body.annualRate).toBe(6.5);
    expect(sim.body.disclaimer).toMatch(/indicative/);
    const bad = await ag.post('/api/finance/simulate', { type: 'credit', amount: 500_000, durationMonths: 84, residualPercent: 5 });
    expect(bad.status).toBe(400);
  });

  it('demande de financement → lead, pièces déposées visibles du demandeur et de l’équipe seulement', async () => {
    const dr = await registeredAgent();
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const checklist = await dr.get('/api/finance/documents-checklist?situation=installing');
    expect(checklist.body.documents.length).toBeGreaterThan(3);

    const req = await dr.post('/api/finance/requests', { object: 'equipment', type: 'leasing', amount: 450_000, durationMonths: 60, personalContribution: 50_000, situation: 'installing', city: 'Fès', partnerConsent: true });
    expect(req.status).toBe(201);
    const [lead] = await db.select().from(leads).where(eq(leads.id, req.body.id));
    expect(lead?.type).toBe('demande_financement');
    expect((lead?.data as { amount: number }).amount).toBe(450_000);

    await dr.a.post(`/api/finance/requests/${req.body.id}/documents`).set('X-CSRF-Token', dr.csrf).attach('file', pdf, 'devis fauteuil.pdf').expect(201);
    const docs = await sales.get(`/api/finance/requests/${req.body.id}/documents`);
    expect(docs.body.items).toHaveLength(1);
    expect((await sales.get(`/api/finance/documents/${docs.body.items[0].id}/link`)).status).toBe(200);

    const other = await registeredAgent({ email: 'autre@example.ma' });
    expect((await other.get(`/api/finance/requests/${req.body.id}/documents`)).status).toBe(403);
    expect((await sales.a.post(`/api/finance/requests/${req.body.id}/documents`).set('X-CSRF-Token', sales.csrf).attach('file', pdf, 'x.pdf')).status).toBe(403);
  });

  it('un membre de l’équipe sans double authentification n’accède pas aux pièces, même hors de l’espace admin', async () => {
    const dr = await registeredAgent();
    const req = await dr.post('/api/finance/requests', { object: 'equipment', amount: 200_000, situation: 'installed' });
    await dr.a.post(`/api/finance/requests/${req.body.id}/documents`).set('X-CSRF-Token', dr.csrf).attach('file', pdf, 'bilan.pdf').expect(201);
    const docs = await dr.get(`/api/finance/requests/${req.body.id}/documents`);

    // Compte équipe « sales » dont le mot de passe aurait fuité : pas de double authentification
    await registeredAgent({ email: 'sans2fa@wisal.ma', accountType: 'candidate', organizationName: undefined });
    const [u] = await db.select().from(users).where(eq(users.email, 'sans2fa@wisal.ma'));
    await db.update(users).set({ kind: 'staff' }).where(eq(users.id, u!.id));
    await enqueueTuples(db, { writes: [{ user: userRef(u!.id), relation: 'sales', object: PLATFORM }] });
    await flushOutbox();
    const relog = await agent();
    await login(relog, 'sans2fa@wisal.ma', 'MotDePasse2026');
    expect((await relog.get(`/api/finance/requests/${req.body.id}/documents`)).status).toBe(403);
    expect((await relog.get(`/api/finance/documents/${docs.body.items[0].id}/link`)).status).toBe(403);
    expect((await relog.get('/api/admin/crm/leads')).status).toBe(403);
  });
});

