import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { documents, memberships, users } from '../src/db/schema.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { storage } from '../src/shared/storage/storage.js';
import { flushOutbox, joinOrg, registeredAgent, resetDb, staffAgent } from './helpers.js';

/**
 * CV d'un candidat : dès que le droit disparaît, l'API et l'adresse signée déjà reçue le refusent, sans attendre que
 * la file ait transmis le retrait à OpenFGA (`flushOutbox` n'est volontairement pas appelé après le geste).
 */
beforeEach(resetDb);

type Ag = Awaited<ReturnType<typeof registeredAgent>>;
const pdf = (nom: string) => Buffer.from(`%PDF-1.4\n%${nom}\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF`);
const userId = async (email: string) => (await db.select().from(users).where(eq(users.email, email)))[0]!.id;
const send = (ag: Ag, method: 'delete' | 'put', url: string, body?: object) => ag.a[method](url).set('X-CSRF-Token', ag.csrf).send(body ?? {});
const offre = { transaction: 'cdi', category: 'dental_assistant', title: 'Assistante dentaire confirmée', description: 'Cabinet moderne à Maârif recherche une assistante dentaire : accueil, aide au fauteuil, stérilisation, gestion des rendez-vous. Expérience souhaitée.', city: 'Casablanca', price: 5000, details: { experienceLevel: 'experienced', schedule: 'full_time' } };

/** L'offre est à Dr Amal, pour son cabinet ; Karim (administrateur) et Lina (simple membre, recruteuse nommée) la traitent. */
async function scene() {
  const amal = await registeredAgent();
  const orgId = (await amal.get('/api/auth/me')).body.organizations[0].id as string;
  const membre = async (email: string, role: 'admin' | 'member') => {
    const ag = await registeredAgent({ email, organizationName: `Cabinet ${email.split('@')[0]}` });
    await joinOrg(orgId, email, role);
    return { ...ag, id: await userId(email) };
  };
  const karim = await membre('karim@example.ma', 'admin');
  const lina = await membre('lina@example.ma', 'member');
  await amal.post(`/api/career/organizations/${orgId}/recruiters`, { userId: lina.id }).expect(201);
  const job = await amal.post('/api/career/my-jobs', { ...offre, organizationId: orgId });
  expect(job.status, JSON.stringify(job.body)).toBe(201);
  const { listings } = await import('../src/db/schema.js');
  await db.update(listings).set({ status: 'published', publishedAt: new Date(), expiresAt: new Date(Date.now() + 86_400_000) }).where(eq(listings.id, job.body.id));
  const salma = await registeredAgent({ email: 'salma@example.ma', accountType: 'candidate', organizationName: undefined, firstName: 'Salma' });
  const salmaId = await userId('salma@example.ma');
  await send(salma, 'put', '/api/career/profile', { headline: 'Assistante dentaire, 5 ans', profession: 'dental_assistant', experienceLevel: 'experienced', yearsExperience: 5, city: 'Casablanca', contractTypes: ['cdi'], skills: [], visibility: 'applications_only' }).expect(200);
  await salma.a.post('/api/career/profile/cv').set('X-CSRF-Token', salma.csrf).attach('cv', pdf('profil'), 'CV Salma.pdf').expect(201);
  const app = await salma.post(`/api/career/jobs/${job.body.id}/apply`, {});
  expect(app.status, JSON.stringify(app.body)).toBe(201);
  await flushOutbox();
  const chemins = [`/api/career/received/${app.body.id}`, `/api/career/received/${app.body.id}/cv-link`, `/api/career/my-jobs/${job.body.id}/applications`];
  const lien = async (ag: Ag, url = chemins[1]!) => {
    const r = await ag.get(url);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await ag.get(r.body.url)).status).toBe(200);
    return r.body.url as string;
  };
  const statuts = async (ag: Ag, ancien: string) => ({ api: await Promise.all(chemins.map(async (c) => (await ag.get(c)).status)), ancien: (await ag.get(ancien)).status });
  return { amal, karim, lina, salma, salmaId, orgId, jobId: job.body.id as string, appId: app.body.id as string, chemins, lien, statuts };
}
const FERME = { api: [403, 403, 403], ancien: 403 };

