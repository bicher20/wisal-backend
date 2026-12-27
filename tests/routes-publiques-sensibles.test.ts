import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { academyCourses, academySessions, campusEvents, candidateProfiles, cmsPages, equipCategories, inspirations, labProfiles, memberships, organizations, products, proProfiles, supplyProducts, supplyVariants, taxonomyTerms, users } from '../src/db/schema.js';
import { account, DAY, makeListing } from './annonces.helpers.js';
import { routes, type Route } from './contrat-essais.js';
import { contiennent, lireTout, type Lecteur, type Lecture } from './lecture-complete.js';
import { agent, resetDb, staffAgent } from './helpers.js';

/**
 * Aucune route publique ne donne un champ privé. Chaque rubrique a un contenu en ligne dont chaque champ privé porte une valeur reconnaissable,
 * et un contenu hors ligne. Toutes les routes GET ouvertes sans compte (lues dans le contrat, donc les nouvelles aussi) sont lues avec chaque
 * identifiant et chaque recherche : aucune de ces valeurs, ni aucun nom de champ sensible, ne doit apparaître.
 */
const PRIVE: Record<string, RegExp> = {
  'nom, e-mail ou téléphone d’un compte': /Nomprive|prive\.\w+@|6\s?99\s?88\s?77\s?66/i,
  'numéro professionnel': /NUMEROPRIVE/i,
  'adresse exacte ou position d’un local': /Adresseprivee|33\.58712|7\.63245|34\.01712|6\.83245/i,
  'motif d’un refus ou d’une cession': /Motifprive|"reason"/i,
  'structure d’une cession anonyme': /Cedantanonyme/i,
  'prix ou salaire masqué': /8[^0-9a-z]{0,8}765[^0-9a-z]{0,8}493|43[^0-9a-z]{0,8}219|43[^0-9a-z]{0,8}987/i,
  'prix de base, marge ou origine d’un produit': /7[^0-9a-z]{0,8}130[^0-9a-z]{0,8}001|1\.3719|Origineprivee/i,
  'lien réservé aux inscrits': /acces-prive/i,
  'téléphone d’un laboratoire non vérifié': /0522998877|5\s?22\s?99\s?88\s?77/i,
  'brouillon ou contenu hors ligne': /Horsligne/i,
  'candidat de la CVthèque': /Candidatprive/i,
};
/** Noms de champs qui n'ont rien à faire dans une réponse publique, quelle que soit leur valeur (vide compris). */
const CHAMP = /"(\w*(password|passwd|secret(?!ary)|pepper|totp|recovery|hash|storageKey|userAgent|ipAddress|refreshToken|accessToken|iban|cnie?)\w*|ip|email|ownerId|sellerId|requesterId|assigneeId|userId|\w+ById|ownerPrice|askingPrice|basePrice|coefficient|priceVisible|salaryVisible|addressPrivate|rejectionReason|viewsCount|contactsCount|professionalNumber|heldAt|draft)":/;
/** Champs de ce nom qui sont publics par nature : coordonnées de Wisal, réglage choisi par l'annonceur (vrai ou faux, jamais le montant). */
const ATTENDUS: Record<string, string[]> = {
  '/api/site/info': ['email'],
  '/api/career/jobs/{slug}': ['salaryVisible'],
  '/api/transfer/listings/{slug}': ['priceVisible'],
};

const publique = (r: Route) => r.acces.startsWith('public');
let scene: { ids: string[]; slugs: string[]; vendeur: Awaited<ReturnType<typeof account>> };
const lecteurs: [string, Lecteur][] = [];
const lues: Record<string, Lecture[]> = {};

const variantes = (r: Route) => {
  const oblige = r.requete.filter((q) => q.required).map((q) => `${q.name}=${q.schema.enum?.[0] ?? (q.schema.type === 'integer' || q.schema.type === 'number' ? 1 : /id$/i.test(q.name) ? scene.ids[0] : 'cabinet')}`);
  const libres = r.requete.some((q) => q.name === 'q') ? ['Horsligne', 'Nomprive', 'Cedantanonyme', 'Adresseprivee', 'Motifprive'].map((v) => [...oblige.filter((x) => !x.startsWith('q=')), `q=${v}`].join('&')) : [];
  return [oblige.join('&'), ...libres];
};

