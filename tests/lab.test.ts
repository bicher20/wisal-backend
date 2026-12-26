import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { documentAccessLogs, notifications, organizations } from '../src/db/schema.js';
import { detect3d } from '../src/modules/documents/documents.service.js';
import { looksLikeFullName } from '../src/modules/lab/lab.schema.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { flushOutbox, registeredAgent, resetDb, staffAgent } from './helpers.js';

beforeEach(resetDb);

// ------------------------------------------------------------------ Fichiers 3D de test

/** STL binaire valide avec n triangles (en-tête 80 octets + compteur + 50 octets par triangle). */
function binaryStl(n = 2): Buffer {
  const b = Buffer.alloc(84 + 50 * n);
  b.write('fichier test Wisal', 0, 'latin1');
  b.writeUInt32LE(n, 80);
  for (let i = 0; i < n; i++) b.writeFloatLE(1.5 * i, 84 + 50 * i + 12);
  return b;
}
const asciiStl = Buffer.from('solid dent\n  facet normal 0 0 1\n    outer loop\n      vertex 0 0 0\n      vertex 1 0 0\n      vertex 0 1 0\n    endloop\n  endfacet\nendsolid dent\n');
const ply = Buffer.from('ply\nformat binary_little_endian 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nend_header\n' + '\0'.repeat(36), 'latin1');
const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');

describe('détection des empreintes 3D et références patient', () => {
  it('reconnaît STL binaire, STL texte et PLY par leur contenu', () => {
    expect(detect3d(binaryStl())).toEqual({ mime: 'model/stl', ext: 'stl' });
    expect(detect3d(asciiStl)).toEqual({ mime: 'model/stl', ext: 'stl' });
    expect(detect3d(ply)).toEqual({ mime: 'model/x-ply', ext: 'ply' });
  });
  it('refuse un faux fichier (taille STL incohérente, texte quelconque, script)', () => {
    const bad = binaryStl(3).subarray(0, 84 + 50 * 3 - 7);
    expect(detect3d(bad)).toBeNull();
    expect(detect3d(Buffer.from('solid mais rien ensuite'))).toBeNull();
    expect(detect3d(Buffer.from('<script>alert(1)</script>'.padEnd(200, ' ')))).toBeNull();
  });
  it('repère un nom complet dans la référence patient', () => {
    expect(looksLikeFullName('Fatima Zahra')).toBe(true);
    expect(looksLikeFullName('Bennani, Karim')).toBe(true);
    expect(looksLikeFullName('AB-0142')).toBe(false);
    expect(looksLikeFullName('FZ 2026-14')).toBe(false);
    expect(looksLikeFullName('Patient 12')).toBe(false);
  });
});

// ------------------------------------------------------------------ Mise en place

async function labAccount(email = 'labo@atlas.ma', name = 'Laboratoire Atlas') {
  const lab = await registeredAgent({ email, accountType: 'lab', organizationName: name, firstName: 'Hamid', lastName: 'Alaoui', city: 'Casablanca' });
  await flushOutbox();
  const mine = await lab.get('/api/lab/my-labs').expect(200);
  const orgId = mine.body.items[0].id as string;
  return { ...lab, orgId };
}

const profile = {
  description: 'Laboratoire de prothèse dentaire à Casablanca : céramique, zircone, CFAO et prothèse amovible.',
  workTypes: ['couronne', 'bridge', 'complete', 'gouttieres_alignement'],
  materials: ['zircone', 'disilicate_lithium'],
  citiesServed: ['Casablanca', 'Rabat'],
  turnaroundDays: 7,
  acceptsDigital: true,
  phone: '05 22 00 00 00',
  website: null,
  published: true,
};

async function publishedVerifiedLab(email?: string, name?: string) {
  const lab = await labAccount(email, name);
  await lab.a.put(`/api/lab/my-labs/${lab.orgId}/profile`).set('X-CSRF-Token', lab.csrf).send(profile).expect(200);
  const mod = await staffAgent(`moderateur.${Math.random().toString(36).slice(2, 7)}@wisal.ma`, 'moderator');
  await mod.post(`/api/admin/organizations/${lab.orgId}/decision`, { decision: 'approve' }).expect(200);
  return lab;
}

