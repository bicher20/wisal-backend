import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { listings, users } from '../src/db/schema.js';
import { blockSchema } from '../src/modules/cms/cms.schema.js';
import { agent, registeredAgent, resetDb } from './helpers.js';

beforeEach(resetDb);

const day = 86_400_000;

describe('Refonte visuelle : compteurs de la grille des rubriques', () => {
  it('compte les annonces visibles (publiées, non expirées) par rubrique, cache partagé, sans données personnelles', async () => {
    await registeredAgent({ email: 'proprio@exemple.ma' });
    const [u] = await db.select().from(users).where(eq(users.email, 'proprio@exemple.ma'));
    const base = { transaction: 'location', category: 'local', description: 'Local adapté à un cabinet dentaire.', ownerId: u!.id, publishedAt: new Date(), city: 'Fès' };
    await db.insert(listings).values([
      { ...base, rubric: 'immo', title: 'Local 1', slug: 'l1', status: 'published', expiresAt: new Date(Date.now() + 30 * day) },
      { ...base, rubric: 'immo', title: 'Local 2', slug: 'l2', status: 'published', expiresAt: null },
      { ...base, rubric: 'immo', title: 'Brouillon', slug: 'l3', status: 'draft', expiresAt: new Date(Date.now() + 30 * day) },
      { ...base, rubric: 'immo', title: 'Expirée', slug: 'l4', status: 'published', expiresAt: new Date(Date.now() - day) },
      { ...base, rubric: 'career', transaction: 'cdi', category: 'assistant', title: 'Offre', slug: 'o1', status: 'published', expiresAt: new Date(Date.now() + day) },
    ]);
    const { a } = await agent();
    const r = await a.get('/api/seo/counts').expect(200);
    expect(r.headers['cache-control']).toContain('max-age=300');
    expect(r.body.counts.immo).toBe(2);
    expect(r.body.counts.career).toBe(1);
    expect(r.body.counts.transfer).toBe(0);
    // Toutes les valeurs sont des nombres (jamais de liste ni de donnée personnelle)
    for (const v of Object.values(r.body.counts)) expect(typeof v).toBe('number');
    expect(Object.keys(r.body.counts)).not.toContain('finance');
  });
});

describe('Refonte visuelle : nouveaux champs des blocs', () => {
  it('bandeau : raccourcis en pastilles (6 au plus, liens sûrs) ; bandeau d’action : image et ton ; « À la une »', () => {
    const hero = blockSchema.parse({ type: 'hero', title: 'Tout le dentaire', links: [{ label: 'Formations', href: '/academy' }] });
    expect(hero).toMatchObject({ links: [{ label: 'Formations', href: '/academy' }] });
    expect(blockSchema.safeParse({ type: 'hero', title: 'Tout le dentaire', links: [{ label: 'X', href: 'javascript:alert(1)' }] }).success).toBe(false);
    expect(blockSchema.safeParse({ type: 'hero', title: 'Tout le dentaire', links: Array.from({ length: 7 }, () => ({ label: 'Lien', href: '/immo' })) }).success).toBe(false);
    // Ancien bloc sans les nouveaux champs : toujours valide, valeurs par défaut
    expect(blockSchema.parse({ type: 'cta', title: 'Vous recrutez ?', ctaLabel: 'Publier', ctaHref: '/career' })).toMatchObject({ tone: 'soft' });
    expect(blockSchema.parse({ type: 'cta', title: 'Vous cédez ?', ctaLabel: 'Estimer', ctaHref: '/transfer/estimation', tone: 'navy', image: 'cms/cession' })).toMatchObject({ tone: 'navy', image: 'cms/cession' });
    expect(blockSchema.safeParse({ type: 'cta', title: 'Vous cédez ?', ctaLabel: 'Estimer', ctaHref: '/x', image: 'https://ailleurs.example/x.png' }).success).toBe(false);
    expect(blockSchema.parse({ type: 'listings', rubric: 'immo', featured: true, text: 'Relues par l’équipe' })).toMatchObject({ featured: true, limit: 6 });
    expect(blockSchema.parse({ type: 'listings', rubric: 'immo' })).toMatchObject({ featured: false });
    expect(blockSchema.parse({ type: 'rubric_grid', title: 'Par où commencer ?', text: '12 rubriques', items: [{ rubric: 'immo' }] })).toMatchObject({ text: '12 rubriques' });
  });
});