beforeAll(async () => {
  await resetDb();
  const vendeur = await account('prive.vendeur@example.ma', { firstName: 'Nomprive', lastName: 'Nomprive', phone: '06 99 88 77 66', organizationName: 'Cabinet Cedantanonyme' });
  const autre = await account('prive.structure@example.ma', { firstName: 'Nomprive', lastName: 'Nomprive', phone: '06 99 88 77 66', accountType: 'lab', organizationName: 'Structure publique' });
  const candidat = await account('prive.candidat@example.ma', { firstName: 'Nomprive', lastName: 'Nomprive', phone: '06 99 88 77 66', accountType: 'candidate', organizationName: undefined });
  await db.update(users).set({ professionalNumber: 'NUMEROPRIVE' });
  const orgDe = async (id: string) => (await db.select({ id: memberships.organizationId }).from(memberships).where(eq(memberships.userId, id)))[0]!.id;
  const [anonyme, structure] = [await orgDe(vendeur.id), await orgDe(autre.id)];
  await db.update(organizations).set({ rejectionReason: 'Motifprive' });

  // Signature des articles : publique, c'est celle de la rédaction
  const redaction = await staffAgent('redaction@wisal.ma', 'editor');
  const annonce = { addressPrivate: 'Adresseprivee 24', rejectionReason: 'Motifprive', lat: 33.587123, lng: -7.632456, viewsCount: 12 };
  const immo = await makeListing(vendeur.id, { ...annonce, title: 'Local en ligne' });
  const cession = await makeListing(vendeur.id, { ...annonce, lat: 34.017123, lng: -6.832456, rubric: 'transfer', title: 'Cabinet en ligne', organizationId: anonyme, price: 8_765_493, priceUnit: 'total', details: { priceVisible: false, reason: 'health', chairs: 2 } });
  const offre = await makeListing(autre.id, { ...annonce, rubric: 'career', title: 'Offre en ligne', organizationId: structure, price: 43_219, details: { salaryVisible: false, salaryMax: 43_987, salaryPeriod: 'month' } });
  const hors = [];
  for (const rubric of ['immo', 'transfer', 'career'] as const) for (const status of ['draft', 'pending_review', 'rejected', 'archived', 'expired'] as const) hors.push(await makeListing(vendeur.id, { rubric, status, title: `Horsligne ${rubric} ${status}`, slug: `horsligne-${rubric}-${status}` }));
  // En ligne mais échue : plus rien non plus
  hors.push(await makeListing(vendeur.id, { title: 'Horsligne échue', slug: 'horsligne-echue', expiresAt: new Date(Date.now() - DAY) }));

  const [cat] = await db.select({ id: equipCategories.id }).from(equipCategories).limit(1);
  await db.update(taxonomyTerms).set({ extra: { coefficient: 1.3719 } }).where(eq(taxonomyTerms.id, cat!.id));
  const produit = { categoryId: cat!.id, basePrice: 7_130_001, coefficient: 1.3719, externalId: 'Origineprivee', rejectionReason: 'Motifprive' };
  const [neuf, revente, sansPrix, retire] = await db.insert(products).values([
    { ...produit, slug: 'fauteuil-en-ligne', name: 'Fauteuil en ligne', status: 'published', priceMode: 'shown' },
    { ...produit, slug: 'revente-en-ligne', name: 'Revente en ligne', status: 'published', priceMode: 'quote', sellerType: 'practitioner', sellerId: vendeur.id },
    { ...produit, slug: 'devis-en-ligne', name: 'Produit sur devis', status: 'published', priceMode: 'quote' },
    { ...produit, slug: 'horsligne-produit', name: 'Horsligne produit', status: 'draft', priceMode: 'shown' },
  ] as (typeof products.$inferInsert)[]).returning();

  const cours = { summary: 'Résumé public.', description: 'Description publique.', theme: 'implantologie', createdById: vendeur.id, organizationId: structure, rejectionReason: 'Motifprive', elearningUrl: 'https://exemple.ma/acces-prive' };
  const [presentiel, enLigne, coursRetire] = await db.insert(academyCourses).values([
    { ...cours, slug: 'cours-en-ligne', title: 'Cours publié', format: 'live_online', status: 'published', publishedAt: new Date() },
    { ...cours, slug: 'elearning-en-ligne', title: 'E-learning publié', format: 'elearning', elearningPrice: 900, status: 'published', publishedAt: new Date() },
    { ...cours, slug: 'horsligne-cours', title: 'Horsligne cours', format: 'in_person', status: 'pending_review' },
  ] as (typeof academyCourses.$inferInsert)[]).returning();
  const [session] = await db.insert(academySessions).values({ courseId: presentiel!.id, startsAt: new Date(Date.now() + 10 * DAY), endsAt: new Date(Date.now() + 11 * DAY), onlineUrl: 'https://exemple.ma/acces-prive', capacity: 5, price: 0 } as typeof academySessions.$inferInsert).returning();

  await db.insert(labProfiles).values({ organizationId: structure, slug: 'labo-en-ligne', description: 'Prothèse dentaire.', workTypes: ['couronne'], materials: ['zircone'], phone: '0522998877', published: true } as typeof labProfiles.$inferInsert);
  const [fiche] = await db.insert(proProfiles).values([
    { organizationId: structure, slug: 'pro-en-ligne', rubrics: ['design'], headline: 'Atelier en ligne', status: 'published', publishedAt: new Date(), rejectionReason: 'Motifprive' },
    { organizationId: anonyme, slug: 'horsligne-pro', rubrics: ['build'], headline: 'Horsligne pro', status: 'suspended', rejectionReason: 'Motifprive' },
  ] as (typeof proProfiles.$inferInsert)[]).returning();
  const [idee] = await db.insert(inspirations).values([
    { slug: 'idee-en-ligne', rubric: 'design', title: 'Idée en ligne', profileId: fiche!.id, status: 'published', publishedAt: new Date(), createdById: vendeur.id },
    { slug: 'horsligne-idee', rubric: 'design', title: 'Horsligne idée', status: 'draft' },
  ] as (typeof inspirations.$inferInsert)[]).returning();
  const evenement = { kind: 'fair', description: 'Rencontre publique.', city: 'Rabat', startsAt: new Date(Date.now() + 10 * DAY), createdById: vendeur.id };
  await db.insert(campusEvents).values([{ ...evenement, slug: 'forum-en-ligne', title: 'Forum', status: 'published' }, { ...evenement, slug: 'horsligne-forum', title: 'Horsligne forum', status: 'draft' }] as (typeof campusEvents.$inferInsert)[]);
  const page = { authorId: redaction.id, updatedById: vendeur.id, publishedAt: new Date() };
  await db.insert(cmsPages).values((['page', 'article', 'guide', 'faq'] as const).flatMap((type) => [
    { ...page, type, slug: `${type}-en-ligne`, title: `${type} en ligne`, status: 'published', draft: { title: 'Horsligne brouillon', blocks: [] } },
    { ...page, type, slug: `horsligne-${type}`, title: `Horsligne ${type}`, status: 'draft' },
    { ...page, type, slug: `horsligne-programme-${type}`, title: `Horsligne programmé ${type}`, status: 'scheduled', publishAt: new Date(Date.now() + DAY) },
  ]) as (typeof cmsPages.$inferInsert)[]);
  const [gants, gantsRetires] = await db.insert(supplyProducts).values([{ name: 'Gants', slug: 'gants-en-ligne', description: '', status: 'active' }, { name: 'Horsligne gants', slug: 'horsligne-gants', description: '', status: 'draft' }] as (typeof supplyProducts.$inferInsert)[]).returning();
  await db.insert(supplyVariants).values([{ productId: gants!.id, sku: 'G-1', label: 'M', priceCents: 8000, stock: 5 }, { productId: gantsRetires!.id, sku: 'G-2', label: 'Horsligne', priceCents: 8000, stock: 5 }] as (typeof supplyVariants.$inferInsert)[]);
  await db.insert(candidateProfiles).values({ userId: candidat.id, headline: 'Candidatprive', profession: 'dentist', experienceLevel: 'experienced', yearsExperience: 5, city: 'Rabat', visibility: 'searchable' } as typeof candidateProfiles.$inferInsert);

  const pages = await db.select({ slug: cmsPages.slug }).from(cmsPages);
  scene = {
    vendeur,
    ids: [immo.id, cession.id, offre.id, hors[0]!.id, neuf!.id, revente!.id, sansPrix!.id, retire!.id, presentiel!.id, enLigne!.id, coursRetire!.id, session!.id, fiche!.id, idee!.id, structure, vendeur.id, candidat.id, randomUUID()],
    slugs: [immo.slug, cession.slug, offre.slug, ...hors.map((h) => h.slug), 'fauteuil-en-ligne', 'revente-en-ligne', 'devis-en-ligne', 'horsligne-produit', 'cours-en-ligne', 'elearning-en-ligne', 'horsligne-cours', 'labo-en-ligne', 'pro-en-ligne', 'horsligne-pro', 'idee-en-ligne', 'horsligne-idee', 'forum-en-ligne', 'horsligne-forum', 'gants-en-ligne', 'horsligne-gants', ...pages.map((p) => p.slug).filter((s) => /en-ligne|horsligne/.test(s))],
  };
  lecteurs.push(['visiteur', await agent()], ['client', await account('client@example.ma', { firstName: 'Lecteur', lastName: 'Lecteur', phone: '06 11 11 11 11', organizationName: 'Cabinet du lecteur' })]);
  for (const [nom, p] of lecteurs) lues[nom] = await lireTout(p, { ...scene, filtre: publique, variantes, autres: { type: ['page', 'article', 'guide', 'faq'] } });
}, 300_000);

