import { randomInt } from 'node:crypto';
import type { Readable } from 'node:stream';
import { and, asc, count, desc, eq, gte, inArray, ne, sql } from 'drizzle-orm';
import { fileTypeFromBuffer } from 'file-type';
import sharp, { type Metadata, type Stats } from 'sharp';
import { env } from '../../config/env.js';
import type { Db, DbOrTx } from '../../db/client.js';
import { visuelGenerations, visuelVariantes } from '../../db/schema.js';
import { storage } from '../../shared/storage/storage.js';
import { AppError } from '../../shared/utils/AppError.js';
import { logger } from '../../shared/utils/logger.js';
import { fmt } from '../../shared/utils/message.js';
import { audit } from '../audit/audit.service.js';
import { uploadAsset } from '../mediatheque/mediatheque.service.js';
import { getSetting } from '../settings/settings.service.js';
import { processImage } from '../uploads/images.js';
import { facticeInterdit, fournisseur } from './fournisseurs.js';
import { construirePrompt, MODELES_PROMPT, modelePrompt, NEGATIF_COMMUN, termeInterdit } from './modeles.js';
import { ErreurFournisseur, FORMATS, RATIOS, type FormatVisuel, type FournisseurId, type ImageGenerationProvider } from './provider.js';
import { planifierGeneration } from './visuels.jobs.js';

type Generation = typeof visuelGenerations.$inferSelect;
type Variante = typeof visuelVariantes.$inferSelect;
export type StatutVisuel = Generation['statut'];

/** Nombre d'essais d'appel au fournisseur, chacun borné par VISUELS_DELAI_MS. */
export const ESSAIS = 2;
export const VARIANTES_MAX = 4;
/** Taille maximale d'une image reçue du fournisseur (avant réencodage). */
const OCTETS_MAX = 20 * 1024 * 1024;
/** Écart-type moyen des canaux en dessous duquel l'image est jugée vide (aplat uniforme, image noire). */
const ECART_TYPE_MIN = 4;

/** Zone privée du stockage : jamais servie au public avant validation. */
const cleBrouillon = (generationId: string, numero: number) => `visuels/brouillons/${generationId}/${numero}.webp`;

// ------------------------------------------------------------------ Vues

function vue(g: Generation, variantes: Variante[]) {
  return {
    id: g.id,
    demandeurId: g.demandeurId,
    fournisseur: g.fournisseur,
    modele: g.modele,
    modelePrompt: g.modelePrompt,
    prompt: g.promptFinal,
    parametres: g.parametres,
    format: g.format,
    nbVariantes: g.nbVariantes,
    statut: g.statut,
    motif: g.motif,
    coutEstime: g.coutEstime,
    mediaAssetId: g.mediaAssetId,
    varianteValidee: g.varianteValidee,
    createdAt: g.createdAt,
    updatedAt: g.updatedAt,
    variantes: variantes
      .sort((a, b) => a.numero - b.numero)
      .map((v) => ({ numero: v.numero, largeur: v.largeur, hauteur: v.hauteur, octets: v.octets, apercu: `/api/admin/visuels/${g.id}/variantes/${v.numero}/apercu` })),
  };
}
export type VueGeneration = ReturnType<typeof vue>;

async function getGeneration(db: DbOrTx, id: string): Promise<Generation> {
  const [g] = await db.select().from(visuelGenerations).where(eq(visuelGenerations.id, id));
  if (!g) throw AppError.notFound('Génération introuvable.');
  return g;
}

async function variantesDe(db: DbOrTx, ids: string[]): Promise<Variante[]> {
  if (!ids.length) return [];
  return db.select().from(visuelVariantes).where(inArray(visuelVariantes.generationId, ids)).orderBy(asc(visuelVariantes.numero));
}

export async function lireGeneration(db: DbOrTx, id: string): Promise<VueGeneration> {
  const g = await getGeneration(db, id);
  return vue(g, await variantesDe(db, [g.id]));
}

