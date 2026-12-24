import { rm } from 'node:fs/promises';
import sharp from 'sharp';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { leads, projectForwards } from '../src/db/schema.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { acceptPros, agent, registeredAgent, resetDb, staffAgent } from './helpers.js';

beforeEach(resetDb);
afterAll(() => rm('./storage-test', { recursive: true, force: true }));

type Ag = Awaited<ReturnType<typeof registeredAgent>>;

const jpeg = () => sharp({ create: { width: 1200, height: 800, channels: 3, background: { r: 220, g: 225, b: 230 } } }).jpeg().toBuffer();
const pdf = () => Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

/** Professionnel (structure créée avec la fiche), fiche publiée par la modération. */
async function publishedPro(email: string, rubrics: ('design' | 'build')[], services: string[]) {
  const pro = await registeredAgent({ email });
  const created = await pro.post('/api/pros/me/profiles', {
    organizationName: email.startsWith('archi') ? 'Atelier Dentaire Concept' : 'Batiplus Médical',
    rubrics,
    headline: 'Spécialiste des cabinets dentaires depuis 10 ans',
    description: 'Conception et réalisation de cabinets dentaires conformes et ergonomiques.',
    services,
    cities: ['Casablanca', 'Rabat'],
    priceMinMad: 1500,
    priceMaxMad: 4000,
    priceUnit: 'per_m2',
    yearsExperience: 10,
  });
  expect(created.status).toBe(201);
  const id = created.body.id as string;
  await pro.a.post(`/api/pros/me/profiles/${id}/photos`).set('X-CSRF-Token', pro.csrf).attach('photos', await jpeg(), 'p.jpg').expect(201);
  await pro.post(`/api/pros/me/profiles/${id}/submit`).expect(200);
  return { pro, id, slug: created.body.slug as string };
}

const designBrief = (over: Record<string, unknown> = {}) => ({
  rubric: 'design',
  city: 'Casablanca',
  message: 'Cabinet de deux fauteuils à aménager dans un plateau neuf.',
  details: { surfaceM2: 110, chairs: 2, budgetMad: 600000, timeline: 'within_3_months', premises: 'found_elsewhere', services: ['space_planning', 'interior_design'] },
  partnerConsent: true,
  ...over,
});

async function approve(mod: Ag, id: string) {
  await mod.post(`/api/admin/designbuild/profiles/${id}/moderate`, { decision: 'approve' }).expect(200);
}

