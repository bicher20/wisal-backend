import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { accessRequests, auditLogs, documents, listingPhotos, listings, organizations } from '../src/db/schema.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { NDA_VERSION } from '../src/modules/transfer/transfer.nda.js';
import { account, DAY, makeListing, reload } from './annonces.helpers.js';
import { enqueueTuples, orgRef, PLATFORM, userRef } from '../src/modules/authz/authz.service.js';
import { flushOutbox, resetDb, staffAgent } from './helpers.js';

beforeEach(resetDb);

describe('téléphone de l’annonceur (A01-7)', () => {
  it('jamais pour une cession, même en contact direct ; Immo en direct inchangé ; annonce échue refusée', async () => {
    const seller = await account('cedant@example.ma');
    const viewer = await account('curieux@example.ma');
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const cession = await makeListing(seller.id, { rubric: 'transfer', contactMode: 'direct' });
    const immo = await makeListing(seller.id, { contactMode: 'direct' });
    const stale = await makeListing(seller.id, { contactMode: 'direct', expiresAt: new Date(Date.now() - DAY) });
    const phone = (id: string) => viewer.get(`/api/immo/listings/${id}/phone`);
    expect((await phone(cession.id)).status).toBe(403);
    expect((await phone(stale.id)).status).toBe(403);
    expect((await phone(immo.id)).body.phone).toBeTruthy();
    expect((await viewer.get(`/api/transfer/listings/${cession.slug}`)).body.contactMode).toBe('wisal');

    const mode = (id: string, m: string) => mod.post(`/api/admin/moderation/listings/${id}/contact-mode`, { mode: m });
    expect((await mode(cession.id, 'direct')).status).toBe(409);
    expect((await mode(cession.id, 'wisal')).status).toBe(200);
    expect((await mode(immo.id, 'direct')).status).toBe(200);
  });

  it('contact direct par défaut : une nouvelle cession reste en contact Wisal', async () => {
    await setSetting(db, 'listings.defaultContactMode', 'direct', null as unknown as string);
    const seller = await account('cedant@example.ma');
    const r = await seller.post('/api/transfer/my-listings', { transaction: 'full_sale', category: 'general', title: 'Cabinet d’omnipratique à céder', description: 'Cabinet installé depuis 18 ans, deux fauteuils, assistante formée, bail commercial récent.', city: 'Rabat' });
    expect(r.status).toBe(201);
    expect((await reload(r.body.id)).contactMode).toBe('wisal');
  });
});

async function room() {
  const seller = await account('cedant@example.ma');
  const sales = await staffAgent('karim@wisal.ma', 'sales');
  const buyer = await account('repreneur@example.ma', { accountType: 'buyer', organizationName: undefined, firstName: 'Repreneur' });
  const l = await makeListing(seller.id, { rubric: 'transfer' });
  const req = await buyer.post(`/api/transfer/listings/${l.id}/access`, { message: 'Chirurgien-dentiste, projet d’installation à Casablanca.', acceptNda: true, ndaVersion: NDA_VERSION });
  expect(req.status).toBe(201);
  const id = req.body.id as string;
  const staff = (decision: string) => sales.post(`/api/admin/transfer/access-requests/${id}`, { decision });
  const decide = (decision: string) => seller.post(`/api/transfer/my-listings/${l.id}/access-requests/${id}`, { decision });
  const seen = async () => [
    (await seller.get('/api/transfer/my-access-requests')).body.items.length as number,
    (await seller.get(`/api/transfer/my-listings/${l.id}/access-requests`)).body.items.length as number,
  ];
  return { seller, sales, buyer, l, id, staff, decide, seen };
}