export async function listerGenerations(db: DbOrTx, f: { statut?: StatutVisuel | undefined; page: number; perPage: number }) {
  const where = f.statut ? eq(visuelGenerations.statut, f.statut) : undefined;
  const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(visuelGenerations).where(where);
  const rows = await db.select().from(visuelGenerations).where(where).orderBy(desc(visuelGenerations.createdAt)).limit(f.perPage).offset((f.page - 1) * f.perPage);
  const vs = await variantesDe(db, rows.map((r) => r.id));
  return { total: n, items: rows.map((r) => vue(r, vs.filter((v) => v.generationId === r.id))) };
}

// ------------------------------------------------------------------ Budget et catalogue

const debutDuMois = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

/** Budget du mois civil (UTC) : somme des coûts estimés des générations du mois, sauf celles en échec (aucune image produite). */
export async function budgetDuMois(db: DbOrTx, now = new Date()) {
  const b = await getSetting(db, 'visuels.budget');
  const [r] = await db
    .select({ total: sql<number>`coalesce(sum(${visuelGenerations.coutEstime}), 0)::float8` })
    .from(visuelGenerations)
    .where(and(gte(visuelGenerations.createdAt, debutDuMois(now)), ne(visuelGenerations.statut, 'echec')));
  const consomme = Math.round((r?.total ?? 0) * 10_000) / 10_000;
  return { plafond: b.plafondMensuel, devise: b.devise, consomme, restant: Math.max(0, Math.round((b.plafondMensuel - consomme) * 10_000) / 10_000), mois: debutDuMois(now).toISOString().slice(0, 7) };
}

export async function catalogue(db: DbOrTx) {
  const p = fournisseur(env.VISUELS_FOURNISSEUR);
  return {
    modeles: MODELES_PROMPT.map((m) => ({ id: m.id, version: m.version, libelle: m.libelle, usage: m.usage })),
    formats: FORMATS,
    variantesMax: VARIANTES_MAX,
    fournisseur: p.id,
    disponible: p.indisponible() === null,
    budget: await budgetDuMois(db),
  };
}

// ------------------------------------------------------------------ Lancement

export type DemandeVisuel = { modele: string; format: FormatVisuel; variantes: number; precisions?: string | undefined };

/**
 * Lance une génération : garde-fous (fournisseur configuré, termes interdits, budget du mois) puis mise en file.
 * Le contrôle du budget et l'insertion se font sous un verrou transactionnel : deux demandes simultanées ne dépassent pas le plafond.
 */
