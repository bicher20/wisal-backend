import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { leads } from '../src/db/schema.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { account, makeListing } from './annonces.helpers.js';
import { resetDb, staffAgent } from './helpers.js';

/** Prix de cession masqué par le cédant : aucune sortie vers le demandeur ni vers le public (A01-1, A15-1, A01-8, A14-3). */
beforeEach(resetDb);

const SECRET = 8_765_493;

async function setup(details: Record<string, unknown>) {
  const seller = await account('cedant@example.ma');
  const buyer = await account('repreneur@example.ma', { accountType: 'buyer', organizationName: undefined });
  const l = await makeListing(seller.id, { rubric: 'transfer', title: 'Cabinet à céder', price: SECRET, priceUnit: 'total', details });
  return { seller, buyer, l };
}

describe('« Financer cette reprise »', () => {
  it('prix masqué : absent de toute réponse au demandeur (demandes, export, notifications, e-mails), gardé pour l’équipe', async () => {
    const { buyer, seller, l } = await setup({ priceVisible: false });
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const res = await buyer.post(`/api/transfer/listings/${l.id}/finance`, { personalContribution: 300_000 });
    expect(res.status).toBe(201);
    const list = await buyer.get('/api/leads/mine');
    const id = list.body.items[0].id as string;
    const detail = await buyer.get(`/api/leads/mine/${id}`);
    expect(detail.body.data).toEqual({ purpose: 'reprise', listingTitle: 'Cabinet à céder', personalContribution: 300_000 });
    const exported = await buyer.get('/api/account/export');
    expect(exported.status).toBe(200);
    expect(exported.body.requests).toHaveLength(1);
    expect(exported.body.requests[0]).toMatchObject({ reference: res.body.reference, type: 'financement_reprise', data: { personalContribution: 300_000 } });
    const others = [res, list, detail, exported, await buyer.get('/api/notifications'), await buyer.get(`/api/transfer/listings/${l.slug}`), await buyer.get('/api/transfer/listings')];
    for (const r of others) expect(JSON.stringify(r.body)).not.toMatch(new RegExp(`${SECRET}|askingPrice`));
    expect(JSON.stringify(devOutbox.filter((m) => m.to === buyer.user.email))).not.toMatch(/8.?765.?493/);
    // L'équipe garde le prix, et sait qu'il est masqué
    expect((await sales.get(`/api/admin/crm/leads/${id}`)).body.data).toMatchObject({ askingPrice: SECRET, askingPriceVisible: false });
    // Le cédant garde ses propres données
    expect((await seller.get('/api/account/export')).body.listings[0].price).toBe(SECRET);
  });

  it('prix affiché par le cédant : repris dans la demande', async () => {
    const { buyer, l } = await setup({ priceVisible: true });
    await buyer.post(`/api/transfer/listings/${l.id}/finance`, {}).expect(201);
    const id = (await buyer.get('/api/leads/mine')).body.items[0].id as string;
    expect((await buyer.get(`/api/leads/mine/${id}`)).body.data.askingPrice).toBe(SECRET);
    expect((await buyer.get('/api/account/export')).body.requests[0].data.askingPrice).toBe(SECRET);
  });

  it('demande enregistrée avant l’indicateur : prix traité comme masqué, même si l’annonce l’affiche', async () => {
    const { buyer, l } = await setup({ priceVisible: true });
    await buyer.post(`/api/transfer/listings/${l.id}/finance`, {}).expect(201);
    await db.update(leads).set({ data: { purpose: 'reprise', listingTitle: l.title, askingPrice: SECRET, personalContribution: null } });
    const id = (await buyer.get('/api/leads/mine')).body.items[0].id as string;
    expect((await buyer.get(`/api/leads/mine/${id}`)).body.data).not.toHaveProperty('askingPrice');
    expect((await buyer.get('/api/account/export')).body.requests[0].data).not.toHaveProperty('askingPrice');
  });
});

describe('export du compte', () => {
  it('ni identifiant interne, ni note privée du recruteur', async () => {
    const { buyer, seller, l } = await setup({ priceVisible: false });
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    await buyer.post(`/api/immo/listings/${l.id}/contact`, { message: 'Bonjour, ce cabinet m’intéresse beaucoup.' }).expect(201);
    await db.update(leads).set({ assigneeId: sales.id });
    const job = await makeListing(seller.id, { rubric: 'career' });
    const { jobApplications, documents } = await import('../src/db/schema.js');
    const [doc] = await db.insert(documents).values({ contextType: 'career_application', contextId: job.id, storageKey: 'x', filename: 'cv.pdf', mime: 'application/pdf', sizeBytes: 1, sha256: 'x', uploadedById: buyer.id }).returning();
    await db.insert(jobApplications).values({ listingId: job.id, candidateId: buyer.id, cvDocumentId: doc!.id, recruiterNote: 'NOTE-PRIVEE' });
    const res = await buyer.get('/api/account/export');
    expect(res.body.requests).toHaveLength(1);
    expect(res.body.requests[0].message).toContain('m’intéresse');
    expect(res.body.jobApplications).toHaveLength(1);
    const text = JSON.stringify(res.body);
    for (const secret of [seller.id, sales.id, 'NOTE-PRIVEE', 'assigneeId', 'ownerId":"' + seller.id]) expect(text).not.toContain(secret);
  });
});

describe('recherche des cessions', () => {
  it('tri par prix : les prix masqués sont toujours en dernier ; le filtre ne les révèle pas', async () => {
    const seller = await account('cedant@example.ma');
    const mk = (title: string, price: number, priceVisible: boolean | undefined) =>
      makeListing(seller.id, { rubric: 'transfer', title, price, priceUnit: 'total', details: priceVisible === undefined ? {} : { priceVisible } });
    await mk('A', 1_000_000, true);
    await mk('caché', 1_200_000, false);
    await mk('B', 1_500_000, true);
    await mk('sans réglage', 1, undefined);
    const titles = async (qs: string) => (await seller.get(`/api/transfer/listings?${qs}`)).body.items.map((i: { title: string }) => i.title) as string[];
    const asc = await titles('sort=price_asc');
    const desc = await titles('sort=price_desc');
    expect(asc.slice(0, 2)).toEqual(['A', 'B']);
    expect(desc.slice(0, 2)).toEqual(['B', 'A']);
    // Même ordre entre les prix masqués dans les deux sens : il ne dépend pas du montant
    expect(asc.slice(2)).toEqual(desc.slice(2));
    expect((await titles('maxPrice=1300000')).sort()).toEqual(['A']);
  });
});