describe('demandes d’accès vues par le cédant (A01-15, A01-17)', () => {
  it('écartée par l’équipe avant pré-qualification : invisible pour le cédant', async () => {
    const { staff, seen } = await room();
    await staff('decline').expect(200);
    expect(await seen()).toEqual([0, 0]);
  });

  it('pré-qualifiée puis refusée par le cédant : visible ; la réponse ne contient ni adresse IP ni navigateur', async () => {
    const { staff, decide, seen, id } = await room();
    await staff('prequalify').expect(200);
    expect(await seen()).toEqual([1, 1]);
    const res = await decide('decline');
    expect(res.body).toEqual({ id, status: 'declined' });
    expect(await seen()).toEqual([1, 1]);
    // Refusée après pré-qualification par un autre membre que le cédant (structure, équipe) : toujours visible
    await db.update(accessRequests).set({ decidedById: '00000000-0000-4000-8000-000000000000' });
    expect(await seen()).toEqual([1, 1]);
  });
});

describe('révocation de l’accès au dossier (A15-3)', () => {
  it.each(['cédant', 'équipe'] as const)('par le %s : liste et nouveau lien refusés tout de suite, journal et notification', async (who) => {
    const { seller, buyer, l, id, staff, decide } = await room();
    const [doc] = await db.insert(documents).values({ contextType: 'data_room', contextId: l.id, storageKey: 'x', filename: 'bilan.pdf', mime: 'application/pdf', sizeBytes: 1, sha256: 'x', uploadedById: seller.id }).returning();
    // Rien à révoquer tant que l'accès n'est pas ouvert
    expect((await staff('revoke')).status).toBe(409);
    await staff('prequalify').expect(200);
    expect((await decide('revoke')).status).toBe(409);
    await decide('approve').expect(200);
    await flushOutbox();
    const list = () => buyer.get(`/api/transfer/listings/${l.id}/documents`);
    const link = () => buyer.get(`/api/transfer/documents/${doc!.id}/link`);
    expect([(await list()).status, (await link()).status]).toEqual([200, 200]);

    const res = who === 'cédant' ? await decide('revoke') : await staff('revoke');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('declined');
    // Avant même le retrait du droit OpenFGA (file d'attente), puis après
    expect([(await list()).status, (await link()).status]).toEqual([403, 403]);
    await flushOutbox();
    expect([(await list()).status, (await link()).status]).toEqual([403, 403]);
    const { check } = await import('../src/modules/authz/authz.service.js');
    expect(await check(buyer.id, 'can_view', `data_room:${l.id}`)).toBe(false);
    expect(await db.select().from(auditLogs).where(eq(auditLogs.action, 'transfer.access_revoked'))).toMatchObject([{ targetId: id }]);
    expect((await buyer.get('/api/notifications')).body.items.map((n: { type: string }) => n.type)).toContain('transfer.access_revoked');
    expect((await buyer.get('/api/transfer/my-requests')).body.items[0].status).toBe('declined');
    expect((await seller.get('/api/transfer/my-access-requests')).body.items).toHaveLength(1);
  });

  it('un tiers ne révoque pas', async () => {
    const { buyer, l, id, staff, decide } = await room();
    await staff('prequalify');
    await decide('approve').expect(200);
    expect((await buyer.post(`/api/transfer/my-listings/${l.id}/access-requests/${id}`, { decision: 'revoke' })).status).toBe(403);
    expect((await buyer.post(`/api/admin/transfer/access-requests/${id}`, { decision: 'revoke' })).status).toBe(403);
  });
});