describe('routes ouvertes sans compte', () => {
  it('chaque rubrique a bien été lue avec du contenu en ligne', () => {
    expect(routes.filter((r) => r.methode === 'get' && publique(r)).length).toBeGreaterThan(70);
    for (const nom of ['visiteur', 'client']) {
      const ok = new Set(lues[nom]!.filter((l) => l.statut === 200).map((l) => l.route));
      for (const fiche of ['/api/immo/listings/{slug}', '/api/transfer/listings/{slug}', '/api/career/jobs/{slug}', '/api/equip/products/{slug}', '/api/academy/courses/{slug}', '/api/lab/labs/{slug}', '/api/pros/{slug}', '/api/inspirations/{slug}', '/api/campus/events/{slug}', '/api/supply/products/{slug}', '/api/cms/pages/{type}/{slug}', '/api/seo/sitemap/{section}', '/api/search/suggest']) expect([...ok], fiche).toContain(fiche);
      expect(lues[nom]!.filter((l) => l.statut >= 500 && !/geo/.test(l.route)).map((l) => l.url)).toEqual([]);
    }
  });

  it.each(Object.keys(PRIVE))('jamais : %s', (quoi) => {
    for (const nom of ['visiteur', 'client']) {
      // Le terme cherché peut être répété dans la réponse : seuls les autres textes comptent
      const vues = lues[nom]!.map((l) => ({ ...l, texte: l.texte.replaceAll(new RegExp(`"(q|query|term)":"[^"]*"`, 'g'), '') }));
      expect(contiennent(vues, PRIVE[quoi]!), nom).toEqual([]);
    }
  });

  it('aucun nom de champ sensible', () => {
    const vus = lues.visiteur!.concat(lues.client!).filter((l) => l.statut === 200).flatMap((l) => [...l.texte.matchAll(new RegExp(CHAMP, 'g'))].map((m) => [l.route, m[1]!] as const));
    const enTrop = [...new Set(vus.filter(([r, c]) => !ATTENDUS[r]?.includes(c)).map(([r, c]) => `${r} : ${c}`))].sort();
    expect(enTrop).toEqual([]);
  });

  it('une recherche sur un champ privé ne trouve rien : ni résultat, ni total', () => {
    const totaux = lues.visiteur!.filter((l) => l.statut === 200 && /[?&]q=[A-Z]/.test(l.url)).flatMap((l) => {
      const { total, items } = JSON.parse(l.texte) as { total?: number; items?: unknown[] };
      return total || items?.length ? [l.url] : [];
    });
    expect(totaux).toEqual([]);
  });
});