const order = (labOrganizationId: string, over: Record<string, unknown> = {}) => ({
  labOrganizationId,
  patientRef: 'AB-0142',
  workType: 'couronne',
  teeth: [16],
  material: 'zircone',
  shadeSystem: 'vita_classical',
  shade: 'A2',
  dueDate: null,
  notes: 'Épaulement congé, contact proximal serré.',
  ...over,
});

// ------------------------------------------------------------------ Fiches et annuaire

describe('fiche laboratoire et annuaire', () => {
  it('un laboratoire inscrit publie sa fiche ; badge « Vérifié » seulement après la décision de l’équipe', async () => {
    const lab = await labAccount();
    const put = (body: object) => lab.a.put(`/api/lab/my-labs/${lab.orgId}/profile`).set('X-CSRF-Token', lab.csrf).send(body);
    await put({ ...profile, description: 'trop court' }).expect(400);
    await put({ ...profile, workTypes: ['inconnu'] }).expect(400);
    await put(profile).expect(200);

    let dir = await lab.get('/api/lab/labs?city=Rabat').expect(200);
    expect(dir.body.items).toHaveLength(1);
    expect(dir.body.items[0].verified).toBe(false);
    const slug = dir.body.items[0].slug as string;
    const detail = await lab.get(`/api/lab/labs/${slug}`).expect(200);
    expect(detail.body.phone).toBeNull(); // coordonnées masquées avant vérification

    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    await mod.post(`/api/admin/organizations/${lab.orgId}/decision`, { decision: 'approve' }).expect(200);
    dir = await lab.get('/api/lab/labs?verified=true&workType=couronne').expect(200);
    expect(dir.body.items[0].verified).toBe(true);
    expect((await lab.get(`/api/lab/labs/${slug}`)).body.phone).toBe('05 22 00 00 00');
    expect((await lab.get('/api/lab/labs?workType=facette')).body.items).toHaveLength(0);
  });

  it('un autre compte ne peut ni lire ni modifier la fiche d’un laboratoire (IDOR)', async () => {
    const lab = await labAccount();
    const other = await registeredAgent({ email: 'dr.youssef@example.ma' });
    await flushOutbox();
    await other.get(`/api/lab/my-labs/${lab.orgId}/profile`).expect(403);
    await other.a.put(`/api/lab/my-labs/${lab.orgId}/profile`).set('X-CSRF-Token', other.csrf).send(profile).expect(403);
  });

  it('un laboratoire refusé disparaît de l’annuaire', async () => {
    const lab = await labAccount();
    await lab.a.put(`/api/lab/my-labs/${lab.orgId}/profile`).set('X-CSRF-Token', lab.csrf).send(profile).expect(200);
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    await mod.post(`/api/admin/organizations/${lab.orgId}/decision`, { decision: 'reject', reason: 'Documents illisibles' }).expect(200);
    expect((await lab.get('/api/lab/labs')).body.items).toHaveLength(0);
  });
});

// ------------------------------------------------------------------ Bons de travail

