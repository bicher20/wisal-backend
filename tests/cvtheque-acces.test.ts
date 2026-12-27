import { and, eq, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { auditLogs, creditTransactions, cvUnlocks, notifications, users } from '../src/db/schema.js';
import { resumeErasures } from '../src/modules/account/account.erasure.js';
import { addCredits, getBalance } from '../src/modules/credits/credits.service.js';
import { account } from './annonces.helpers.js';
import { resetDb, staffAgent, verrouTenu } from './helpers.js';

/** CVthèque (décision du 27/12/2026) : droits, crédits, journal, suspension, suppression, conservation. Tout passe par les routes. */
beforeEach(resetDb);

const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
type Compte = Awaited<ReturnType<typeof account>>;
const TITRE = 'Assistante Salma Titremarqueur';
const PERSONNEL = /salma@example|Alaoui|612345678/i;

async function candidate(email = 'salma@example.ma', headline = TITRE) {
  const c = await account(email, { accountType: 'candidate', organizationName: undefined, firstName: 'Salma', lastName: 'Alaoui' });
  await visible(c, 'searchable', headline);
  await c.a.post('/api/career/profile/cv').set('X-CSRF-Token', c.csrf).attach('cv', pdf, 'cv.pdf').expect(201);
  return c;
}
const visible = (c: Compte, visibility: string, headline = TITRE) =>
  c.a.put('/api/career/profile').set('X-CSRF-Token', c.csrf).send({ headline, profession: 'dental_assistant', experienceLevel: 'experienced', yearsExperience: 5, city: 'Casablanca', contractTypes: ['cdi'], skills: [], visibility }).expect(200);
const statut = (id: string, status: 'active' | 'disabled') => db.update(users).set({ status }).where(eq(users.id, id));
const url = (c: Compte, suite = '') => `/api/career/candidates/${c.id}${suite}`;
const depenses = (id: string) => db.select().from(creditTransactions).where(and(eq(creditTransactions.userId, id), eq(creditTransactions.reason, 'spend')));
const solde = (dr: Compte, n: number) => db.delete(creditTransactions).where(eq(creditTransactions.userId, dr.id)).then(() => addCredits(db, { userId: dr.id, amount: n, reason: 'admin_adjustment' }));

describe('droits', () => {
  it('candidat suspendu : absent de la liste, introuvable par son adresse, impossible à débloquer, aucun crédit pris', async () => {
    const [dr, c] = [await account('dr.amal@example.ma'), await candidate()];
    expect((await dr.get(url(c))).body.access).toBe('anonymous');
    await statut(c.id, 'disabled');
    expect((await dr.get('/api/career/candidates')).body.total).toBe(0);
    expect((await dr.get(url(c))).status).toBe(404);
    expect((await dr.get(url(c, '/cv-link'))).status).toBe(404);
    const r = await dr.post(url(c, '/unlock'));
    expect([r.status, PERSONNEL.test(JSON.stringify(r.body))]).toEqual([404, false]);
    expect(await depenses(dr.id)).toEqual([]);
    // Rétabli : de nouveau proposé
    await statut(c.id, 'active');
    expect((await dr.post(url(c, '/unlock'))).body).toMatchObject({ access: 'unlocked', charged: 1 });
  });

  it('recruteur suspendu : sa session ne lit plus rien, même un profil déjà débloqué', async () => {
    const [dr, c] = [await account('dr.amal@example.ma'), await candidate()];
    await dr.post(url(c, '/unlock')).expect(200);
    await statut(dr.id, 'disabled');
    for (const chemin of ['/api/career/candidates', url(c), url(c, '/cv-link')]) expect((await dr.get(chemin)).status, chemin).toBe(401);
  });

  it('avant le déblocage, aucune réponse ne porte de coordonnée ; un déblocage n’ouvre rien à un autre recruteur', async () => {
    const [dr, autre, c] = [await account('dr.amal@example.ma'), await account('dr.youssef@example.ma'), await candidate('salma@example.ma', 'Assistante confirmée')];
    for (const chemin of ['/api/career/candidates', url(c)]) expect(JSON.stringify((await dr.get(chemin)).body)).not.toMatch(PERSONNEL);
    await dr.post(url(c, '/unlock')).expect(200);
    expect((await autre.get(url(c))).body.access).toBe('anonymous');
    expect((await autre.get(url(c, '/cv-link'))).status).toBe(402);
  });

  it('candidat masqué ensuite : gardé par qui l’a débloqué, introuvable pour les autres', async () => {
    const [dr, autre, c] = [await account('dr.amal@example.ma'), await account('dr.youssef@example.ma'), await candidate()];
    await dr.post(url(c, '/unlock')).expect(200);
    await visible(c, 'hidden');
    expect((await dr.get(url(c))).body.access).toBe('unlocked');
    expect((await autre.get(url(c))).status).toBe(404);
    expect((await autre.post(url(c, '/unlock'))).status).toBe(404);
  });
});

describe('crédits et journal', () => {
  it('cinq clics simultanés : un débit, un déblocage au bon prix, une trace, un seul avis au candidat', async () => {
    const [dr, c] = [await account('dr.amal@example.ma'), await candidate()];
    // Ligne du recruteur tenue jusqu'à ce que trois demandes au moins l'attendent : elles se croisent vraiment
    const clics = () => Promise.all(Array.from({ length: 5 }, () => dr.post(url(c, '/unlock')).then((x) => x)));
    const r = await verrouTenu((k) => k.query('select id from users where id = $1 for update', [dr.id]), clics, undefined, 3);
    expect(r.map((x) => x.status)).toEqual([200, 200, 200, 200, 200]);
    expect(r.reduce((s, x) => s + (x.body.charged as number), 0)).toBe(1);
    expect(await depenses(dr.id)).toHaveLength(1);
    expect(await db.select().from(cvUnlocks)).toMatchObject([{ recruiterId: dr.id, candidateId: c.id, creditsSpent: 1 }]);
    expect(await db.select().from(auditLogs).where(eq(auditLogs.action, 'career.cv_unlocked'))).toHaveLength(1);
    expect(await db.select().from(notifications).where(and(eq(notifications.userId, c.id), eq(notifications.type, 'career.cv_unlocked')))).toHaveLength(1);
    // L'équipe lit le même montant
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    expect((await mod.get('/api/admin/career/cv-unlocks')).body.items).toMatchObject([{ creditsSpent: 1 }]);
  });

  it('un seul crédit, trois candidats en même temps : un seul s’ouvre, le solde finit à zéro', async () => {
    const dr = await account('dr.amal@example.ma');
    const cs = [await candidate('a@example.ma'), await candidate('b@example.ma'), await candidate('c@example.ma')];
    await solde(dr, 1);
    const r = await Promise.all(cs.map((c) => dr.post(url(c, '/unlock'))));
    expect(r.map((x) => x.status).sort()).toEqual([200, 402, 402]);
    expect(await getBalance(db, dr.id)).toBe(0);
    expect(await db.select().from(cvUnlocks)).toHaveLength(1);
  });

  it('débit déjà pris, arrêt avant l’ouverture, solde vide depuis : le profil payé s’ouvre sans nouveau débit', async () => {
    const [dr, c] = [await account('dr.amal@example.ma'), await candidate()];
    await solde(dr, 1);
    await db.insert(creditTransactions).values({ userId: dr.id, amount: -1, reason: 'spend', referenceId: `cv_unlock:${c.id}` });
    expect((await dr.post(url(c, '/unlock'))).body).toMatchObject({ access: 'unlocked', charged: 0, balance: 0 });
    expect(await depenses(dr.id)).toHaveLength(1);
    expect(await db.select().from(cvUnlocks)).toMatchObject([{ creditsSpent: 1 }]);
  });
});

describe('suppression et conservation', () => {
  it('candidat supprimé : plus de profil ni de CV ; son titre quitte l’historique du recruteur, le débit reste', async () => {
    const [dr, c] = [await account('dr.amal@example.ma'), await candidate()];
    await dr.post(url(c, '/unlock')).expect(200);
    const lien = (await dr.get(url(c, '/cv-link')).expect(200)).body.url as string;
    expect(JSON.stringify((await dr.get('/api/credits')).body)).toContain('Titremarqueur');
    await c.send('delete', '/api/account', { password: c.user.password, confirm: 'SUPPRIMER' }).expect(204);
    expect((await dr.get(url(c))).status).toBe(404);
    expect((await dr.get(lien)).status).toBeGreaterThanOrEqual(400);
    const credits = await dr.get('/api/credits');
    expect(JSON.stringify(credits.body)).not.toContain('Titremarqueur');
    expect(credits.body.balance).toBe(9);
    expect(JSON.stringify((await dr.get('/api/account/export')).body)).not.toMatch(/Titremarqueur|Alaoui/);
  });

  it('compte supprimé avant cette règle : la reprise de nuit efface aussi ce titre', async () => {
    const [dr, c] = [await account('dr.amal@example.ma'), await candidate()];
    await dr.post(url(c, '/unlock')).expect(200);
    await c.send('delete', '/api/account', { password: c.user.password, confirm: 'SUPPRIMER' }).expect(204);
    await db.update(creditTransactions).set({ note: `CV débloqué : ${TITRE}` }).where(eq(creditTransactions.referenceId, `cv_unlock:${c.id}`));
    expect((await resumeErasures(db)).accounts).toBe(1);
    expect((await depenses(dr.id)).map((t) => t.note)).toEqual([null]);
    expect((await resumeErasures(db)).accounts).toBe(0);
  });

  it('recruteur supprimé : ses déblocages ne donnent plus aucun accès, le candidat garde la trace sans nom', async () => {
    const [dr, c] = [await account('dr.amal@example.ma', { firstName: 'Recruteurmarqueur' }), await candidate()];
    await dr.post(url(c, '/unlock')).expect(200);
    await dr.send('delete', '/api/account', { password: dr.user.password, confirm: 'SUPPRIMER' }).expect(204);
    expect((await dr.get(url(c))).status).toBe(401);
    expect(JSON.stringify((await c.get('/api/career/profile/unlocks')).body)).not.toContain('Recruteurmarqueur');
    expect((await db.select().from(users).where(inArray(users.id, [dr.id])))[0]!.status).toBe('disabled');
  });
});
