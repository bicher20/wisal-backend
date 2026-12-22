/**
 * Données et étapes communes aux tests de parcours métier (tests/parcours/*.test.ts).
 *
 * Les parcours enchaînent les vraies routes HTTP, dans l'ordre où le site public puis l'admin les appellent,
 * sur la même base et le même OpenFGA que les tests d'API (helpers de tests/helpers.ts).
 * Les données sont inventées (règle AGENTS.md).
 */
import { rm } from 'node:fs/promises';
import sharp from 'sharp';
import { expect } from 'vitest';
import { registeredAgent, staffAgent } from '../helpers.js';

export type Agent = Awaited<ReturnType<typeof registeredAgent>>;
export type Staff = Awaited<ReturnType<typeof staffAgent>>;

/** Photo JPEG valide (taille minimale acceptée par l'upload). */
export const photoJpeg = () => sharp({ create: { width: 1200, height: 800, channels: 3, background: { r: 200, g: 190, b: 170 } } }).jpeg().toBuffer();

/** Les photos sont écrites dans ./storage-test (voir setup-env) : à supprimer en fin de fichier. */
export const nettoyerStockage = () => rm('./storage-test', { recursive: true, force: true });

/** Annonce Immo telle que la saisit un annonceur dans le formulaire du site. */
export const annonceImmo = (over: Record<string, unknown> = {}) => ({
  transaction: 'rent',
  category: 'medical_floor',
  title: 'Plateau médical de 140 m² pour cabinet dentaire',
  description: 'Plateau traversant au 3e étage avec ascenseur, arrivées d’eau pour trois fauteuils, à deux pas du tramway.',
  city: 'Casablanca',
  district: 'Maârif',
  addressPrivate: '24 rue des Exemples',
  lat: 33.58712,
  lng: -7.63241,
  locationConfirmed: true,
  price: 21000,
  priceUnit: 'month',
  surfaceM2: 140,
  details: { floor: 3, elevator: true, roomsPossible: 3, waterAndDrainage: true, parking: false },
  ...over,
});

/** Un annonceur crée un brouillon, ajoute une photo et le soumet à la modération. */
export async function brouillonSoumis(owner: Agent, over: Record<string, unknown> = {}) {
  const created = await owner.post('/api/immo/my-listings', annonceImmo(over));
  expect(created.status).toBe(201);
  expect(created.body.status).toBe('draft');
  const photo = await owner.a.post(`/api/immo/my-listings/${created.body.id}/photos`).set('X-CSRF-Token', owner.csrf).attach('photos', await photoJpeg(), 'facade.jpg');
  expect(photo.status).toBe(201);
  const submitted = await owner.post(`/api/immo/my-listings/${created.body.id}/submit`);
  expect(submitted.status).toBe(200);
  expect(submitted.body.status).toBe('pending_review');
  return { id: created.body.id as string, slug: created.body.slug as string, title: annonceImmo(over).title as string };
}

/** Annonce Immo publiée : propriétaire inscrit, brouillon soumis, approuvé par un modérateur. */
export async function annonceImmoPubliee(over: Record<string, unknown> = {}) {
  const owner = await registeredAgent({ accountType: 'owner', organizationName: undefined, email: 'proprietaire@example.ma' });
  const moderateur = await staffAgent('moderation@wisal.ma', 'moderator');
  const annonce = await brouillonSoumis(owner, over);
  const decision = await moderateur.post(`/api/admin/moderation/listings/${annonce.id}/decision`, { decision: 'approve' });
  expect(decision.status).toBe(200);
  expect(decision.body.status).toBe('published');
  return { owner, moderateur, annonce };
}

/** Coordonnées d'un visiteur sans compte (formulaire de contact du site). */
export const visiteurSansCompte = (over: Record<string, unknown> = {}) => ({
  name: 'Houda Berrada',
  email: 'Houda.Berrada@Example.ma',
  phone: '06 61 45 78 90',
  ...over,
});

type Evenement = { type: string; actorId: string | null; body: string | null; meta: Record<string, unknown> | null };
/** Types des événements d'un lead, dans l'ordre renvoyé par le CRM. */
export const typesEvenements = (events: Evenement[]) => events.map((e) => e.type);