export async function lancerGeneration(db: Db, actorId: string, d: DemandeVisuel, ip?: string): Promise<VueGeneration> {
  const p = fournisseur(env.VISUELS_FOURNISSEUR);
  if (p.indisponible()) throw new AppError(503, 'VISUELS_FOURNISSEUR_INDISPONIBLE', 'Le fournisseur d’images n’est pas configuré sur ce serveur.');
  const m = modelePrompt(d.modele);
  if (!m) throw AppError.badRequest('VISUELS_MODELE_INCONNU', 'Modèle de prompt inconnu.');
  const prompt = construirePrompt(m, d.precisions);
  const termes = await getSetting(db, 'visuels.termesInterdits');
  const interdit = termeInterdit(d.precisions ?? '', termes) ?? termeInterdit(prompt, termes);
  if (interdit) throw AppError.badRequest('VISUELS_TERME_INTERDIT', fmt('Terme interdit dans la demande : « {terme} ». Une image générée n’illustre jamais un patient, un avant/après, une marque ou un logo.', { terme: interdit }));

  const g = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('visuels.budget'))`);
    const reglage = await getSetting(tx, 'visuels.budget');
    const unitaire = reglage.coutParImage[p.id];
    if (unitaire === null) throw AppError.conflict('VISUELS_COUT_NON_CONFIGURE', 'Coût par image du fournisseur non renseigné : saisissez-le dans les réglages (visuels.budget) avant de générer.');
    const cout = Math.round(unitaire * d.variantes * 10_000) / 10_000;
    const budget = await budgetDuMois(tx);
    if (budget.consomme + cout > budget.plafond) {
      throw AppError.conflict('VISUELS_BUDGET_EPUISE', fmt('Budget mensuel de génération atteint ({consomme} sur {plafond} {devise}).', { consomme: budget.consomme, plafond: budget.plafond, devise: budget.devise }));
    }
    const taille = p.taille(d.format);
    const [row] = await tx
      .insert(visuelGenerations)
      .values({
        demandeurId: actorId,
        fournisseur: p.id,
        modelePrompt: `${m.id}@${m.version}`,
        promptFinal: prompt,
        parametres: { negatif: NEGATIF_COMMUN, graine: randomInt(1, 2 ** 31 - 1), largeur: taille.largeur, hauteur: taille.hauteur },
        format: d.format,
        nbVariantes: d.variantes,
        coutEstime: cout,
      })
      .returning();
    await audit(tx, { actorId, action: 'visuels.generation', targetType: 'visuel', targetId: row!.id, meta: { fournisseur: p.id, modelePrompt: row!.modelePrompt, format: d.format, variantes: d.variantes, coutEstime: cout }, ip });
    return row!;
  });
  await planifierGeneration(g.id);
  return vue(g, []);
}

// ------------------------------------------------------------------ Exécution (worker)

/** Contrôles automatiques d'une image reçue, puis recadrage au format exact (PNG sans perte avant le réencodage de la médiathèque). */
export async function controlerImage(buffer: Buffer, format: FormatVisuel, p: Pick<ImageGenerationProvider, 'taille' | 'tailleExacte'>): Promise<Buffer> {
  if (!buffer.length) throw new ErreurFournisseur('Image vide reçue.');
  if (buffer.length > OCTETS_MAX) throw new ErreurFournisseur('Image reçue trop lourde.');
  const type = await fileTypeFromBuffer(buffer);
  if (!type || !['image/png', 'image/jpeg', 'image/webp'].includes(type.mime)) throw new ErreurFournisseur('Fichier reçu qui n’est pas une image PNG, JPEG ou WebP.');
  let meta: Metadata;
  let stats: Stats;
  try {
    meta = await sharp(buffer, { failOn: 'error', limitInputPixels: 40_000_000 }).metadata();
    stats = await sharp(buffer, { failOn: 'error', limitInputPixels: 40_000_000 }).stats();
  } catch {
    throw new ErreurFournisseur('Image reçue illisible.');
  }
  const attendu = p.taille(format);
  const { width = 0, height = 0 } = meta;
  if (p.tailleExacte ? width !== attendu.largeur || height !== attendu.hauteur : Math.sign(width - height) !== Math.sign(attendu.largeur - attendu.hauteur) || Math.min(width, height) < 512) {
    throw new ErreurFournisseur(fmt('Dimensions reçues {l}×{h} non conformes au format {format}.', { l: width, h: height, format }).toString());
  }
  const ecart = stats.channels.slice(0, 3).reduce((s, c) => s + c.stdev, 0) / Math.min(3, stats.channels.length);
  if (ecart < ECART_TYPE_MIN) throw new ErreurFournisseur('Image reçue vide ou uniforme.');
  // Recadrage centré au rapport exact du format (les fournisseurs arrondissent leurs tailles)
  const ratio = RATIOS[format];
  const l = Math.min(width, Math.round(height * ratio));
  const h = Math.min(height, Math.round(width / ratio));
  return sharp(buffer).extract({ left: Math.floor((width - l) / 2), top: Math.floor((height - h) / 2), width: l, height: h }).png().toBuffer();
}

async function unEssai(p: ImageGenerationProvider, g: Generation, delaiMs: number) {
  const ctrl = new AbortController();
  const minuteur = setTimeout(() => ctrl.abort(), delaiMs);
  try {
    const params = g.parametres as { negatif?: string; graine?: number };
    const r = await p.generer({ prompt: g.promptFinal, negatif: params.negatif ?? NEGATIF_COMMUN, format: g.format as FormatVisuel, variantes: g.nbVariantes, graine: params.graine ?? 1, signal: ctrl.signal });
    if (r.fichiers.length < g.nbVariantes) throw new ErreurFournisseur('Réponse incomplète : moins d’images que de variantes demandées.');
    const images: Buffer[] = [];
    for (const f of r.fichiers.slice(0, g.nbVariantes)) images.push(await controlerImage(f, g.format as FormatVisuel, p));
    return { ...r, images };
  } finally {
    clearTimeout(minuteur);
  }
}

/**
 * Exécute une génération : 2 essais au plus (délai maximal chacun), contrôles automatiques, réencodage par processImage,
 * variantes enregistrées dans la zone privée. Statut final « proposee » ou « echec » (motif court, sans secret).
 */
export async function executerGeneration(db: Db, id: string, opts: { delaiMs?: number } = {}): Promise<StatutVisuel | null> {
  const [g] = await db
    .update(visuelGenerations)
    .set({ statut: 'en_cours' })
    .where(and(eq(visuelGenerations.id, id), inArray(visuelGenerations.statut, ['en_attente', 'en_cours'])))
    .returning();
  if (!g) return null;
  const p = fournisseur(g.fournisseur as FournisseurId);
  const delaiMs = opts.delaiMs ?? env.VISUELS_DELAI_MS;
  let derniere: unknown;
  for (let essai = 1; essai <= ESSAIS; essai++) {
    try {
      if (p.indisponible()) throw new ErreurFournisseur('Fournisseur non configuré sur ce serveur.');
      const r = await unEssai(p, g, delaiMs);
      const variantes: (typeof visuelVariantes.$inferInsert)[] = [];
      for (const [i, img] of r.images.entries()) {
        const encodee = await processImage(img);
        const cle = cleBrouillon(g.id, i + 1);
        await storage.put('private', cle, encodee.large, 'image/webp');
        variantes.push({ generationId: g.id, numero: i + 1, cleStockage: cle, largeur: encodee.width, hauteur: encodee.height, octets: encodee.large.length });
      }
      await db.transaction(async (tx) => {
        await tx.delete(visuelVariantes).where(eq(visuelVariantes.generationId, g.id));
        await tx.insert(visuelVariantes).values(variantes);
        await tx
          .update(visuelGenerations)
          .set({ statut: 'proposee', modele: r.modele, parametres: { ...g.parametres, ...r.parametres, essais: essai }, motif: null })
          .where(eq(visuelGenerations.id, g.id));
      });
      return 'proposee';
    } catch (err) {
      derniere = err;
      logger.warn({ generationId: g.id, essai, err: err instanceof Error ? err.message : 'erreur' }, 'Studio visuel : essai de génération échoué');
    }
  }
  const motif = derniere instanceof ErreurFournisseur || derniere instanceof AppError ? derniere.message : 'Erreur interne pendant la génération.';
  await db.update(visuelGenerations).set({ statut: 'echec', motif: motif.slice(0, 300), parametres: { ...g.parametres, essais: ESSAIS } }).where(eq(visuelGenerations.id, g.id));
  await audit(db, { actorId: null, action: 'visuels.echec', targetType: 'visuel', targetId: g.id, meta: { fournisseur: g.fournisseur, motif } });
  return 'echec';
}

// ------------------------------------------------------------------ Aperçu privé, validation, rejet

async function lireFlux(r: Readable): Promise<Buffer> {
  const morceaux: Buffer[] = [];
  for await (const m of r) morceaux.push(Buffer.isBuffer(m) ? m : Buffer.from(m as Uint8Array));
  return Buffer.concat(morceaux);
}

async function getVariante(db: DbOrTx, generationId: string, numero: number): Promise<Variante> {
  const [v] = await db.select().from(visuelVariantes).where(and(eq(visuelVariantes.generationId, generationId), eq(visuelVariantes.numero, numero)));
  if (!v) throw AppError.notFound('Variante introuvable.');
  return v;
}

/** Fichier d'une variante (zone privée), pour l'aperçu réservé à l'équipe. */
export async function apercuVariante(db: DbOrTx, generationId: string, numero: number): Promise<Readable> {
  const v = await getVariante(db, generationId, numero);
  if (!(await storage.exists('private', v.cleStockage))) throw AppError.notFound('Variante introuvable.');
  return storage.get('private', v.cleStockage);
}

/**
 * Validation humaine : la variante choisie entre dans la médiathèque par le pipeline existant (uploadAsset → processImage),
 * avec origine « ia », fournisseur, modèle, prompt et paramètres. Texte alternatif obligatoire.
 */
export async function validerGeneration(db: Db, id: string, d: { numero: number; alt: string; titre?: string | undefined }, actorId: string, ip?: string) {
  const g = await getGeneration(db, id);
  if (g.statut !== 'proposee') throw AppError.conflict('VISUELS_STATUT', 'Seule une génération proposée peut être validée ou rejetée.');
  // Une image factice (aplat de test) n'entre jamais dans la médiathèque quand le fournisseur factice est interdit (production)
  if (g.fournisseur === 'factice' && facticeInterdit()) throw AppError.conflict('VISUELS_FACTICE_INTERDIT', 'Image factice (essai sans IA) : elle ne peut pas être validée sur ce serveur. Rejetez-la.');
  const v = await getVariante(db, id, d.numero);
  // Réservation : une seule validation possible, même en cas de double clic
  const [pris] = await db
    .update(visuelGenerations)
    .set({ statut: 'validee', varianteValidee: d.numero })
    .where(and(eq(visuelGenerations.id, id), eq(visuelGenerations.statut, 'proposee')))
    .returning();
  if (!pris) throw AppError.conflict('VISUELS_STATUT', 'Seule une génération proposée peut être validée ou rejetée.');
  try {
    const fichier = await lireFlux(await storage.get('private', v.cleStockage));
    const m = modelePrompt(g.modelePrompt.split('@')[0] ?? '');
    const media = await uploadAsset(db, fichier, 'image', { title: d.titre || (m ? `Illustration : ${m.libelle}` : 'Illustration'), alt: d.alt }, actorId, {
      origine: 'ia',
      fournisseur: g.fournisseur,
      modele: g.modele,
      prompt: g.promptFinal,
      parametres: { ...g.parametres, modelePrompt: g.modelePrompt, format: g.format, generationId: g.id, variante: d.numero },
      droits: 'Image générée par IA, validée par l’équipe Wisal : illustration éditoriale uniquement (jamais une annonce, un produit, une réalisation, un avant/après, un témoignage ni un logo). Légender « Illustration » si le contexte peut faire croire à une photo réelle.',
    });
    await db.update(visuelGenerations).set({ mediaAssetId: media.id }).where(eq(visuelGenerations.id, id));
    await audit(db, { actorId, action: 'visuels.validee', targetType: 'visuel', targetId: id, meta: { variante: d.numero, mediaId: media.id, key: media.key }, ip });
    return { generation: await lireGeneration(db, id), media };
  } catch (err) {
    await db.update(visuelGenerations).set({ statut: 'proposee', varianteValidee: null }).where(eq(visuelGenerations.id, id));
    throw err;
  }
}

export async function rejeterGeneration(db: Db, id: string, motif: string, actorId: string, ip?: string) {
  const [g] = await db
    .update(visuelGenerations)
    .set({ statut: 'rejetee', motif })
    .where(and(eq(visuelGenerations.id, id), eq(visuelGenerations.statut, 'proposee')))
    .returning();
  if (!g) {
    await getGeneration(db, id); // 404 si elle n'existe pas
    throw AppError.conflict('VISUELS_STATUT', 'Seule une génération proposée peut être validée ou rejetée.');
  }
  await audit(db, { actorId, action: 'visuels.rejetee', targetType: 'visuel', targetId: id, meta: { motif }, ip });
  return lireGeneration(db, id);
}