describe('cession retirée : fermeture de tous les accès (A15-3)', () => {
  const back = { archive: 'republish', corbeille: 'restore', équipe: 'publish' } as const;
  it.each(['archive', 'corbeille', 'équipe'] as const)('%s : statut et droits retirés, documents et journal gardés ; remise en ligne : nouvel accord du cédant', async (how) => {
    const { seller, buyer, l, staff, decide } = await room();
    const second = await account('second@example.ma', { accountType: 'buyer', organizationName: undefined });
    const other = await makeListing(seller.id, { rubric: 'transfer' });
    // Deux accès ouverts sur la cession, un autre sur une autre cession du même cédant (jamais touché)
    await staff('prequalify').expect(200);
    await decide('approve').expect(200);
    const base = { ndaVersion: NDA_VERSION, ndaAcceptedAt: new Date(), status: 'approved' as const };
    await db.insert(accessRequests).values([{ ...base, listingId: l.id, buyerId: second.id }, { ...base, listingId: other.id, buyerId: second.id }]);
    await db.insert(documents).values({ contextType: 'data_room', contextId: l.id, storageKey: 'x', filename: 'bilan.pdf', mime: 'application/pdf', sizeBytes: 1, sha256: 'x', uploadedById: seller.id });
    await db.insert(listingPhotos).values({ listingId: l.id, storageKey: 'p', width: 1, height: 1, position: 0 });
    await flushOutbox();
    const { check } = await import('../src/modules/authz/authz.service.js');
    const docs = (a: typeof buyer) => a.get(`/api/transfer/listings/${l.id}/documents`).then((r) => r.status);
    expect([await docs(buyer), await docs(second), await check(buyer.id, 'can_view', `data_room:${l.id}`)]).toEqual([200, 200, true]);

    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const admin = `/api/admin/content/listings/${l.id}`;
    if (how === 'archive') await seller.post(`/api/transfer/my-listings/${l.id}/archive`).expect(200);
    if (how === 'corbeille') await mod.a.delete(admin).set('X-CSRF-Token', mod.csrf).send({ reason: 'Cession terminée' }).expect(200);
    if (how === 'équipe') await mod.post(`${admin}/status`, { action: 'archive', reason: 'Cession terminée' }).expect(200);

    const rows = await db.select().from(accessRequests);
    expect(rows.filter((r) => r.listingId === l.id).map((r) => r.status)).toEqual(['prequalified', 'prequalified']);
    expect(rows.find((r) => r.listingId === other.id)!.status).toBe('approved');
    expect([await docs(buyer), await docs(second), await docs(seller)]).toEqual([403, 403, 200]);
    await flushOutbox();
    expect(await check(buyer.id, 'can_view', `data_room:${l.id}`)).toBe(false);
    expect(await db.select().from(documents)).toHaveLength(1);
    expect(await db.select().from(auditLogs).where(eq(auditLogs.action, 'transfer.access_revoked'))).toHaveLength(2);
    expect((await buyer.get('/api/notifications')).body.items.map((n: { type: string }) => n.type)).toContain('transfer.access_revoked');
    // Annonce retirée : pas de nouvel accord possible
    expect((await decide('approve')).body.code).toBe('LISTING_ARCHIVED');

    if (how === 'archive') await seller.post(`/api/transfer/my-listings/${l.id}/${back.archive}`).expect(200);
    if (how === 'corbeille') await mod.post(`${admin}/${back.corbeille}`).expect(200);
    if (how === 'équipe') await mod.post(`${admin}/status`, { action: back.équipe }).expect(200);
    expect(await docs(buyer)).toBe(403);
    await decide('approve').expect(200);
    await flushOutbox();
    // Republiée par le cédant : en vérification, le dossier rouvre quand elle est de nouveau en ligne
    if (how === 'archive') {
      expect(await docs(buyer)).toBe(403);
      await mod.post(`/api/admin/moderation/listings/${l.id}/decision`, { decision: 'approve' }).expect(200);
    }
    expect([await docs(buyer), await docs(second)]).toEqual([200, 403]);
  });

  it('cession retirée avant cette règle : dossier fermé tout de suite, accès non rétabli par la remise en ligne', async () => {
    const { seller, buyer, l, staff, decide } = await room();
    await staff('prequalify').expect(200);
    await decide('approve').expect(200);
    await db.insert(listingPhotos).values({ listingId: l.id, storageKey: 'p', width: 1, height: 1, position: 0 });
    await db.update(listings).set({ status: 'archived' }).where(eq(listings.id, l.id));
    const docs = async () => (await buyer.get(`/api/transfer/listings/${l.id}/documents`)).status;
    expect(await docs()).toBe(403);
    await seller.post(`/api/transfer/my-listings/${l.id}/republish`).expect(200);
    expect(await docs()).toBe(403);
  });
});

