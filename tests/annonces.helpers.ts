import sharp from 'sharp';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { listings, users } from '../src/db/schema.js';
import { registeredAgent } from './helpers.js';

/** Aides des tests d'annonces (Immo, Cession, Emploi) : annonce insérée directement, sans passer par la modération. */
export const DAY = 24 * 3600_000;
export const jpeg = () => sharp({ create: { width: 900, height: 700, channels: 3, background: { r: 200, g: 200, b: 200 } } }).jpeg().toBuffer();

export async function account(email: string, over: Record<string, unknown> = {}) {
  const ag = await registeredAgent({ email, ...over });
  const [u] = await db.select().from(users).where(eq(users.email, email));
  const send = (method: 'patch' | 'delete', url: string, body?: object) => ag.a[method](url).set('X-CSRF-Token', ag.csrf).send(body ?? {});
  const photo = async (url: string) => ag.a.post(url).set('X-CSRF-Token', ag.csrf).attach('photos', await jpeg(), 'p.jpg');
  return { ...ag, id: u!.id, send, photo };
}

let n = 0;
export async function makeListing(ownerId: string, over: Partial<typeof listings.$inferInsert> = {}) {
  n += 1;
  const rubric = over.rubric ?? 'immo';
  const byRubric = { immo: { transaction: 'rent', category: 'medical_floor' }, transfer: { transaction: 'full_sale', category: 'general' }, career: { transaction: 'cdi', category: 'dentist' } } as Record<string, { transaction: string; category: string }>;
  const [l] = await db
    .insert(listings)
    .values({
      rubric,
      ...byRubric[rubric]!,
      status: 'published',
      title: `Annonce de test numéro ${n}`,
      slug: `annonce-de-test-${n}`,
      description: 'Description de test assez longue pour respecter les règles de saisie de toutes les rubriques du site Wisal.',
      city: 'Casablanca',
      price: 10_000,
      priceUnit: 'month',
      ownerId,
      publishedAt: new Date(),
      expiresAt: new Date(Date.now() + 30 * DAY),
      ...over,
    })
    .returning();
  return l!;
}

export const reload = async (id: string) => (await db.select().from(listings).where(eq(listings.id, id)))[0]!;
