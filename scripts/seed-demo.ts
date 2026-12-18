/**
 * Données de démonstration (développement uniquement) : annonces réalistes mais inventées,
 * photos générées (aucune photo d'un autre site). Refusé en production.
 *   npm run seed:demo
 */
import sharp from 'sharp';
import { eq } from 'drizzle-orm';
import { env } from '../src/config/env.js';
import { db, pool } from '../src/db/client.js';
import { listings, organizations, users } from '../src/db/schema.js';
import { hashPassword } from '../src/modules/auth/password.js';
import { addPhotos, createListing } from '../src/modules/listings/listings.service.js';
import { generateReferralCode } from '../src/shared/utils/crypto.js';

if (env.NODE_ENV === 'production') {
  process.stderr.write('Interdit en production.\n');
  process.exit(1);
}

async function photo(seed: number): Promise<Buffer> {
  const walls = ['#ECE7DF', '#E6EAEE', '#EFE9E4', '#E4E8E1'][seed % 4];
  const floor = ['#C9B8A3', '#B9C0C7', '#D6CBBE', '#BFB6A8'][seed % 4];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900">
    <rect width="1200" height="900" fill="${walls}"/>
    <polygon points="0,640 1200,640 1200,900 0,900" fill="${floor}"/>
    <rect x="${120 + (seed % 3) * 60}" y="140" width="360" height="300" fill="#F7F9FB" stroke="#FFFFFF" stroke-width="18"/>
    <line x1="${300 + (seed % 3) * 60}" y1="140" x2="${300 + (seed % 3) * 60}" y2="440" stroke="#FFFFFF" stroke-width="10"/>
    <rect x="760" y="250" width="12" height="390" fill="#D4D4D8"/>
    <rect x="700" y="230" width="130" height="24" rx="12" fill="#F4F4F5"/>
    <rect x="620" y="560" width="420" height="40" rx="20" fill="#FFFFFF"/>
    <rect x="980" y="430" width="60" height="150" rx="24" fill="#FFFFFF"/>
    <rect x="800" y="600" width="40" height="60" fill="#A1A1AA"/>
    <rect x="80" y="520" width="200" height="120" rx="8" fill="#FAFAFA"/>
  </svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toBuffer();
}

const base = { passwordHash: await hashPassword('Demo2026demo'), status: 'active' as const, emailVerifiedAt: new Date() };
async function user(email: string, first: string, last: string, accountType: 'owner' | 'agency' | 'practitioner') {
  const [existing] = await db.select().from(users).where(eq(users.email, email));
  if (existing) return existing;
  const [u] = await db.insert(users).values({ ...base, email, firstName: first, lastName: last, phone: '+212600000000', accountType, referralCode: generateReferralCode() }).returning();
  return u!;
}

const owner = await user('proprietaire.demo@wisal.test', 'Karim', 'Tazi', 'owner');
const agencyUser = await user('agence.demo@wisal.test', 'Salma', 'Berrada', 'agency');
let [agency] = await db.select().from(organizations).where(eq(organizations.name, 'Atlas Immobilier Pro'));
if (!agency) {
  [agency] = await db.insert(organizations).values({ type: 'agency', name: 'Atlas Immobilier Pro', city: 'Casablanca', verificationStatus: 'approved', verifiedAt: new Date() }).returning();
  const { memberships } = await import('../src/db/schema.js');
  await db.insert(memberships).values({ userId: agencyUser.id, organizationId: agency!.id, role: 'owner' });
}

const demo = [
  { by: agencyUser, t: 'rent', c: 'medical_floor', title: 'Plateau médical de 120 m² avec trois salles possibles', city: 'Casablanca', district: 'Maârif', lat: 33.5862, lng: -7.6329, price: 18000, unit: 'month', m2: 120, d: { floor: 2, elevator: true, roomsPossible: 3, waterAndDrainage: true, parking: true } },
  { by: agencyUser, t: 'sale', c: 'equipped_cabinet', title: 'Cabinet dentaire équipé, deux fauteuils, clé en main', city: 'Casablanca', district: 'Gauthier', lat: 33.5917, lng: -7.6274, price: 2450000, unit: 'total', m2: 95, d: { floor: 0, streetVisibility: true, roomsPossible: 2 } },
  { by: owner, t: 'rent', c: 'bare_premises', title: 'Local nu de 70 m² proche du tramway, idéal cabinet', city: 'Casablanca', district: 'Hay Hassani', lat: 33.5651, lng: -7.6617, price: 9500, unit: 'month', m2: 70, d: { floor: 1, parking: true, waterAndDrainage: true } },
  { by: owner, t: 'part_time', c: 'medical_center_unit', title: 'Partage de cabinet : deux jours par semaine dans un centre médical', city: 'Casablanca', district: 'Racine', lat: 33.5893, lng: -7.6434, price: 3200, unit: 'month', m2: 110, d: { elevator: true, slotsAvailable: ['Lundi', 'Jeudi'] } },
  { by: agencyUser, t: 'rent', c: 'professional_apartment', title: 'Appartement à usage professionnel de 140 m² à Agdal', city: 'Rabat', district: 'Agdal', lat: 34.0006, lng: -6.8485, price: 16000, unit: 'month', m2: 140, d: { floor: 3, elevator: true, professionalUseAllowed: true } },
  { by: owner, t: 'lease_transfer', c: 'bare_premises', title: 'Cession de droit au bail, local commercial de 85 m² à Hay Riad', city: 'Rabat', district: 'Hay Riad', lat: 33.9591, lng: -6.8705, price: 350000, unit: 'total', m2: 85, d: { floor: 0, streetVisibility: true } },
  { by: agencyUser, t: 'sale', c: 'villa', title: 'Villa à usage professionnel de 260 m², quartier Guéliz', city: 'Marrakech', district: 'Guéliz', lat: 31.6369, lng: -8.0127, price: 6200000, unit: 'total', m2: 260, d: { parking: true, roomsPossible: 5 } },
  { by: owner, t: 'rent', c: 'medical_floor', title: 'Plateau de 100 m² dans un immeuble médical neuf', city: 'Tanger', district: 'Malabata', lat: 35.7782, lng: -5.7856, price: 12000, unit: 'month', m2: 100, d: { elevator: true, accessibility: true, airConditioning: true } },
];

const existing = await db.select({ id: listings.id }).from(listings);
if (existing.length === 0) {
  for (const [i, x] of demo.entries()) {
    const l = await createListing(db, 'immo', x.by.id, {
      transaction: x.t, category: x.c, title: x.title, city: x.city, district: x.district, lat: x.lat, lng: x.lng, locationConfirmed: true, price: x.price, priceUnit: x.unit, surfaceM2: x.m2,
      description: `${x.title}. Bien présenté par ${x.by === agencyUser ? 'une agence vérifiée' : 'son propriétaire'}. Arrivées d’eau et évacuations à vérifier lors de la visite. Contact et visite organisés par l’équipe Wisal.`,
      details: { dentalSuitable: true, ...x.d },
    });
    await addPhotos(db, l, [await photo(i), await photo(i + 1), await photo(i + 2)]);
    await db.update(listings).set({ status: 'published', publishedAt: new Date(Date.now() - i * 3600_000), expiresAt: new Date(Date.now() + 60 * 24 * 3600_000), featuredUntil: i === 0 ? new Date(Date.now() + 7 * 24 * 3600_000) : null }).where(eq(listings.id, l.id));
  }
}
process.stdout.write(`Démo prête : ${demo.length} annonces Immo.\n`);
await pool.end();