describe('cession hors ligne : accès suspendu (A15-3)', () => {
  it('expirée, dépubliée, renvoyée en correction : liste et lien refusés, demande et droit intacts, retour seul à la remise en ligne ; simple vérification : ouvert', async () => {
    const { seller, buyer, l, id, staff, decide } = await room();
    const [doc] = await db.insert(documents).values({ contextType: 'data_room', contextId: l.id, storageKey: 'x', filename: 'bilan.pdf', mime: 'application/pdf', sizeBytes: 1, sha256: 'x', uploadedById: seller.id }).returning();
    await db.insert(listingPhotos).values({ listingId: l.id, storageKey: 'p', width: 1, height: 1, position: 0 });
    await staff('prequalify').expect(200);
    await decide('approve').expect(200);
    await flushOutbox();
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const { check } = await import('../src/modules/authz/authz.service.js');
    const access = async () => {
      const list = await buyer.get(`/api/transfer/listings/${l.id}/documents`);
      const link = await buyer.get(`/api/transfer/documents/${doc!.id}/link`);
      const mine = (await buyer.get('/api/transfer/my-requests')).body.items[0];
      return [list.status, link.status, list.body.code ?? null, link.body.code ?? null, mine.status, mine.suspended];
    };
    const OPEN = [200, 200, null, null, 'approved', false];
    const SUSPENDED = [403, 403, 'ROOM_SUSPENDED', 'ROOM_SUSPENDED', 'approved', true];
    const mine = `/api/transfer/my-listings/${l.id}`;
    const status = (action: string) => mod.post(`/api/admin/content/listings/${l.id}/status`, { action, reason: 'Texte à corriger' }).expect(200);
    const moderate = () => mod.post(`/api/admin/moderation/listings/${l.id}/decision`, { decision: 'approve' }).expect(200);
    expect(await access()).toEqual(OPEN);

    // Texte corrigé sur une annonce en ligne : vérification, dossier ouvert
    expect((await seller.send('patch', mine, { title: 'Cabinet à céder, texte corrigé' })).body.status).toBe('pending_review');
    expect(await access()).toEqual(OPEN);
    await moderate();

    // Échue, avant puis après la tâche planifiée ; le cédant garde son dossier
    await db.update(listings).set({ expiresAt: new Date(Date.now() - DAY) }).where(eq(listings.id, l.id));
    expect(await access()).toEqual(SUSPENDED);
    await db.update(listings).set({ status: 'expired' }).where(eq(listings.id, l.id));
    expect(await access()).toEqual(SUSPENDED);
    expect((await buyer.get(`/api/transfer/listings/${l.id}/documents`)).body.message).toMatch(/reprendra tout seul/);
    expect((await seller.get(`/api/transfer/listings/${l.id}/documents`)).status).toBe(200);
    // Modifiée après expiration : pas encore de nouveau en ligne
    await seller.send('patch', mine, { title: 'Cabinet à céder, encore corrigé' });
    expect(await access()).toEqual(SUSPENDED);
    await moderate();
    expect(await access()).toEqual(OPEN);

    // Dépubliée ou renvoyée en correction par l'équipe ; soumettre à nouveau ne suffit pas
    for (const action of ['unpublish', 'request_changes']) {
      await status(action);
      expect(await access()).toEqual(SUSPENDED);
      await seller.post(`${mine}/submit`).expect(200);
      expect(await access()).toEqual(SUSPENDED);
      await moderate();
      expect(await access()).toEqual(OPEN);
    }
    // Ni la demande ni le droit n'ont bougé
    await flushOutbox();
    expect(await check(buyer.id, 'can_view', `data_room:${l.id}`)).toBe(true);
    expect((await db.select().from(accessRequests).where(eq(accessRequests.id, id)))[0]!.status).toBe('approved');
    expect(await db.select().from(auditLogs).where(eq(auditLogs.action, 'transfer.access_revoked'))).toHaveLength(0);
  });
});

