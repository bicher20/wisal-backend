import { eq } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { listings, payments, promotionOrders } from '../src/db/schema.js';
import { deleteListing } from '../src/modules/listings/listings.delete.js';
import { account, reload } from './annonces.helpers.js';
import { flushOutbox, resetDb } from './helpers.js';

beforeEach(resetDb);

/** Ordre des verrous partout : paiement, puis annonce (contre-expertise B2, E7). */
it('commande passée pendant la suppression : elle attend la banque sans tenir l’annonce, puis annule et supprime', async () => {
  const o = await account('proprio@example.ma', { accountType: 'owner', organizationName: undefined });
  const created = await o.post('/api/immo/my-listings', { transaction: 'rent', category: 'medical_floor', title: 'Plateau médical à louer au centre', description: 'Plateau lumineux au deuxième étage avec ascenseur, arrivées d’eau prévues, proche du tramway.', city: 'Casablanca', district: 'Maârif', price: 18000, priceUnit: 'month', surfaceM2: 120 });
  expect(created.status).toBe(201);
  const id = created.body.id as string;
  await flushOutbox();
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let paymentId = '';
  let deletion!: Promise<unknown>;
  let release!: () => void;
  const released = new Promise<void>((r) => { release = r; });

  // 1. L'annonce est occupée : la suppression a déjà cherché les paiements (aucun) et attend l'annonce
  const busy = db.transaction(async (tx) => {
    await tx.select().from(listings).where(eq(listings.id, id)).for('key share');
    deletion = deleteListing(db, id, o.id).then(() => 'supprimée', (e: unknown) => e);
    await released;
  });
  await wait(2500);
  // 2. Une commande et son paiement arrivent ; la banque valide : paiement, puis annonce
  const [order] = await db.insert(promotionOrders).values({ listingId: id, userId: o.id, offerKey: 'x', label: 'x', days: 7, priority: 1, priceCents: 1000 }).returning();
  const [pay] = await db.insert(payments).values({ reference: 'TEST-VERROUS', payableType: 'promotion', payableId: order!.id, userId: o.id, payerEmail: o.user.email, amountCents: 1000, expiresAt: new Date(Date.now() + 3600_000) }).returning();
  paymentId = pay!.id;
  const bank = db.transaction(async (tx) => {
    await tx.select().from(payments).where(eq(payments.id, paymentId)).for('update');
    release();
    await wait(2500);
    await tx.select().from(listings).where(eq(listings.id, id)).for('update');
    return 'validé';
  }).catch((e: unknown) => e);
  await busy;
  expect(await bank).toBe('validé');
  expect(await deletion).toBe('supprimée');
  expect(await reload(id)).toBeUndefined();
  expect((await db.select().from(payments).where(eq(payments.id, paymentId)))[0]!.status).toBe('cancelled');
});