describe('CV : accès coupé tout de suite, ancienne adresse signée comprise', () => {
  it('candidature retirée : plus personne de la structure ; la candidate garde son CV', async () => {
    const s = await scene();
    const liens = [[s.amal, await s.lien(s.amal)], [s.karim, await s.lien(s.karim)], [s.lina, await s.lien(s.lina)]] as const;
    const profil = await s.lien(s.karim, `/api/career/candidates/${s.salmaId}/cv-link`);
    await s.salma.post(`/api/career/applications/${s.appId}/withdraw`).expect(204);
    for (const [ag, url] of liens) expect((await ag.get(url)).status).toBe(403);
    expect((await s.karim.get(profil)).status).toBe(403);
    expect((await s.amal.get(s.chemins[1]!)).status).toBe(409);
    expect((await s.karim.get(`/api/career/candidates/${s.salmaId}/cv-link`)).status).toBe(404);
    await s.lien(s.salma, '/api/career/profile/cv/link');
  });

  it('départ de la structure, par le propriétaire ou par l’équipe : refusé avant même le passage de la file', async () => {
    const s = await scene();
    const [k, l] = [await s.lien(s.karim), await s.lien(s.lina)];
    await send(s.amal, 'delete', `/api/account/organizations/${s.orgId}/members/${s.karim.id}`).expect(204);
    expect(await s.statuts(s.karim, k)).toEqual(FERME);
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    await send(mod, 'delete', `/api/admin/accounts/organizations/${s.orgId}/members/${s.lina.id}`).expect(204);
    expect(await s.statuts(s.lina, l)).toEqual(FERME);
    await flushOutbox();
    expect(await s.statuts(s.karim, k)).toEqual(FERME);
    await s.lien(s.amal);
  });

  it('changement de rôle : administrateur redevenu membre, droit de recruteur retiré', async () => {
    const s = await scene();
    const [k, l] = [await s.lien(s.karim), await s.lien(s.lina)];
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const r = await send(mod, 'put', `/api/admin/accounts/organizations/${s.orgId}/members`, { userId: s.karim.id, role: 'member' });
    expect(r.status, JSON.stringify(r.body)).toBe(204);
    expect((await db.select().from(memberships).where(and(eq(memberships.organizationId, s.orgId), eq(memberships.userId, s.karim.id))))[0]!.role).toBe('member');
    await send(s.amal, 'delete', `/api/career/organizations/${s.orgId}/recruiters/${s.lina.id}`).expect(204);
    expect(await s.statuts(s.karim, k)).toEqual(FERME);
    expect(await s.statuts(s.lina, l)).toEqual(FERME);
    await s.lien(s.amal);
  });

  it('invitation non acceptée, puis annulée : jamais d’accès, et l’adresse signée d’un autre ne sert à rien', async () => {
    const s = await scene();
    const url = await s.lien(s.amal);
    const omar = await registeredAgent({ email: 'omar@example.ma', organizationName: 'Cabinet Omar' });
    await s.amal.post(`/api/account/organizations/${s.orgId}/members`, { email: 'omar@example.ma', role: 'admin' }).expect(202);
    const token = /invitation#([\w-]+)/.exec(devOutbox.filter((m) => m.to === 'omar@example.ma').at(-1)!.html)![1]!;
    expect(await s.statuts(omar, url)).toEqual(FERME);
    const [inv] = (await s.amal.get(`/api/account/organizations/${s.orgId}/invitations`)).body.items as { id: string }[];
    await send(s.amal, 'delete', `/api/account/organizations/${s.orgId}/invitations/${inv!.id}`).expect(204);
    expect((await omar.post('/api/invitations/accept', { token })).status).toBeGreaterThanOrEqual(400);
    await flushOutbox();
    expect(await s.statuts(omar, url)).toEqual(FERME);
  });

  it('CV retiré ou remplacé, compte du candidat supprimé, compte du recruteur supprimé', async () => {
    const s = await scene();
    const { cvUnlocks, candidateProfiles } = await import('../src/db/schema.js');
    const autre = await registeredAgent({ email: 'autre@example.ma', organizationName: 'Cabinet Autre' });
    await db.insert(cvUnlocks).values({ recruiterId: await userId('autre@example.ma'), candidateId: s.salmaId, creditsSpent: 1 });
    const debloque = await s.lien(autre, `/api/career/candidates/${s.salmaId}/cv-link`);
    // Remplacé : l'ancien fichier reste pour la candidature envoyée, plus pour qui a seulement débloqué le profil
    await s.salma.a.post('/api/career/profile/cv').set('X-CSRF-Token', s.salma.csrf).attach('cv', pdf('nouveau'), 'CV 2.pdf').expect(201);
    expect((await autre.get(debloque)).status).toBe(403);
    await s.lien(s.amal);
    const nouveau = await s.lien(autre, `/api/career/candidates/${s.salmaId}/cv-link`);
    await send(s.salma, 'delete', '/api/career/profile/cv').expect(204);
    expect((await autre.get(nouveau)).status).toBe(404);

    const [k, a] = [await s.lien(s.karim), await s.lien(s.amal)];
    const [doc] = await db.select().from(documents);
    await send(s.karim, 'delete', '/api/account', { password: s.karim.user.password, confirm: 'SUPPRIMER' }).expect(204);
    expect((await s.karim.get(k)).status).toBe(401);
    await send(s.salma, 'delete', '/api/account', { password: s.salma.user.password, confirm: 'SUPPRIMER' }).expect(204);
    expect(await s.statuts(s.amal, a)).toEqual({ api: [404, 404, 200], ancien: 404 });
    expect((await autre.get(`/api/career/candidates/${s.salmaId}/cv-link`)).status).toBe(404);
    expect(await storage.exists('private', doc!.storageKey)).toBe(false);
    expect(await db.select().from(candidateProfiles)).toEqual([]);
  });
});
