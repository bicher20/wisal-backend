import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { candidateProfiles, jobApplications, listings, tagLinks, tags, users } from '../src/db/schema.js';
import { registeredAgent, resetDb } from './helpers.js';

/** #52 : correspondance CV ↔ offres (tags communs, ville, expérience, métier), visibilité CVthèque respectée. */
beforeEach(async () => {
  await resetDb();
  await db.execute(sql`truncate tags cascade`);
});
const day = 86_400_000;

async function tag(slug: string, label: string) {
  const [t] = await db.insert(tags).values({ slug, norm: slug, facet: 'skill', labelFr: label }).returning();
  return t!;
}
async function userId(email: string) {
  const [u] = await db.select().from(users).where(eq(users.email, email));
  return u!.id;
}
async function candidate(email: string, over: Partial<typeof candidateProfiles.$inferInsert>, tagIds: string[]) {
  const ag = await registeredAgent({ email, accountType: 'candidate', organizationName: undefined });
  const id = await userId(email);
  await db.insert(candidateProfiles).values({ userId: id, headline: `Profil ${email.split("@")[0]}`, profession: 'dental_assistant', experienceLevel: 'junior', city: 'Casablanca', visibility: 'searchable', ...over });
  for (const t of tagIds) await db.insert(tagLinks).values({ tagId: t, target: 'candidate', candidateId: id });
  return { ag, id };
}
async function job(ownerId: string, over: Partial<typeof listings.$inferInsert>, tagIds: string[]) {
  const [l] = await db
    .insert(listings)
    .values({ rubric: 'career', transaction: 'cdi', category: 'dental_assistant', title: 'Assistante dentaire', slug: `offre-${Math.random().toString(36).slice(2, 8)}`, description: 'Cabinet recherche une assistante dentaire.', city: 'Casablanca', ownerId, status: 'published', publishedAt: new Date(), expiresAt: new Date(Date.now() + 30 * day), details: { experienceLevel: 'experienced' }, ...over })
    .returning();
  for (const t of tagIds) await db.insert(tagLinks).values({ tagId: t, target: 'listing', listingId: l!.id });
  return l!;
}

describe('#52 correspondance CV ↔ offres', () => {
  it('recruteur : profils triés par tags communs puis ville puis expérience ; CVthèque seulement, anonymes ; droits', async () => {
    const [steri, accueil, ortho] = [await tag('sterilisation', 'Stérilisation'), await tag('accueil', 'Accueil patients'), await tag('ortho', 'Orthodontie')];
    const rec = await registeredAgent({ email: 'dr.recruteur@example.ma' });
    const offer = await job(await userId('dr.recruteur@example.ma'), {}, [steri.id, accueil.id, ortho.id]);

    const deux = await candidate('deux@example.ma', { city: 'Rabat' }, [steri.id, accueil.id]);
    const unVille = await candidate('un-ville@example.ma', { city: 'Casablanca', experienceLevel: 'experienced' }, [steri.id]);
    const unAutre = await candidate('un-autre@example.ma', { city: 'Agadir', mobilityCities: [] }, [ortho.id]);
    const metier = await candidate('metier@example.ma', { city: 'Fès' }, []);
    await candidate('cache@example.ma', { visibility: 'applications_only' }, [steri.id, accueil.id, ortho.id]);
    await candidate('autre-metier@example.ma', { profession: 'secretary' }, []);
    const mobile = await candidate('mobile@example.ma', { city: 'Rabat', mobilityCities: ['Casablanca'] }, [ortho.id]);

    const r = await rec.get(`/api/career/my-jobs/${offer.id}/matches`);
    expect(r.status).toBe(200);
    const ids = r.body.items.map((i: { id: string }) => i.id);
    // 2 tags > 1 tag + ville + expérience > 1 tag + ville (mobilité) > 1 tag > métier seul ; profil masqué et autre métier sans tag exclus
    expect(ids).toEqual([deux.id, unVille.id, mobile.id, unAutre.id, metier.id]);
    expect(r.body.items[0].match).toMatchObject({ jobTagCount: 3, sameCity: false, profession: true });
    expect(r.body.items[0].match.commonTags.map((t: { slug: string }) => t.slug).sort()).toEqual(['accueil', 'sterilisation']);
    expect(r.body.items[1].match).toMatchObject({ sameCity: true, experience: true });
    expect(r.body.items[2].match).toMatchObject({ sameCity: true, experience: false });
    // Version anonyme : jamais de nom, d'e-mail ni de téléphone avant déblocage
    expect(JSON.stringify(r.body.items)).not.toMatch(/example\.ma|firstName|lastName|phone/);
    expect(r.body.items[0].unlocked).toBe(false);

    // Droits : un autre utilisateur ne voit pas les correspondances de l'offre
    const other = await registeredAgent({ email: 'intrus@example.ma' });
    expect((await other.get(`/api/career/my-jobs/${offer.id}/matches`)).status).toBe(403);
  });

  it('candidat : « Offres pour vous » triées, sans les offres déjà postulées, expirées ou d’un autre métier sans tag commun', async () => {
    const [steri, accueil] = [await tag('sterilisation', 'Stérilisation'), await tag('accueil', 'Accueil patients')];
    await registeredAgent({ email: 'dr.a@example.ma' });
    const owner = await userId('dr.a@example.ma');
    const c = await candidate('salma@example.ma', { city: 'Rabat', experienceLevel: 'experienced' }, [steri.id, accueil.id]);
    const best = await job(owner, { city: 'Casablanca' }, [steri.id, accueil.id]);
    const rabat = await job(owner, { city: 'Rabat' }, [steri.id]);
    const one = await job(owner, { city: 'Agadir', details: {} }, [steri.id]);
    const sameJobNoTag = await job(owner, { city: 'Fès' }, []);
    await job(owner, { category: 'secretary' }, []);
    await job(owner, { expiresAt: new Date(Date.now() - day) }, [steri.id, accueil.id]);
    const applied = await job(owner, {}, [steri.id, accueil.id]);
    await db.insert(jobApplications).values({ listingId: applied.id, candidateId: c.id, cvDocumentId: randomUUID() });

    const r = await c.ag.get('/api/career/recommended-jobs');
    expect(r.status).toBe(200);
    expect(r.body.profile).toBe(true);
    expect(r.body.items.map((i: { id: string }) => i.id)).toEqual([best.id, rabat.id, one.id, sameJobNoTag.id]);
    expect(r.body.items[1].match).toMatchObject({ sameCity: true, experience: true });
    expect(r.body.items[0]).toMatchObject({ slug: best.slug, title: 'Assistante dentaire' });

    // Sans profil candidat : rien à proposer (le site invite à créer son profil)
    const sans = await registeredAgent({ email: 'sans-profil@example.ma' });
    expect((await sans.get('/api/career/recommended-jobs')).body).toEqual({ profile: false, items: [] });
  });
});