describe('réouverture d’un accès fermé par erreur (A15-3)', () => {
  it.each(['cédant', 'équipe'] as const)('par le %s : accès et droit rétablis, journal et notification ; jamais après un refus', async (who) => {
    const { seller, sales, buyer, l, id, staff, decide } = await room();
    const act = (d: string) => (who === 'cédant' ? decide(d) : staff(d));
    const { check } = await import('../src/modules/authz/authz.service.js');
    const docs = async () => (await buyer.get(`/api/transfer/listings/${l.id}/documents`)).status;
    const requestStatus = async () => (await db.select().from(accessRequests).where(eq(accessRequests.id, id)))[0]!.status;
    const reopenable = async () => [(await seller.get('/api/transfer/my-access-requests')).body.items[0]?.reopenable, (await sales.get(`/api/admin/transfer/access-requests?status=${await requestStatus()}`)).body.items[0].reopenable];
    await staff('prequalify').expect(200);
    expect((await act('reopen')).body.code).toBe('NOT_REVOKED');
    await decide('approve').expect(200);
    expect((await act('reopen')).body.code).toBe('NOT_REVOKED');
    await act('revoke').expect(200);
    await flushOutbox();
    // Fermé par l'équipe : le cédant ne peut pas le rouvrir
    expect([await docs(), await reopenable()]).toEqual([403, [who === 'cédant', true]]);

    // Annonce retirée : pas de réouverture
    await db.update(listings).set({ status: 'archived' }).where(eq(listings.id, l.id));
    expect((await act('reopen')).body.code).toBe('LISTING_ARCHIVED');
    await db.update(listings).set({ status: 'published' }).where(eq(listings.id, l.id));

    expect((await act('reopen')).body).toEqual({ id, status: 'approved' });
    await flushOutbox();
    expect([await docs(), await check(buyer.id, 'can_view', `data_room:${l.id}`), await reopenable()]).toEqual([200, true, [false, false]]);
    expect(await db.select().from(auditLogs).where(eq(auditLogs.action, 'transfer.access_reopened'))).toMatchObject([{ targetId: id }]);
    expect((await buyer.get('/api/notifications')).body.items.filter((n: { type: string }) => n.type === 'transfer.access_granted')).toHaveLength(2);
    expect((await buyer.post(`/api/transfer/my-listings/${l.id}/access-requests/${id}`, { decision: 'reopen' })).status).toBe(403);
  });

  it('refusée, même après une fermeture automatique : pas de réouverture', async () => {
    const { seller, l, staff, decide } = await room();
    await db.insert(listingPhotos).values({ listingId: l.id, storageKey: 'p', width: 1, height: 1, position: 0 });
    await staff('prequalify').expect(200);
    await decide('approve').expect(200);
    await seller.post(`/api/transfer/my-listings/${l.id}/archive`).expect(200);
    await seller.post(`/api/transfer/my-listings/${l.id}/republish`).expect(200);
    await decide('decline').expect(200);
    expect((await decide('reopen')).body.code).toBe('NOT_REVOKED');
    expect((await staff('reopen')).body.code).toBe('NOT_REVOKED');
  });
});

