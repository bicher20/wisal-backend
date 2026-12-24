import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { listings, supplyVariants, users } from '../src/db/schema.js';
import { listingDeletability } from '../src/modules/listings/listings.delete.js';
import { cartView, createQuote, ensureCart, setCartItem } from '../src/modules/supply/supply.service.js';
import { effectiveSeller } from '../src/modules/site/site.service.js';
import { registeredAgent, resetDb, staffAgent } from './helpers.js';

/**
 * Une transaction n'a qu'une connexion : plusieurs requêtes lancées ensemble y sont interdites à partir de pg 9
 * (« client.query() when the client is already executing a query »). L'avertissement n'est émis qu'une fois par
 * processus : ces cas sont donc seuls dans ce fichier, et chacun compte les requêtes en attente sur la connexion.
 */
type Interne = { session: { client: { query: (...a: unknown[]) => unknown } } };
/** Nombre maximal de requêtes ouvertes en même temps sur la connexion de la transaction. */
async function simultanees(action: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<unknown>): Promise<number> {
  let max = 0;
  await db.transaction(async (tx) => {
    const { client } = (tx as unknown as Interne).session;
    const origine = client.query;
    let ouvertes = 0;
    client.query = function (this: unknown, ...a: unknown[]) {
      const r = origine.apply(client, a);
      if (r instanceof Promise) {
        max = Math.max(max, ++ouvertes);
        void r.then(
          () => ouvertes--,
          () => ouvertes--,
        );
      }
      return r;
    };
    try {
      await action(tx);
    } finally {
      client.query = origine;
    }
  });
  return max;
}

const avertissements: string[] = [];
const noter = (w: Error) => void avertissements.push(w.message);
beforeAll(() => void process.on('warning', noter));
afterAll(() => void process.off('warning', noter));
beforeEach(resetDb);

describe('requêtes d’une transaction : une à la fois', () => {
  it('panier, devis, vendeur et suppression d’annonce', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const p = await sales.post('/api/admin/supply/products', { name: 'Gants nitrile', status: 'active', variants: [{ sku: 'GN-1', label: 'M', priceCents: 8000, stock: 20 }] });
    expect(p.status).toBe(201);
    const [v] = await db.select().from(supplyVariants).where(eq(supplyVariants.productId, p.body.id));
    const ag = await registeredAgent();
    const [u] = await db.select().from(users).where(eq(users.email, ag.user.email as string));
    await setCartItem(db, { userId: u!.id }, v!.id, 2);
    const { cartId } = await ensureCart(db, { userId: u!.id });
    const [l] = await db
      .insert(listings)
      .values({ rubric: 'immo', ownerId: u!.id, transaction: 'rent', category: 'medical_floor', title: 'Plateau médical', slug: 'plateau-1', description: 'Plateau lumineux au 2e étage avec ascenseur.', city: 'Casablanca', status: 'draft', details: {} } as never)
      .returning();
    expect(await simultanees((tx) => cartView(tx, cartId))).toBe(1);
    expect(await simultanees((tx) => effectiveSeller(tx))).toBe(1);
    expect(await simultanees((tx) => listingDeletability(tx, [l!.id]))).toBe(1);
    await createQuote(db, u!.id);
    expect(avertissements.filter((m) => m.includes('already executing a query'))).toEqual([]);
  });
});
