import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { searchListings } from '../src/modules/listings/listings.service.js';
import { suggest } from '../src/modules/search/search.service.js';
import { registeredAgent, resetDb } from './helpers.js';
import { pageDeReference, SAISIES, suggestionsDeReference } from './recherche.reference.js';

/** Recherche accélérée (lot PERF) : mêmes annonces, même ordre et mêmes nombres que la requête simple d'avant. */
beforeAll(async () => {
  await resetDb();
  await registeredAgent({ email: 'proprio@example.ma' });
  // 900 annonces, avec beaucoup d'égalités de texte et de date : l'ordre des ex aequo compte aussi
  await db.execute(sql`
    insert into listings (id, rubric, transaction, category, status, title, slug, description, city, district, owner_id, published_at, expires_at)
    select md5('equivalence' || i)::uuid, (array['immo','immo','transfer','career'])[1 + i % 4]::rubric, 'rent', 'villa', (case when i % 11 = 0 then 'draft' else 'published' end)::listing_status,
      (array['Cabinet dentaire équipé à louer', 'Plateau médical de ' || (90 + i % 5) || ' m²', 'Local nu, idéal (cabinet)', 'Cabinet équipé, bon état', 'Équipé-cabinet au calme', 'Cabinets équipés', 'Medica : maison de santé', 'Villa œuvre d’art', 'Casa Nova'])[1 + i % 9],
      'equivalence-' || i,
      repeat((array['Deux fauteuils, arrivées d’eau. ', 'Ancien cabinet équipé avec ascenseur. ', 'Plateau médical lumineux. '])[1 + i % 3], 1 + i % 4),
      (array['Casablanca', 'CASABLANCA', 'Rabat', 'Fès', 'Marrakech', 'casablanca'])[1 + i % 6], (array['Maârif', 'Guéliz', 'Agdal', null])[1 + i % 4], (select id from users limit 1),
      date_trunc('day', now()) - make_interval(days => i % 13), case when i % 17 = 0 then now() - interval '1 day' else now() + interval '30 days' end
    from generate_series(1, 900) i`);
  await db.execute(sql`analyze listings`);
});

describe('recherche accélérée, comparée à la requête simple', () => {
  it('pertinence : mêmes pages et même total', async () => {
    let trouvees = 0;
    for (const rubric of ['immo', 'transfer', 'career'] as const)
      for (const q of SAISIES)
        for (const [page, perPage, city] of (rubric === 'immo' ? [[1, 24], [2, 7], [40, 24], [1, 10, 'casablanca']] : [[1, 10]]) as [number, number, string?][]) {
          const attendu = await pageDeReference(db, rubric, q, page, perPage, city);
          const obtenu = await searchListings(db, rubric, { q, page, perPage, city, sort: 'relevance' }, { withFeatured: false });
          expect({ ids: obtenu.items.map((i) => i.id), total: obtenu.total }, `${rubric} « ${q} » page ${page}`).toEqual(attendu);
          trouvees += attendu.ids.length;
        }
    expect(trouvees).toBeGreaterThan(1000);
  }, 180_000);

  it('suggestions : mêmes titres et mêmes villes, seuil de proximité rétabli', async () => {
    let trouvees = 0;
    for (const rubric of ['immo', 'transfer', undefined] as const)
      for (const q of SAISIES.filter((s) => s.length > 1))
        for (const limit of rubric ? [6] : [1, 10]) {
          const attendu = await suggestionsDeReference(db, q, rubric ? [rubric] : ['immo', 'transfer'], limit);
          expect(await suggest(db, { q, rubric, limit }), `${rubric} « ${q} » ${limit}`).toEqual(attendu);
          trouvees += attendu.items.length;
        }
    expect(trouvees).toBeGreaterThan(500);
    const { rows } = await db.execute(sql`select current_setting('pg_trgm.word_similarity_threshold')::float as s`);
    expect(rows[0]!.s).toBe(0.6);
  }, 180_000);
});