describe('qui rouvre quoi (R1)', () => {
  const NOTIF = 'Rouvrir un accès au dossier ? Votre accord est nécessaire';
  async function open() {
    const r = await room();
    // Droit posé à la création d'une annonce : un modérateur Wisal peut la modifier
    await enqueueTuples(db, { writes: [{ user: PLATFORM, relation: 'platform', object: `listing:${r.l.id}` }] });
    await flushOutbox();
    await r.staff('prequalify').expect(200);
    await r.decide('approve').expect(200);
    const docs = async () => (await r.buyer.get(`/api/transfer/listings/${r.l.id}/documents`)).status;
    const by = (a: typeof r.seller | typeof r.sales, d: string) => a.post(`/api/transfer/my-listings/${r.l.id}/access-requests/${r.id}`, { decision: d });
    const reopenableFor = async (a: typeof r.seller | typeof r.sales) => (await a.get(`/api/transfer/my-listings/${r.l.id}/access-requests`)).body.items[0].reopenable as boolean;
    return { ...r, docs, by, reopenableFor };
  }

  it('fermé par le cédant, rouvert par l’équipe : retour à « pré-qualifiée », cédant prévenu, lui seul redonne l’accord', async () => {
    const { seller, buyer, id, staff, decide, docs, by } = await open();
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    await decide('revoke').expect(200);
    const granted = async () => (await buyer.get('/api/notifications')).body.items.filter((n: { type: string }) => n.type === 'transfer.access_granted').length as number;
    expect((await staff('reopen')).body).toEqual({ id, status: 'prequalified' });
    expect([await docs(), await granted()]).toEqual([403, 1]);
    expect((await seller.get('/api/notifications')).body.items.map((n: { title: string }) => n.title)).toContain(NOTIF);
    // Un modérateur peut modifier l'annonce, mais pas donner l'accord à la place du cédant
    expect((await by(mod, 'approve')).body.code).toBe('SELLER_CONSENT_REQUIRED');
    expect(await docs()).toBe(403);
    await decide('approve').expect(200);
    expect(await docs()).toBe(200);
  });

  it('fermé par l’équipe, même depuis la page du cédant : le cédant ne rouvre pas, l’équipe rétablit l’accès', async () => {
    const { seller, docs, by, decide, reopenableFor } = await open();
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    await by(mod, 'revoke').expect(200);
    expect([await reopenableFor(seller), await reopenableFor(mod)]).toEqual([false, true]);
    const refused = await decide('reopen');
    expect([refused.status, refused.body.code]).toEqual([403, 'CLOSED_BY_TEAM']);
    expect(await docs()).toBe(403);
    expect((await by(mod, 'reopen')).body.status).toBe('approved');
    expect(await docs()).toBe(200);
  });

  it('cession retirée depuis : « rouvrir » n’est plus proposé, ni au cédant ni à l’équipe (A19, E7)', async () => {
    const { seller, sales, decide, reopenableFor, l } = await open();
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    await decide('revoke').expect(200);
    expect([await reopenableFor(seller), await reopenableFor(mod)]).toEqual([true, true]);
    await seller.post(`/api/transfer/my-listings/${l.id}/archive`).expect(200);
    expect((await decide('reopen')).body.code).toBe('LISTING_ARCHIVED');
    expect([await reopenableFor(seller), await reopenableFor(mod)]).toEqual([false, false]);
    expect((await sales.get('/api/admin/transfer/access-requests?status=declined')).body.items.map((x: { reopenable: boolean }) => x.reopenable)).toEqual([false]);
  });

  it('un autre éditeur de la structure compte comme le cédant', async () => {
    const { seller, l, id, staff, decide, docs, by, reopenableFor } = await open();
    const colleague = await account('associe@example.ma');
    const [org] = await db.select().from(organizations).limit(1);
    await db.update(listings).set({ organizationId: org!.id }).where(eq(listings.id, l.id));
    await enqueueTuples(db, { writes: [{ user: orgRef(org!.id), relation: 'organization', object: `listing:${l.id}` }, { user: userRef(colleague.id), relation: 'admin', object: orgRef(org!.id) }] });
    await flushOutbox();
    await by(colleague, 'revoke').expect(200);
    expect([await reopenableFor(seller), await reopenableFor(colleague)]).toEqual([true, true]);
    expect((await decide('reopen')).body).toEqual({ id, status: 'approved' });
    await decide('revoke').expect(200);
    expect((await by(colleague, 'reopen')).body.status).toBe('approved');
    expect(await docs()).toBe(200);
    // Fermé par le collègue, rouvert par l'équipe : l'accord revient au côté cédant
    await by(colleague, 'revoke').expect(200);
    expect((await staff('reopen')).body.status).toBe('prequalified');
    await by(colleague, 'approve').expect(200);
    expect(await docs()).toBe(200);
  });
});