describe('Wisal Design + Build', () => {
  it('annuaire : une fiche n’est visible qu’après validation par la modération', async () => {
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const { id, slug } = await publishedPro('archi@example.ma', ['design'], ['space_planning', 'interior_design']);
    const visitor = await agent();
    expect((await visitor.a.get('/api/pros').query({ rubric: 'design' })).body.items).toHaveLength(0);
    expect((await visitor.a.get(`/api/pros/${slug}`)).status).toBe(404);
    await approve(mod, id);
    const list = await visitor.a.get('/api/pros').query({ rubric: 'design', city: 'Casablanca' });
    expect(list.body.items.map((p: { id: string }) => p.id)).toEqual([id]);
    expect((await visitor.a.get('/api/pros').query({ rubric: 'build' })).body.items).toHaveLength(0);
    const page = await visitor.a.get(`/api/pros/${slug}`).expect(200);
    expect(page.body.photos.length).toBe(1);
  });

  it('services incohérents avec la rubrique refusés', async () => {
    const pro = await registeredAgent({ email: 'x@example.ma' });
    const res = await pro.post('/api/pros/me/profiles', {
      organizationName: 'Structure X',
      rubrics: ['design'],
      headline: 'Spécialiste des cabinets dentaires',
      services: ['dental_plumbing'],
      cities: ['Rabat'],
    });
    expect(res.status).toBe(400);
  });

  it('brief sans compte : lead invité créé, piège à robots silencieux, validation des champs', async () => {
    const visitor = await agent();
    const bad = await visitor.post('/api/projects', { ...designBrief(), name: 'Y', email: 'pas-un-email', phone: '0612' });
    expect(bad.status).toBe(400);
    const trap = await visitor.post('/api/projects', { ...designBrief(), name: 'Robot', email: 'bot@example.ma', phone: '0612345678', website: 'http://spam' });
    expect(trap.status).toBe(202);
    expect(await db.select().from(leads)).toHaveLength(0);
    const ok = await visitor.post('/api/projects', { ...designBrief(), name: 'Yasmine Alaoui', email: 'yasmine@example.ma', phone: '0612345678' });
    expect(ok.status).toBe(201);
    const [lead] = await db.select().from(leads);
    expect(lead?.rubric).toBe('design');
    expect(lead?.requesterId).toBeNull();
    expect(lead?.guestEmail).toBe('yasmine@example.ma');
  });

  it('parcours complet : dentiste → transmission par l’équipe → devis PDF du pro → le dentiste le voit', async () => {
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const { pro, id: profileId } = await publishedPro('archi@example.ma', ['design'], ['space_planning']);
    await approve(mod, profileId);
    const dentist = await registeredAgent({ email: 'dr@example.ma' });
    const created = await dentist.post('/api/projects', designBrief());
    expect(created.status).toBe(201);
    const projectId = created.body.id as string;

    // Le pro ne voit rien tant que l’équipe n’a pas transmis
    expect((await pro.a.get('/api/pros/me/requests')).body.items).toHaveLength(0);

    devOutbox.length = 0;
    const fw = await sales.post(`/api/admin/designbuild/projects/${projectId}/forward`, { profileIds: [profileId], noteToPro: 'Projet prioritaire' });
    expect(fw.status).toBe(201);
    expect(devOutbox.some((m) => m.tag === 'project_forwarded' && m.to === 'archi@example.ma')).toBe(true);

    const inbox = (await pro.a.get('/api/pros/me/requests').expect(200)).body.items;
    expect(inbox).toHaveLength(1);
    const forwardId = inbox[0].forwardId as string;
    const detail = (await pro.a.get(`/api/pros/me/requests/${forwardId}`).expect(200)).body;
    expect(detail.noteFromWisal).toBe('Projet prioritaire');
    // Un accord général n'ouvre plus rien ; accepté nommément, le pro voit les coordonnées (A06-1)
    expect(detail.contact).toBeNull();
    await acceptPros(projectId);
    expect((await pro.a.get(`/api/pros/me/requests/${forwardId}`)).body.contact?.email).toBe('dr@example.ma');

    const quote = await pro.a
      .post(`/api/pros/me/requests/${forwardId}/quote`)
      .set('X-CSRF-Token', pro.csrf)
      .field('message', 'Devis pour l’aménagement complet, plans et suivi.')
      .field('amountMad', '280000')
      .field('delayWeeks', '10')
      .attach('file', pdf(), { filename: 'devis.pdf', contentType: 'application/pdf' });
    expect(quote.status).toBe(201);

    const mine = (await dentist.a.get(`/api/projects/mine/${projectId}`).expect(200)).body;
    expect(mine.status).toBe('quoted');
    expect(mine.quotes).toHaveLength(1);
    expect(mine.quotes[0].amountMad).toBe(280000);
    expect(mine.quotes[0].proName).toBe('Atelier Dentaire Concept');
    const docId = mine.quotes[0].documentId as string;
    expect((await dentist.a.get(`/api/projects/documents/${docId}/link`)).status).toBe(200);
  });

  it('consentement : sans accord du praticien, le pro ne reçoit pas ses coordonnées', async () => {
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const { pro, id: profileId } = await publishedPro('archi@example.ma', ['design'], ['space_planning']);
    await approve(mod, profileId);
    const dentist = await registeredAgent({ email: 'dr@example.ma' });
    const created = await dentist.post('/api/projects', designBrief({ partnerConsent: false }));
    await sales.post(`/api/admin/designbuild/projects/${created.body.id}/forward`, { profileIds: [profileId] }).expect(201);
    const [f] = await db.select().from(projectForwards);
    expect(f?.contactShared).toBe(false);
    const detail = (await pro.a.get(`/api/pros/me/requests/${f!.id}`).expect(200)).body;
    expect(detail.contact).toBeNull();
  });

  it('droits : un autre pro, un autre dentiste et un non-membre de l’équipe sont refusés (IDOR)', async () => {
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const { id: profileId } = await publishedPro('archi@example.ma', ['design'], ['space_planning']);
    await approve(mod, profileId);
    const { pro: other, id: otherId } = await publishedPro('btp@example.ma', ['build'], ['dental_plumbing']);
    await approve(mod, otherId);
    const dentist = await registeredAgent({ email: 'dr@example.ma' });
    const intruder = await registeredAgent({ email: 'autre@example.ma' });
    const created = await dentist.post('/api/projects', designBrief());
    const projectId = created.body.id as string;
    await dentist.a.post(`/api/projects/mine/${projectId}/documents`).set('X-CSRF-Token', dentist.csrf).attach('file', pdf(), { filename: 'plan.pdf', contentType: 'application/pdf' }).expect(201);
    await sales.post(`/api/admin/designbuild/projects/${projectId}/forward`, { profileIds: [profileId] }).expect(201);
    const [f] = await db.select().from(projectForwards);

    // Autre dentiste
    expect((await intruder.a.get(`/api/projects/mine/${projectId}`)).status).toBe(404);
    const docs = (await dentist.a.get(`/api/projects/mine/${projectId}`)).body.documents as { id: string }[];
    expect((await intruder.a.get(`/api/projects/documents/${docs[0]!.id}/link`)).status).toBe(404);
    // Pro non destinataire
    expect((await other.a.get(`/api/pros/me/requests/${f!.id}`)).status).toBe(404);
    expect((await other.a.get(`/api/projects/documents/${docs[0]!.id}/link`)).status).toBe(404);
    // Transmission à un pro hors rubrique refusée
    expect((await sales.post(`/api/admin/designbuild/projects/${projectId}/forward`, { profileIds: [otherId] })).status).toBe(400);
    // Utilisateur non membre de l’équipe sur l’admin
    expect((await dentist.a.get('/api/admin/designbuild/projects')).status).toBe(403);
    // Un modérateur seul ne gère pas les demandes (réservé aux commerciaux)
    expect((await mod.a.get('/api/admin/designbuild/projects')).status).toBe(403);
  });

  it('plafond de transmissions par demande (paramètre designbuild.maxForwards)', async () => {
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const ids: string[] = [];
    for (const n of [1, 2, 3, 4]) {
      const { id } = await publishedPro(`archi${n}@example.ma`, ['design'], ['space_planning']);
      await approve(mod, id);
      ids.push(id);
    }
    const dentist = await registeredAgent({ email: 'dr@example.ma' });
    const created = await dentist.post('/api/projects', designBrief());
    const res = await sales.post(`/api/admin/designbuild/projects/${created.body.id}/forward`, { profileIds: ids });
    expect(res.status).toBe(400);
    expect(res.body.code ?? res.body.error?.code).toBe('TOO_MANY_FORWARDS');
    expect((await sales.post(`/api/admin/designbuild/projects/${created.body.id}/forward`, { profileIds: ids.slice(0, 3) })).status).toBe(201);
  });

  it('devis : PDF uniquement, et refus possible avec motif', async () => {
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const { pro, id: profileId } = await publishedPro('archi@example.ma', ['design'], ['space_planning']);
    await approve(mod, profileId);
    const dentist = await registeredAgent({ email: 'dr@example.ma' });
    const created = await dentist.post('/api/projects', designBrief());
    await sales.post(`/api/admin/designbuild/projects/${created.body.id}/forward`, { profileIds: [profileId] }).expect(201);
    const [f] = await db.select().from(projectForwards);
    const notPdf = await pro.a
      .post(`/api/pros/me/requests/${f!.id}/quote`)
      .set('X-CSRF-Token', pro.csrf)
      .field('message', 'Voici notre proposition chiffrée.')
      .attach('file', await jpeg(), { filename: 'devis.jpg', contentType: 'image/jpeg' });
    expect(notPdf.status).toBe(400);
    await pro.post(`/api/pros/me/requests/${f!.id}/decline`, { reason: 'Pas disponible sur la période' }).expect(204);
    const [after] = await db.select().from(projectForwards);
    expect(after?.status).toBe('declined');
  });

  it('galerie d’inspiration : seules les réalisations publiées sont visibles', async () => {
    const editor = await staffAgent('redaction@wisal.ma', 'editor');
    const created = await editor.post('/api/admin/designbuild/inspirations', { rubric: 'design', title: 'Cabinet lumineux à Rabat', description: 'Deux fauteuils, salle de stérilisation vitrée.', tags: ['lumière'], position: 1 });
    expect(created.status).toBe(201);
    const visitor = await agent();
    expect((await visitor.a.get('/api/inspirations')).body.items).toHaveLength(0);
    await editor.a.post(`/api/admin/designbuild/inspirations/${created.body.id}/image`).set('X-CSRF-Token', editor.csrf).attach('image', await jpeg(), 'i.jpg').expect(200);
    await editor.a.patch(`/api/admin/designbuild/inspirations/${created.body.id}`).set('X-CSRF-Token', editor.csrf).send({ status: 'published' }).expect(200);
    const list = (await visitor.a.get('/api/inspirations').expect(200)).body.items;
    expect(list).toHaveLength(1);
  });
});