it('réponse mise en cache public : la même pour tout le monde, propriétaire et équipe compris', async () => {
  const boss = await staffAgent('sara@wisal.ma', 'super_admin');
  const publiques = new Set(lues.visiteur!.filter((l) => /public/.test(l.cache)).map((l) => l.route));
  expect(publiques.size).toBeGreaterThan(15);
  const reference = new Map(lues.visiteur!.map((l) => [l.url, l.texte]));
  const net = (t: string) => t.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, (d) => (Math.abs(Date.parse(d) - Date.now()) < 600_000 ? 'MAINTENANT' : d));
  for (const [nom, p] of [['propriétaire', scene.vendeur], ['équipe', boss]] as [string, Lecteur][]) {
    const siennes = await lireTout(p, { ...scene, filtre: (r) => publiques.has(r.chemin), variantes, autres: { type: ['page', 'article', 'guide', 'faq'] } });
    expect([...new Set(siennes.filter((l) => net(l.texte) !== net(reference.get(l.url)!)).map((l) => l.route))], nom).toEqual([]);
  }
  // Inverse : une fiche qui donne plus à son propriétaire ne doit jamais être gardée par un cache partagé
  for (const chemin of [`/api/transfer/listings/${scene.slugs[1]}`, `/api/immo/listings/${scene.slugs[0]}`, `/api/career/jobs/${scene.slugs[2]}`]) expect((await scene.vendeur.get(chemin)).headers['cache-control'], chemin).toMatch(/private|no-store/);
});
