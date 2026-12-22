/**
 * Parcours 4 : publication d'une annonce.
 * Un annonceur crée un brouillon et le soumet ; un modérateur (can_moderate) le trouve dans sa file et l'approuve ;
 * l'annonce devient visible dans la recherche publique. Un refus doit être motivé.
 */
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { listings } from '../../src/db/schema.js';
import { agent, registeredAgent, resetDb, staffAgent } from '../helpers.js';
import { annonceImmo, brouillonSoumis, nettoyerStockage, photoJpeg, visiteurSansCompte } from './fixtures.js';

beforeEach(resetDb);
afterAll(nettoyerStockage);

const proprietaire = () => registeredAgent({ accountType: 'owner', organizationName: undefined, email: 'proprietaire@example.ma' });
const idsDe = (body: { items: { id: string }[] }) => body.items.map((i) => i.id);

describe('parcours : publication d’une annonce', () => {
  it('brouillon → soumission → file de modération → approbation → visible dans la recherche publique', async () => {
    const owner = await proprietaire();
    const moderateur = await staffAgent('moderation@wisal.ma', 'moderator');
    const visiteur = await agent();

    // 1. Brouillon : invisible publiquement, soumission impossible sans photo
    const brouillon = await owner.post('/api/immo/my-listings', annonceImmo());
    expect(brouillon.status).toBe(201);
    expect(brouillon.body.status).toBe('draft');
    expect((await visiteur.get(`/api/immo/listings/${brouillon.body.slug}`)).status).toBe(404);
    expect((await owner.post(`/api/immo/my-listings/${brouillon.body.id}/submit`)).body.code).toBe('PHOTO_REQUIRED');

    // 2. Photo puis soumission
    const photo = await owner.a.post(`/api/immo/my-listings/${brouillon.body.id}/photos`).set('X-CSRF-Token', owner.csrf).attach('photos', await photoJpeg(), 'salle.jpg');
    expect(photo.status).toBe(201);
    const soumise = await owner.post(`/api/immo/my-listings/${brouillon.body.id}/submit`);
    expect(soumise.status).toBe(200);
    expect(soumise.body.status).toBe('pending_review');
    const espace = await owner.get('/api/immo/my-listings');
    expect(espace.body.items.find((l: { id: string }) => l.id === brouillon.body.id)?.status).toBe('pending_review');
    // Toujours invisible tant que non modérée
    expect((await visiteur.get('/api/immo/listings?city=Casablanca')).body.total).toBe(0);
    const contactTropTot = await visiteur.post(`/api/immo/listings/${brouillon.body.id}/contact`, { ...visiteurSansCompte(), message: 'Bonjour, est-ce encore disponible ?' });
    expect(contactTropTot.status).toBe(404);

    // 3. File de modération : l'annonce y est ; l'annonceur, lui, n'y a pas accès
    const file = await moderateur.get('/api/admin/moderation/listings?status=pending_review');
    expect(file.status).toBe(200);
    expect(idsDe(file.body)).toContain(brouillon.body.id);
    expect((await owner.get('/api/admin/moderation/listings')).status).toBe(403);
    // Un membre de l'équipe sans can_moderate (commercial) ne peut pas décider
    const commercial = await staffAgent('commercial@wisal.ma', 'sales');
    expect((await commercial.post(`/api/admin/moderation/listings/${brouillon.body.id}/decision`, { decision: 'approve' })).status).toBe(403);

    // 4. Approbation
    const approuvee = await moderateur.post(`/api/admin/moderation/listings/${brouillon.body.id}/decision`, { decision: 'approve' });
    expect(approuvee.status).toBe(200);
    expect(approuvee.body.status).toBe('published');
    // Une seconde décision est refusée
    expect((await moderateur.post(`/api/admin/moderation/listings/${brouillon.body.id}/decision`, { decision: 'reject', reason: 'Doublon' })).body.code).toBe('ALREADY_DECIDED');

    // 5. Visible dans la recherche publique et sur sa fiche, sans l'adresse privée
    const recherche = await visiteur.get('/api/immo/listings?city=Casablanca');
    expect(recherche.status).toBe(200);
    expect(recherche.body.total).toBe(1);
    expect(idsDe(recherche.body)).toEqual([brouillon.body.id]);
    expect(recherche.body.items[0].photo).toMatch(/-sm\.webp$/);
    const fiche = await visiteur.get(`/api/immo/listings/${brouillon.body.slug}`);
    expect(fiche.status).toBe(200);
    expect(fiche.body).toMatchObject({ id: brouillon.body.id, title: annonceImmo().title, city: 'Casablanca' });
    expect(fiche.body).not.toHaveProperty('addressPrivate');

    // 6. L'annonceur est prévenu
    const notifs = await owner.get('/api/notifications');
    expect(notifs.body.items.map((n: { type: string }) => n.type)).toContain('listing.published');
  });

  it('un refus doit être motivé : 400 sans motif, puis refus motivé transmis à l’annonceur', async () => {
    const owner = await proprietaire();
    const moderateur = await staffAgent('moderation@wisal.ma', 'moderator');
    const annonce = await brouillonSoumis(owner);

    const sansMotif = await moderateur.post(`/api/admin/moderation/listings/${annonce.id}/decision`, { decision: 'reject' });
    expect(sansMotif.status).toBe(400);
    expect(sansMotif.body.code).toBe('REASON_REQUIRED');
    const motifTropCourt = await moderateur.post(`/api/admin/moderation/listings/${annonce.id}/decision`, { decision: 'reject', reason: 'x' });
    expect(motifTropCourt.status).toBe(400);
    // L'annonce est toujours en attente
    const [enAttente] = await db.select({ status: listings.status }).from(listings).where(eq(listings.id, annonce.id));
    expect(enAttente?.status).toBe('pending_review');

    const motif = 'Les photos ne montrent pas le local proposé.';
    const refus = await moderateur.post(`/api/admin/moderation/listings/${annonce.id}/decision`, { decision: 'reject', reason: motif });
    expect(refus.status).toBe(200);
    expect(refus.body.status).toBe('rejected');
    const [row] = await db.select().from(listings).where(eq(listings.id, annonce.id));
    expect(row?.rejectionReason).toBe(motif);

    // Jamais visible publiquement (l'annonceur garde l'aperçu de sa fiche) ; il voit le refus et son motif
    const visiteur = await agent();
    expect((await visiteur.get('/api/immo/listings')).body.total).toBe(0);
    expect((await visiteur.get(`/api/immo/listings/${annonce.slug}`)).status).toBe(404);
    expect((await owner.a.get(`/api/immo/listings/${annonce.slug}`)).status).toBe(200);
    const notif = (await owner.get('/api/notifications')).body.items.find((n: { type: string }) => n.type === 'listing.rejected');
    expect(notif?.body).toBe(motif);
    const espace = await owner.get('/api/immo/my-listings');
    expect(espace.body.items.find((l: { id: string }) => l.id === annonce.id)?.status).toBe('rejected');
  });
});
