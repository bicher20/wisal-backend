import { randomInt } from 'node:crypto';
import type { Readable } from 'node:stream';
import { and, asc, count, desc, eq, gte, inArray, sql } from 'drizzle-orm';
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

const arrondi = (n: number) => Math.round(n * 10_000) / 10_000;

/** Contrôle du budget et réservation d'un coût : une seule à la fois, dans la transaction de l'appelant. */
const verrouBudget = (tx: DbOrTx) => tx.execute(sql`select pg_advisory_xact_lock(hashtext('visuels.budget'))`);

/**
 * Budget du mois civil (UTC) : somme des coûts estimés de toutes les générations du mois, échecs compris (A11-2). Le coût
 * d'un échec est ramené aux images peut-être facturées (voir executerGeneration) : zéro si le fournisseur a refusé l'appel.
 */
export async function budgetDuMois(db: DbOrTx, now = new Date()) {
  const b = await getSetting(db, 'visuels.budget');
  const [r] = await db
    .select({ total: sql<number>`coalesce(sum(${visuelGenerations.coutEstime}), 0)::float8` })
    .from(visuelGenerations)
    .where(gte(visuelGenerations.createdAt, debutDuMois(now)));
  const consomme = arrondi(r?.total ?? 0);
  return { plafond: b.plafondMensuel, devise: b.devise, consomme, restant: Math.max(0, arrondi(b.plafondMensuel - consomme)), mois: debutDuMois(now).toISOString().slice(0, 7) };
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
 * File indisponible (Redis arrêté) : 503 en moins de 3 s, génération en échec, rien n'est compté (A11-5).
 */
export async function lancerGeneration(db: Db, actorId: string, d: DemandeVisuel, ip?: string, planifier: (id: string) => Promise<void> = planifierGeneration): Promise<VueGeneration> {
  const p = fournisseur(env.VISUELS_FOURNISSEUR);
  if (p.indisponible()) throw new AppError(503, 'VISUELS_FOURNISSEUR_INDISPONIBLE', 'Le fournisseur d’images n’est pas configuré sur ce serveur.');
  const m = modelePrompt(d.modele);
  if (!m) throw AppError.badRequest('VISUELS_MODELE_INCONNU', 'Modèle de prompt inconnu.');
  const prompt = construirePrompt(m, d.precisions);
  const termes = await getSetting(db, 'visuels.termesInterdits');
  const interdit = termeInterdit(d.precisions ?? '', termes) ?? termeInterdit(prompt, termes);
  if (interdit) throw AppError.badRequest('VISUELS_TERME_INTERDIT', fmt('Terme interdit dans la demande : « {terme} ». Une image générée n’illustre jamais un patient, un avant/après, une marque ou un logo.', { terme: interdit }));

  const g = await db.transaction(async (tx) => {
    await verrouBudget(tx);
    const reglage = await getSetting(tx, 'visuels.budget');
    const unitaire = reglage.coutParImage[p.id];
    if (unitaire === null) throw AppError.conflict('VISUELS_COUT_NON_CONFIGURE', 'Coût par image du fournisseur non renseigné : saisissez-le dans les réglages (visuels.budget) avant de générer.');
    const cout = arrondi(unitaire * d.variantes);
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
        parametres: { negatif: NEGATIF_COMMUN, graine: randomInt(1, 2 ** 31 - 1), largeur: taille.largeur, hauteur: taille.hauteur, coutUnitaire: unitaire, essais: 0 },
        format: d.format,
        nbVariantes: d.variantes,
        coutEstime: cout,
      })
      .returning();
    await audit(tx, { actorId, action: 'visuels.generation', targetType: 'visuel', targetId: row!.id, meta: { fournisseur: p.id, modelePrompt: row!.modelePrompt, format: d.format, variantes: d.variantes, coutEstime: cout }, ip });
    return row!;
  });
  try {
    await avantDelai(planifier(g.id), DELAI_FILE_MS);
  } catch (err) {
    // La tâche a pu entrer dans la file malgré tout : on n'annule que si le worker n'a pas déjà commencé
    const [annulee] = await db
      .update(visuelGenerations)
      .set({ statut: 'echec', motif: 'File de tâches indisponible : aucune image demandée.', coutEstime: 0 })
      .where(and(eq(visuelGenerations.id, g.id), eq(visuelGenerations.statut, 'en_attente')))
      .returning({ id: visuelGenerations.id });
    if (annulee) {
      logger.error({ err, generationId: g.id }, 'Studio visuel : mise en file impossible');
      throw new AppError(503, 'VISUELS_FILE_INDISPONIBLE', 'La génération d’images est momentanément indisponible. Aucune image n’a été demandée : réessayez dans quelques minutes.');
    }
  }
  return vue(g, []);
}