describe('accord donné pendant une suspension (R2)', () => {
  it('le repreneur apprend que le dossier ouvrira à la remise en ligne, jamais « accès accordé »', async () => {
    const { buyer, l, staff, decide } = await room();
    await staff('prequalify').expect(200);
    await db.update(listings).set({ status: 'expired', expiresAt: new Date(Date.now() - DAY) }).where(eq(listings.id, l.id));
    await decide('approve').expect(200);
    await decide('revoke').expect(200);
    await decide('reopen').expect(200);
    const items = (await buyer.get('/api/notifications')).body.items as { type: string; title: string; link: string | null }[];
    expect(items.filter((n) => n.type === 'transfer.access_granted')).toHaveLength(0);
    const waiting = items.filter((n) => n.type === 'transfer.access_suspended');
    expect(waiting).toHaveLength(2);
    expect(waiting[0]).toMatchObject({ title: 'Demande acceptée : dossier consultable à la remise en ligne de la cession', link: null });
  });
});

describe('cessions retirées ou resoumises avant la mise à jour (R3)', () => {
  const log = async (listingId: string, ...actions: string[]) => {
    for (const action of actions) await db.insert(auditLogs).values({ action, targetType: 'listing', targetId: listingId });
  };
  it('dépubliée puis resoumise, date encore valable : suspendue jusqu’à l’approbation', async () => {
    const { buyer, l, staff, decide } = await room();
    await staff('prequalify').expect(200);
    await decide('approve').expect(200);
    await log(l.id, 'listing.submitted', 'listing.approved', 'listing.unpublish_by_staff', 'listing.submitted', 'listing.updated');
    await db.update(listings).set({ status: 'pending_review' }).where(eq(listings.id, l.id));
    const docs = () => buyer.get(`/api/transfer/listings/${l.id}/documents`);
    expect((await docs()).body.code).toBe('ROOM_SUSPENDED');
    expect((await buyer.get('/api/transfer/my-requests')).body.items[0]).toMatchObject({ status: 'approved', suspended: true });
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    await mod.post(`/api/admin/moderation/listings/${l.id}/decision`, { decision: 'approve' }).expect(200);
    expect((await docs()).status).toBe(200);
  });

  it('retirée puis remise en ligne : l’ancien accord ne compte plus, le cédant le redonne', async () => {
    const { seller, sales, buyer, l, staff, decide } = await room();
    await staff('prequalify').expect(200);
    await decide('approve').expect(200);
    await log(l.id, 'listing.archived', 'listing.submitted', 'listing.approved');
    const docs = async () => (await buyer.get(`/api/transfer/listings/${l.id}/documents`)).status;
    expect(await docs()).toBe(403);
    expect((await buyer.get('/api/transfer/my-requests')).body.items[0]).toMatchObject({ status: 'prequalified', suspended: false });
    expect((await seller.get('/api/transfer/my-access-requests')).body.items[0].status).toBe('prequalified');
    expect((await sales.get('/api/admin/transfer/access-requests?status=prequalified')).body.items).toHaveLength(1);
    expect((await sales.get('/api/admin/transfer/access-requests?status=approved')).body.items).toHaveLength(0);
    await decide('approve').expect(200);
    expect(await docs()).toBe(200);
  });
});
