import { readFile } from 'node:fs/promises';
import { beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { cmsPages, listings, users } from '../src/db/schema.js';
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
    // Même règle que la liste publique (27/12/2026) : sans date de fin, une annonce n'y est pas montrée non plus
    expect(r.body.counts.immo).toBe(1);
    expect((await a.get('/api/immo/listings')).body.total).toBe(1);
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

describe('Accueil par projet (0063)', () => {
  const blocsDe = async (fichier: string) => JSON.parse(/SET "blocks" = \$wisal\$(.*?)\$wisal\$/s.exec(await readFile(`drizzle/${fichier}.sql`, 'utf8'))![1]!) as unknown[];
  const migrer = async () => {
    for (const q of (await readFile('drizzle/0063_accueil_par_projet.sql', 'utf8')).split('--> statement-breakpoint')) await db.execute(sql.raw(q));
  };
  const accueil = async (blocks: unknown[]) => {
    await db.delete(cmsPages);
    await db.insert(cmsPages).values({ type: 'page', slug: 'accueil', locale: 'fr', title: 'Accueil', blocks, status: 'published' } as never);
    await migrer();
    return (await db.select().from(cmsPages))[0]!;
  };

  it('l’accueil livré est remplacé, chaque bloc reste modifiable dans l’admin ; un accueil retouché par l’équipe ne change pas', async () => {
    const [avant, apres] = [await blocsDe('0052_refonte_accueil'), await blocsDe('0063_accueil_par_projet')];
    for (const b of apres) expect(blockSchema.safeParse(b).success, JSON.stringify(b)).toBe(true);
    expect((await accueil(avant)).blocks).toEqual(apres);
    const retouche = [...avant.slice(0, -1), { type: 'cta', title: 'Texte de l’équipe', ctaLabel: 'Voir', ctaHref: '/transfer' }];
    expect((await accueil(retouche)).blocks).toEqual(retouche);
  });
});
