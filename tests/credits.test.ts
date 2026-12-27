import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { users } from '../src/db/schema.js';
import { spendCredits } from '../src/modules/credits/credits.service.js';
import { registeredAgent, resetDb, staffAgent } from './helpers.js';
import { eq } from 'drizzle-orm';

beforeEach(resetDb);

describe('crédits', () => {
  it('l’équipe attribue des crédits sur demande, avec canal et motif obligatoires', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const dr = await registeredAgent();
    const [u] = await db.select().from(users).where(eq(users.email, 'dr.amal@example.ma'));
    expect((await sales.post(`/api/admin/credits/${u!.id}`, { amount: 20, channel: 'phone' })).status).toBe(400);
    expect((await sales.post(`/api/admin/credits/${u!.id}`, { amount: 20, channel: 'phone', packKey: 'pro', note: 'Virement' })).body.code).toBe('INVALID_PACK');
    const ok = await sales.post(`/api/admin/credits/${u!.id}`, { amount: 50, channel: 'bank_transfer', packKey: 'pro', note: 'Virement BMCE réf. 4471' });
    expect(ok.body.balance).toBe(60);
    expect((await sales.post(`/api/admin/credits/${u!.id}`, { amount: -100, channel: 'email', note: 'Erreur' })).body.code).toBe('NEGATIVE_BALANCE');

    const mine = await dr.get('/api/credits');
    expect(mine.body.balance).toBe(60);
    expect(mine.body.history[0]).toMatchObject({ amount: 50, reason: 'purchase', channel: 'bank_transfer' });
    expect(mine.body.costs.cvUnlock).toBe(1);
    expect((await dr.get('/api/notifications')).body.items.map((n: { type: string }) => n.type)).toContain('credits.updated');
    expect((await dr.post(`/api/admin/credits/${u!.id}`, { amount: 5, channel: 'chat', note: 'Moi-même' })).status).toBe(403);
  });

  it('une dépense ne fait jamais passer le solde en négatif, même en parallèle, et n’est jamais comptée deux fois', async () => {
    await registeredAgent();
    const [u] = await db.select().from(users).where(eq(users.email, 'dr.amal@example.ma'));
    const results = await Promise.allSettled(Array.from({ length: 13 }, (_, i) => spendCredits(db, { userId: u!.id, amount: 1, referenceId: `cv:${i}` })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(10);
    await expect(spendCredits(db, { userId: u!.id, amount: 1, referenceId: 'cv:x' })).rejects.toMatchObject({ code: 'INSUFFICIENT_CREDITS' });
  });
});