describe('bons de travail', () => {
  it('refuse un laboratoire non vérifié, un compte non praticien et les saisies invalides', async () => {
    const lab = await labAccount();
    await lab.a.put(`/api/lab/my-labs/${lab.orgId}/profile`).set('X-CSRF-Token', lab.csrf).send(profile).expect(200);
    const dr = await registeredAgent();
    const notVerified = await dr.post('/api/lab/orders', order(lab.orgId));
    expect(notVerified.status).toBe(400);
    expect(notVerified.body.code).toBe('LAB_NOT_VERIFIED');

    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    await mod.post(`/api/admin/organizations/${lab.orgId}/decision`, { decision: 'approve' }).expect(200);
    await dr.post('/api/lab/orders', order(lab.orgId, { patientRef: 'Fatima Zahra' })).expect(400);
    await dr.post('/api/lab/orders', order(lab.orgId, { teeth: [] })).expect(400);
    await dr.post('/api/lab/orders', order(lab.orgId, { teeth: [19] })).expect(400);
    await dr.post('/api/lab/orders', order(lab.orgId, { shade: '3M2' })).expect(400);
    await dr.post('/api/lab/orders', order(lab.orgId, { dueDate: '2020-01-01' })).expect(400);
    await dr.post('/api/lab/orders', order(lab.orgId, { workType: 'gouttieres_alignement', teeth: [] })).expect(201);

    const candidate = await registeredAgent({ email: 'assistante@example.ma', accountType: 'candidate', organizationName: undefined });
    await candidate.post('/api/lab/orders', order(lab.orgId)).expect(403);
  });

  it('réponse perdue puis nouvel essai : un seul bon, un seul e-mail au laboratoire ; autre contenu refusé, sans clé comme avant', async () => {
    const lab = await publishedVerifiedLab();
    const dr = await registeredAgent();
    devOutbox.length = 0;
    const envoyer = (corps: object, cle?: string) => {
      const r = dr.a.post('/api/lab/orders').set('X-CSRF-Token', dr.csrf);
      return (cle ? r.set('Idempotency-Key', cle) : r).send(corps);
    };
    const premier = await envoyer(order(lab.orgId), 'essai-bon-laboratoire-1');
    const second = await envoyer(order(lab.orgId), 'essai-bon-laboratoire-1');
    expect([premier.status, second.status]).toEqual([201, 201]);
    expect(second.body).toEqual(premier.body);
    expect((await dr.get('/api/lab/orders')).body.items).toHaveLength(1);
    expect(devOutbox.filter((m) => m.tag === 'lab_order_received')).toHaveLength(1);
    await envoyer(order(lab.orgId, { teeth: [17] }), 'essai-bon-laboratoire-1').expect(422);
    await envoyer(order(lab.orgId)).expect(201);
    expect((await dr.get('/api/lab/orders')).body.items).toHaveLength(2);
  });

  it('parcours complet : envoi, accès cloisonné, étapes par le laboratoire seulement, notifications et emails', async () => {
    const lab = await publishedVerifiedLab();
    const dr = await registeredAgent();
    devOutbox.length = 0;
    const created = await dr.post('/api/lab/orders', order(lab.orgId, { teeth: [16, 15, 16] })).expect(201);
    const id = created.body.id as string;
    expect(created.body.reference).toMatch(/^LAB-\d{4}-[A-Z0-9]{6}$/);
    expect(devOutbox.some((m) => m.to === 'labo@atlas.ma' && m.subject.includes(created.body.reference))).toBe(true);
    expect(devOutbox.every((m) => !m.text.includes('AB-0142'))).toBe(true); // aucune référence patient par email

    // Le praticien y accède immédiatement ; le laboratoire dès que ses droits sont écrits
    const mine = await dr.get(`/api/lab/orders/${id}`).expect(200);
    expect(mine.body.order.teeth).toEqual([15, 16]);
    expect(mine.body.role.isDentist).toBe(true);
    await flushOutbox();
    const forLab = await lab.get(`/api/lab/orders/${id}`).expect(200);
    expect(forLab.body.role.isLab).toBe(true);
    expect(forLab.body.allowedTransitions).toEqual(['received', 'cancelled']);
    expect((await lab.get('/api/lab/orders?as=lab')).body.items).toHaveLength(1);
    expect((await dr.get('/api/lab/orders?as=lab')).body.items).toHaveLength(0);

    // IDOR : un autre praticien, un autre laboratoire
    const other = await registeredAgent({ email: 'dr.youssef@example.ma' });
    const otherLab = await labAccount('autre@labo.ma', 'Labo Concurrent');
    await flushOutbox();
    for (const ag of [other, otherLab]) {
      await ag.get(`/api/lab/orders/${id}`).expect(404);
      await ag.get(`/api/lab/orders/${id}/messages`).expect(404);
      await ag.post(`/api/lab/orders/${id}/status`, { status: 'received' }).expect(404);
      await ag.post(`/api/lab/orders/${id}/messages`, { body: 'Bonjour' }).expect(404);
      await ag.get(`/api/lab/orders/${id}/pdf`).expect(404);
    }

    // Seul le laboratoire fait avancer le bon, selon les transitions autorisées
    await dr.post(`/api/lab/orders/${id}/status`, { status: 'received' }).expect(403);
    expect((await lab.post(`/api/lab/orders/${id}/status`, { status: 'shipped' })).status).toBe(409);
    devOutbox.length = 0;
    await lab.post(`/api/lab/orders/${id}/status`, { status: 'received' }).expect(200);
    await lab.post(`/api/lab/orders/${id}/status`, { status: 'in_production', note: 'Modèles coulés' }).expect(200);
    expect(devOutbox.filter((m) => m.to === 'dr.amal@example.ma')).toHaveLength(2);
    const notes = await db.select().from(notifications).where(eq(notifications.type, 'lab.order_status'));
    expect(notes).toHaveLength(2);

    // Le praticien ne peut plus annuler une fois la fabrication lancée ; le laboratoire doit motiver une annulation
    expect((await dr.post(`/api/lab/orders/${id}/cancel`, { reason: 'Erreur de teinte' })).status).toBe(409);
    await lab.post(`/api/lab/orders/${id}/status`, { status: 'cancelled' }).expect(400);
    await lab.post(`/api/lab/orders/${id}/status`, { status: 'try_in' }).expect(200);
    await lab.post(`/api/lab/orders/${id}/status`, { status: 'in_production' }).expect(200); // retour d'essayage
    await lab.post(`/api/lab/orders/${id}/status`, { status: 'shipped' }).expect(200);
    await lab.post(`/api/lab/orders/${id}/status`, { status: 'delivered' }).expect(200);
    const timeline = await dr.get(`/api/lab/orders/${id}`).expect(200);
    expect(timeline.body.events.map((e: { status: string }) => e.status)).toEqual(['sent', 'received', 'in_production', 'try_in', 'in_production', 'shipped', 'delivered']);
    expect(timeline.body.order.status).toBe('delivered');
  });

  it('annulation par le praticien avant fabrication', async () => {
    const lab = await publishedVerifiedLab();
    const dr = await registeredAgent();
    const { body } = await dr.post('/api/lab/orders', order(lab.orgId)).expect(201);
    await dr.post(`/api/lab/orders/${body.id}/cancel`, { reason: 'Patient a reporté' }).expect(200);
    await flushOutbox();
    expect((await lab.get(`/api/lab/orders/${body.id}`)).body.order.status).toBe('cancelled');
    expect((await lab.post(`/api/lab/orders/${body.id}/status`, { status: 'received' })).status).toBe(409);
  });

  it('messagerie du bon : praticien et laboratoire uniquement ; l’équipe Wisal lit sans écrire', async () => {
    const lab = await publishedVerifiedLab();
    const dr = await registeredAgent();
    const { body } = await dr.post('/api/lab/orders', order(lab.orgId)).expect(201);
    await flushOutbox();
    await dr.post(`/api/lab/orders/${body.id}/messages`, { body: 'Pouvez-vous livrer jeudi ?' }).expect(201);
    expect((await lab.get('/api/lab/orders?as=lab')).body.items[0].unreadMessages).toBe(1);
    const thread = await lab.get(`/api/lab/orders/${body.id}/messages`).expect(200);
    expect(thread.body.items).toHaveLength(1);
    expect(thread.body.items[0].mine).toBe(false);
    expect((await lab.get('/api/lab/orders?as=lab')).body.items[0].unreadMessages).toBe(0);
    await lab.post(`/api/lab/orders/${body.id}/messages`, { body: 'Oui, livraison jeudi matin.' }).expect(201);
    const forDr = await dr.get(`/api/lab/orders/${body.id}/messages`).expect(200);
    expect(forDr.body.items.map((m: { mine: boolean }) => m.mine)).toEqual([true, false]);

    const support = await staffAgent('support@wisal.ma', 'sales');
    const seen = await support.get(`/api/lab/orders/${body.id}`).expect(200);
    expect(seen.body.role.isStaff).toBe(true);
    await support.post(`/api/lab/orders/${body.id}/messages`, { body: 'test' }).expect(403);
    await support.post(`/api/lab/orders/${body.id}/status`, { status: 'received' }).expect(403);
  });

  it('pièces jointes : STL/PLY/PDF acceptés par leur contenu, faux fichiers refusés, liens signés et accès journalisé', async () => {
    const lab = await publishedVerifiedLab();
    const dr = await registeredAgent();
    const { body } = await dr.post('/api/lab/orders', order(lab.orgId)).expect(201);
    await flushOutbox();
    const up = (ag: Awaited<ReturnType<typeof registeredAgent>>, buf: Buffer, name: string) =>
      ag.a.post(`/api/lab/orders/${body.id}/files`).set('X-CSRF-Token', ag.csrf).attach('file', buf, name);

    const stl = await up(dr, binaryStl(10), 'arcade-sup.stl').expect(201);
    expect(stl.body.mime).toBe('model/stl');
    await up(dr, asciiStl, 'moignon.STL').expect(201);
    await up(lab, ply, 'scan.ply').expect(201);
    await up(dr, pdf, 'ordonnance.pdf').expect(201);
    expect((await up(dr, Buffer.from('MZ\x90\x00 pas un stl du tout'.padEnd(300, 'x')), 'virus.stl')).body.code).toBe('UNSUPPORTED_FILE');
    expect((await up(dr, Buffer.from('PK\x03\x04 faux docx'), 'devis.docx')).status).toBe(400);

    const other = await registeredAgent({ email: 'dr.youssef@example.ma' });
    await up(other, pdf, 'x.pdf').expect(404);

    const detail = await lab.get(`/api/lab/orders/${body.id}`).expect(200);
    expect(detail.body.files).toHaveLength(4);
    const docId = detail.body.files.find((f: { filename: string }) => f.filename === 'arcade-sup.stl').id as string;
    await other.get(`/api/lab/files/${docId}/link`).expect(404);
    const link = await lab.get(`/api/lab/files/${docId}/link`).expect(200);
    const file = await lab.get(link.body.url).buffer(true).expect(200);
    expect(file.headers['content-type']).toBe('model/stl');
    expect(Number(file.headers['content-length'])).toBe(84 + 50 * 10);
    await other.get(link.body.url).expect(403); // lien lié à l'utilisateur
    const logs = await db.select().from(documentAccessLogs).where(eq(documentAccessLogs.documentId, docId));
    expect(logs).toHaveLength(1);
  });

  it('bon de travail imprimable en PDF, pour le praticien et le laboratoire', async () => {
    const lab = await publishedVerifiedLab();
    const dr = await registeredAgent();
    const { body } = await dr.post('/api/lab/orders', order(lab.orgId)).expect(201);
    const res = await dr.get(`/api/lab/orders/${body.id}/pdf`).buffer(true).expect(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect((res.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('limite les envois en rafale (par compte)', async () => {
    const lab = await publishedVerifiedLab();
    const dr = await registeredAgent({ email: 'rafale@example.ma' });
    for (let i = 0; i < 5; i++) await dr.post('/api/lab/orders', order(lab.orgId, { patientRef: `R-${i}` })).expect(201);
    expect((await dr.post('/api/lab/orders', order(lab.orgId))).status).toBe(429);
  });

  it('pas d’envoi vers son propre laboratoire', async () => {
    const lab = await publishedVerifiedLab();
    // Un praticien membre du laboratoire (ex. cabinet avec labo intégré)
    const dr = await registeredAgent();
    const [me] = await db.select().from(organizations).where(eq(organizations.id, lab.orgId));
    expect(me).toBeTruthy();
    const { memberships, users } = await import('../src/db/schema.js');
    const [u] = await db.select().from(users).where(eq(users.email, 'dr.amal@example.ma'));
    await db.insert(memberships).values({ userId: u!.id, organizationId: lab.orgId, role: 'member' });
    expect((await dr.post('/api/lab/orders', order(lab.orgId))).body.code).toBe('OWN_LAB');
    void dr;
  });
});