const DELAI_FILE_MS = 2500;
async function avantDelai<T>(p: Promise<T>, ms: number): Promise<T> {
  let minuterie: NodeJS.Timeout | undefined;
  const limite = new Promise<never>((_ok, ko) => {
    minuterie = setTimeout(() => ko(new Error(`Mise en file : pas de réponse en ${ms} ms`)), ms);
  });
  return Promise.race([p, limite]).finally(() => clearTimeout(minuterie));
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

type Reservation = { essai: number } | { refus: 'statut' | 'epuise' | 'budget' };

/** Coût d'une image, figé au lancement ; générations antérieures : déduit du coût réservé pour un essai. */
const coutUnitaire = (g: Generation) => {
  const u = (g.parametres as { coutUnitaire?: unknown }).coutUnitaire;
  return typeof u === 'number' ? u : (g.coutEstime ?? 0) / g.nbVariantes;
};
/** À la mise en échec : zéro si aucun essai n'a été compté (aucune demande n'est partie), sinon le coût déjà réservé. */
export const COUT_SANS_ESSAI = sql`case when coalesce((${visuelGenerations.parametres}->>'essais')::int, 0) = 0 then 0 else ${visuelGenerations.coutEstime} end`;
const essaisFaits = (g: Generation) => Number((g.parametres as { essais?: unknown }).essais ?? 0);

/**
 * Compte un essai AVANT l'appel au fournisseur (A11-2) : jamais plus de ESSAIS appels pour une génération, même si la tâche
 * est relancée après un arrêt. Le premier essai est réservé au lancement ; le second seulement s'il tient dans le budget.
 */
async function reserverEssai(db: Db, id: string): Promise<Reservation> {
  return db.transaction(async (tx) => {
    await verrouBudget(tx);
    const g = await getGeneration(tx, id);
    if (g.statut !== 'en_cours') return { refus: 'statut' };
    const faits = essaisFaits(g);
    if (faits >= ESSAIS) return { refus: 'epuise' };
    const unitaire = coutUnitaire(g);
    const cout = arrondi(unitaire * g.nbVariantes);
    if (faits > 0) {
      // Mois du lancement : le coût d'un second essai fait après minuit le 1er reste compté avec le premier
      const b = await budgetDuMois(tx, g.createdAt);
      if (arrondi(b.consomme + cout) > b.plafond) return { refus: 'budget' };
    }
    await tx
      .update(visuelGenerations)
      .set({ parametres: { ...g.parametres, coutUnitaire: unitaire, essais: faits + 1 }, ...(faits > 0 ? { coutEstime: arrondi((g.coutEstime ?? 0) + cout) } : {}) })
      .where(eq(visuelGenerations.id, id));
    return { essai: faits + 1 };
  });
}

/** Rend au budget les images d'un essai raté que le fournisseur n'a pas pu facturer. */
async function rendreNonFacturees(db: Db, id: string, err: unknown) {
  const facturees = err instanceof ErreurFournisseur ? err.imagesFacturees : undefined;
  if (facturees === undefined) return;
  await db.transaction(async (tx) => {
    await verrouBudget(tx);
    const g = await getGeneration(tx, id);
    const rendu = coutUnitaire(g) * Math.max(0, g.nbVariantes - facturees);
    if (rendu > 0) await tx.update(visuelGenerations).set({ coutEstime: Math.max(0, arrondi((g.coutEstime ?? 0) - rendu)) }).where(eq(visuelGenerations.id, id));
  });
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
  let motif = 'Génération interrompue avant la fin.';
  for (;;) {
    if (p.indisponible()) {
      motif = 'Fournisseur non configuré sur ce serveur.';
      break;
    }
    const r = await reserverEssai(db, g.id);
    if ('refus' in r) {
      if (r.refus === 'statut') return null; // terminée entre-temps (balayage ou autre exécution)
      if (r.refus === 'budget') motif = `${motif} Second essai non lancé : budget mensuel atteint.`;
      break;
    }
    try {
      return await produire(db, p, g, delaiMs);
    } catch (err) {
      motif = err instanceof ErreurFournisseur || err instanceof AppError ? err.message : 'Erreur interne pendant la génération.';
      logger.warn({ generationId: g.id, essai: r.essai, err: err instanceof Error ? err.message : 'erreur' }, 'Studio visuel : essai de génération échoué');
      await rendreNonFacturees(db, g.id, err);
      // Images reçues mais panne de ce serveur (disque plein, base) : un second appel serait payé pour échouer de même
      if (!(err instanceof ErreurFournisseur)) break;
    }
  }
  const [fin] = await db
    .update(visuelGenerations)
    .set({ statut: 'echec', motif: motif.slice(0, 300), coutEstime: COUT_SANS_ESSAI })
    .where(and(eq(visuelGenerations.id, g.id), eq(visuelGenerations.statut, 'en_cours')))
    .returning({ id: visuelGenerations.id });
  if (!fin) return null;
  await audit(db, { actorId: null, action: 'visuels.echec', targetType: 'visuel', targetId: g.id, meta: { fournisseur: g.fournisseur, motif } });
  return 'echec';
}

/** Un essai complet : appel, contrôles, variantes enregistrées. Lève une erreur si une étape échoue. */
async function produire(db: Db, p: ImageGenerationProvider, g: Generation, delaiMs: number): Promise<StatutVisuel | null> {
  const r = await unEssai(p, g, delaiMs);
  const variantes: (typeof visuelVariantes.$inferInsert)[] = [];
  for (const [i, img] of r.images.entries()) {
    const encodee = await processImage(img);
    const cle = cleBrouillon(g.id, i + 1);
    await storage.put('private', cle, encodee.large, 'image/webp').catch((err: unknown) => {
      logger.error({ err, generationId: g.id }, 'Studio visuel : image reçue mais non enregistrée');
      throw new AppError(503, 'VISUELS_ENREGISTREMENT', 'L’image reçue n’a pas pu être enregistrée sur ce serveur (disque plein ?).');
    });
    variantes.push({ generationId: g.id, numero: i + 1, cleStockage: cle, largeur: encodee.width, hauteur: encodee.height, octets: encodee.large.length });
  }
  return db.transaction(async (tx) => {
    const courant = await getGeneration(tx, g.id);
    const [fini] = await tx
      .update(visuelGenerations)
      .set({ statut: 'proposee', modele: r.modele, parametres: { ...courant.parametres, ...r.parametres }, motif: null })
      .where(and(eq(visuelGenerations.id, g.id), eq(visuelGenerations.statut, 'en_cours')))
      .returning({ id: visuelGenerations.id });
    if (!fini) return null;
    await tx.delete(visuelVariantes).where(eq(visuelVariantes.generationId, g.id));
    await tx.insert(visuelVariantes).values(variantes);
    return 'proposee';
  });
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
