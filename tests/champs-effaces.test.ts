import { rm } from 'node:fs/promises';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { academyCourses, academyRegistrations, academySessions, contentTrash, equipCategories, listings, products, users } from '../src/db/schema.js';
import { CONTENT_INDEX } from '../src/modules/content/content.registry.js';
import { registeredAgent, resetDb, staffAgent } from './helpers.js';

/** Champs vidés (S-3, A01-16), formation avec inscrits retirée par l'équipe (S-5), textes du site (S-4). */
beforeEach(resetDb);
afterAll(() => rm('./storage-test', { recursive: true, force: true }));

type Ag = Awaited<ReturnType<typeof registeredAgent>>;
const patch = (ag: Ag, url: string, body: object) => ag.a.patch(url).set('X-CSRF-Token', ag.csrf).send(body);
const row = async (id: string) => (await db.select().from(listings).where(eq(listings.id, id)))[0]!;

describe('champ envoyé à null : effacé ; champ absent : inchangé (S-3)', () => {
  it('cession', async () => {
    const dr = await registeredAgent();
    const { id } = (await dr.post('/api/transfer/my-listings', { transaction: 'full_sale', category: 'general', title: 'Cabinet d’omnipratique à céder', description: 'Cabinet installé depuis 18 ans, deux fauteuils, assistante formée, bail commercial récent.', city: 'Rabat', district: 'Agdal', price: 1_200_000, details: { revenueRange: '1m_2m', chairs: 2, yearsActive: 18, priceVisible: true } })).body;
    const url = `/api/transfer/my-listings/${id}`;
    await patch(dr, url, { district: null, price: null, details: { revenueRange: null, chairs: null, budgetMax: null } }).expect(200);
    const l = await row(id);
    expect([l.district, l.price]).toEqual([null, null]);
    expect(l.details).toEqual({ yearsActive: 18, priceVisible: true });
    // Champs indispensables : null toujours refusé
    for (const body of [{ title: null }, { city: null }, { details: null }, { details: { priceVisible: null } }]) expect((await patch(dr, url, body)).status, JSON.stringify(body)).toBe(400);
    // À la création, un champ facultatif s'omet
    expect((await dr.post('/api/transfer/my-listings', { transaction: 'full_sale', category: 'general', title: 'Cabinet à céder rapidement', description: 'x'.repeat(60), city: 'Rabat', district: null })).status).toBe(400);
  });

  it('immobilier : position effacée en entier, sans confirmation ; jamais à moitié ; aussi par l’équipe', async () => {
    const owner = await registeredAgent({ accountType: 'owner', organizationName: undefined });
    const { id } = (await owner.post('/api/immo/my-listings', { transaction: 'rent', category: 'medical_floor', title: 'Plateau médical de 140 m²', description: 'Plateau traversant au 3e étage avec ascenseur, arrivées d’eau pour trois fauteuils.', city: 'Casablanca', district: 'Maârif', lat: 33.58, lng: -7.63, placeId: 'ChIJ_lieu_de_test', locationConfirmed: true, price: 21000, priceUnit: 'month', surfaceM2: 140, details: { floor: 3, roomsPossible: 3, availableFrom: '2027-03-01', parking: true } })).body;
    const url = `/api/immo/my-listings/${id}`;
    expect((await patch(owner, url, { lat: null })).body.code).toBe('INVALID_LOCATION');
    expect((await patch(owner, url, { lat: null, lng: -7.6, locationConfirmed: true })).body.code).toBe('INVALID_LOCATION');
    await patch(owner, url, { lat: null, lng: null, price: null, priceUnit: null, district: null, details: { floor: null, availableFrom: null } }).expect(200);
    const l = await row(id);
    expect([l.lat, l.lng, l.placeId, l.locationSource, l.price, l.priceUnit, l.district]).toEqual(Array(7).fill(null));
    expect(l.details).toEqual({ roomsPossible: 3, parking: true, dentalSuitable: true });

    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const staff = await patch(mod, `/api/admin/content/listings/${id}`, { data: { details: { roomsPossible: null } } });
    expect(staff.status, JSON.stringify(staff.body)).toBe(200);
    expect((await row(id)).details).toEqual({ parking: true, dentalSuitable: true });
  });

  it('revente : année d’achat', async () => {
    const dr = await registeredAgent();
    const [cat] = await db.select().from(equipCategories).where(eq(equipCategories.slug, 'sterilisation-autoclaves'));
    const { id } = (await dr.post('/api/equip/my-resales', { categoryId: cat!.id, name: 'Autoclave classe B', description: 'Autoclave entretenu chaque année, carnet disponible.', condition: 'used', basePrice: 22_000, yearOfPurchase: 2021 })).body;
    await patch(dr, `/api/equip/my-resales/${id}`, { yearOfPurchase: null }).expect(200);
    expect((await db.select().from(products).where(eq(products.id, id)))[0]!.specs).toEqual({});
    expect((await dr.get(`/api/equip/my-resales/${id}`)).body.yearOfPurchase).toBeNull();
  });
});

describe('formation retirée par l’équipe (S-5)', () => {
  it('refus tant que des inscrits attendent une session, pour l’archivage et la corbeille', async () => {
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    await registeredAgent();
    const [u] = await db.select().from(users).where(eq(users.email, 'dr.amal@example.ma'));
    const [c] = await db.insert(academyCourses).values({ createdById: u!.id, slug: 'implants', title: 'Implants : les bases', summary: 's', description: 'd', theme: 'implantologie', format: 'in_person', status: 'published' } as typeof academyCourses.$inferInsert).returning();
    const at = (h: number) => new Date(Date.now() + h * 3600_000);
    const [s] = await db.insert(academySessions).values({ courseId: c!.id, startsAt: at(48), endsAt: at(55), city: 'Rabat', capacity: 5, seatsTaken: 1, price: 0 } as typeof academySessions.$inferInsert).returning();
    await db.insert(academyRegistrations).values({ sessionId: s!.id, courseId: c!.id, userId: u!.id, status: 'waitlisted' });
    const url = `/api/admin/content/courses/${c!.id}`;
    const archive = () => mod.post(`${url}/status`, { action: 'archive' });
    const trash = () => mod.a.delete(url).set('X-CSRF-Token', mod.csrf).send({ reason: 'Doublon' });
    expect((await archive()).body.code).toBe('COURSE_HAS_ATTENDEES');
    expect((await trash()).body.code).toBe('COURSE_HAS_ATTENDEES');
    expect((await db.select().from(academyCourses))[0]!.status).toBe('published');
    expect(await db.select().from(contentTrash)).toHaveLength(0);
    await db.update(academyRegistrations).set({ status: 'cancelled' });
    await archive().expect(200);
    await trash().expect(200);
  });
});

describe('textes du site (S-4)', () => {
  it.each([
    ['site.cession.document_trop_lourd', 'Fichier trop lourd ({max} Mo maximum).', ['max']],
    ['site.commun.champs_non_effaces', 'Ces champs n’ont pas pu être vidés, leur ancienne valeur reste enregistrée : {champs}. Écrivez à l’équipe Wisal pour les retirer.', ['champs']],
    ['vide.indisponible.titre', 'Ces informations sont momentanément indisponibles', undefined],
    ['form.candidature.pdf_ou_word_docx_max_mo', 'PDF ou Word (.docx), {max} Mo maximum', ['max']],
    ['espace.demandes.fermer_texte', '{nom} ne pourra plus ouvrir vos documents. Cette personne est prévenue et ne pourra pas refaire de demande pour cette annonce.', ['nom']],
    ['espace.emploi.visibilite_candidatures_seulement', 'Seuls les recruteurs à qui vous postulez, ou qui ont déjà débloqué votre profil, voient votre profil et votre CV.', undefined],
  ])('%s est modifiable dans l’admin', (key, text, vars) => {
    expect(CONTENT_INDEX.get(key)).toMatchObject({ default: text, ...(vars ? { vars } : {}) });
  });
});
