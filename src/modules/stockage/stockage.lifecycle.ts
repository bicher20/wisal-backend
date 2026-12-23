/**
 * Cycle de vie des fichiers (stockage léger, docs/rubriques/stockage.md). Un seul mécanisme : le ménage hebdomadaire
 * « Ménage du stockage » (automatisation orphan_files) appelle ces fonctions, dans cet ordre :
 *   1. CV des candidatures sans nouvelle depuis N mois (loi 09-08, réglage storage.retention.cvApplicationMonths, 0 = jamais) ;
 *   2. documents orphelins (contexte disparu, CV plus utilisé) : ligne et fichier ;
 *   3. médias inutilisés de la médiathèque (réglage unusedMediaDays, 0 = jamais) — même fonction que le bouton de l'admin ;
 *   4. fichiers temporaires abandonnés (écriture interrompue, conversions vidéo/PDF) ;
 *   5. fichiers orphelins sur le disque (automations.ops.ts, scanOrphans).
 * En mode « rapport », rien n'est supprimé (sauf les fichiers temporaires et la durée légale des CV, réglages explicites) ;
 * en mode « quarantaine », les fichiers sont déplacés dans storage/quarantaine/<date> et effacés après le délai réglé.
 */
import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { and, inArray, lt, notInArray } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { candidateProfiles, documents, jobApplications } from '../../db/schema.js';
import { storage } from '../../shared/storage/storage.js';
import { logger } from '../../shared/utils/logger.js';
import { audit } from '../audit/audit.service.js';
import { journaliserRetrait, pourFichiersLibres, releaseDocumentFiles } from '../documents/documents.service.js';
import { cleanupUnused } from '../mediatheque/mediatheque.service.js';
import { getSetting } from '../settings/settings.service.js';
import { referencedUuids } from './references.js';

const D = 24 * 3600_000;
export const QUARANTINE_DIR = 'quarantaine';
/** Documents dont la seule raison d'être est d'être cité (CV du profil ou d'une candidature). */
const REFERENCE_ONLY = new Set(['career_cv', 'career_application']);

export type DocRow = typeof documents.$inferSelect;

/** Documents plus anciens que le délai de grâce qui ne servent plus à rien. */
export async function orphanDocuments(db: Db, opts: { graceDays: number; now: Date }): Promise<DocRow[]> {
  const old = await db.select().from(documents).where(lt(documents.createdAt, new Date(opts.now.getTime() - opts.graceDays * D)));
  if (!old.length) return [];
  // CV : cité par un profil candidat ou une candidature
  const cited = new Set<string>();
  const cvs = old.filter((d) => REFERENCE_ONLY.has(d.contextType)).map((d) => d.id);
  if (cvs.length) {
    for (const r of await db.select({ id: candidateProfiles.cvDocumentId }).from(candidateProfiles).where(inArray(candidateProfiles.cvDocumentId, cvs))) if (r.id) cited.add(r.id);
    for (const r of await db.select({ id: jobApplications.cvDocumentId }).from(jobApplications).where(inArray(jobApplications.cvDocumentId, cvs))) cited.add(r.id);
  }
  // Autres documents : orphelins seulement si NI le document NI son contexte (annonce, lead, bon Lab, demande…) ne sont
  // plus cités nulle part (prudence : une table inconnue qui cite l'un ou l'autre suffit à garder le document).
  const others = old.filter((d) => !REFERENCE_ONLY.has(d.contextType));
  const refs = others.length ? await referencedUuids(db, [...new Set([...others.map((d) => d.id), ...others.map((d) => d.contextId)])], ['documents', 'document_access_logs']) : new Set<string>();
  return old.filter((d) => (REFERENCE_ONLY.has(d.contextType) ? !cited.has(d.id) : !refs.has(d.id) && !refs.has(d.contextId)));
}

/** Supprime des documents (lignes) et met leurs fichiers en quarantaine (avec la ligne en JSON, pour restauration). */
export async function discardDocuments(db: Db, rows: DocRow[], opts: { root: string; day: string; quarantine: boolean }) {
  if (!rows.length) return { count: 0, bytes: 0 };
  await db.transaction(async (tx) => {
    await journaliserRetrait(tx, rows);
    await tx.delete(documents).where(inArray(documents.id, rows.map((r) => r.id)));
  });
  const quarantaine = path.join(opts.root, QUARANTINE_DIR, opts.day);
  if (opts.quarantine) {
    await mkdir(path.join(quarantaine, 'documents'), { recursive: true });
    for (const r of rows) await writeFile(path.join(quarantaine, 'documents', `${r.id}.json`), JSON.stringify(r));
  }
  // Fichier partagé avec un autre document (dédoublonnage) : gardé
  const keys = rows.map((r) => r.storageKey);
  const libres = opts.quarantine
    ? await pourFichiersLibres(db, keys, async (k) => {
        const dest = path.join(quarantaine, 'private', k);
        await mkdir(path.dirname(dest), { recursive: true });
        await rename(path.join(opts.root, 'private', k), dest).catch((err: unknown) => logger.warn({ err, key: k }, 'Document non déplacé en quarantaine'));
      })
    : await pourFichiersLibres(db, keys, (k) => storage.delete('private', k).catch((err: unknown) => logger.warn({ err, key: k }, 'Fichier de document non effacé')));
  const poids = new Map(rows.map((r) => [r.storageKey, r.storedBytes ?? r.sizeBytes]));
  const bytes = libres.reduce((n, k) => n + (poids.get(k) ?? 0), 0);
  return { count: rows.length, bytes };
}

/**
 * Durée de conservation des candidatures (loi 09-08) : une candidature sans changement de statut depuis `months` mois
 * est effacée (lettre de motivation, historique) ; son CV est effacé s'il n'est plus utilisé (ni profil, ni autre candidature).
 */
export async function expireApplications(db: Db, months: number, now: Date) {
  if (months <= 0) return { applications: 0, documents: 0 };
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - months);
  const gone = await db.delete(jobApplications).where(lt(jobApplications.statusChangedAt, cutoff)).returning({ id: jobApplications.id, cv: jobApplications.cvDocumentId });
  if (!gone.length) return { applications: 0, documents: 0 };
  const cvIds = [...new Set(gone.map((g) => g.cv))];
  const inProfile = (await db.select({ id: candidateProfiles.cvDocumentId }).from(candidateProfiles).where(inArray(candidateProfiles.cvDocumentId, cvIds))).map((r) => r.id!);
  const inApps = (await db.select({ id: jobApplications.cvDocumentId }).from(jobApplications).where(inArray(jobApplications.cvDocumentId, cvIds))).map((r) => r.id);
  const keep = [...new Set([...inProfile, ...inApps])];
  const docs = await db
    .delete(documents)
    .where(and(inArray(documents.id, cvIds), keep.length ? notInArray(documents.id, keep) : undefined))
    .returning({ key: documents.storageKey });
  await releaseDocumentFiles(db, docs.map((d) => d.key));
  await audit(db, { actorId: null, action: 'career.applications_expired', targetType: 'career', meta: { applications: gone.length, documents: docs.length, months } });
  return { applications: gone.length, documents: docs.length };
}

/** Fichiers temporaires abandonnés : écritures interrompues (*.tmp-*) et dossiers de conversion (vidéo, PDF). */
export async function sweepTempFiles(root: string, olderThanHours: number, now: Date) {
  const limit = now.getTime() - olderThanHours * 3600_000;
  let count = 0;
  let bytes = 0;
  const walk = async (dir: string) => {
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full);
      else if (/\.tmp-\d+-\d+$/.test(e.name)) {
        const s = await stat(full).catch(() => null);
        if (s && s.mtimeMs < limit) {
          await rm(full, { force: true });
          count++;
          bytes += s.size;
        }
      }
    }
  };
  for (const vis of ['public', 'private']) await walk(path.join(root, vis));
  const tmp = tmpdir();
  for (const e of await readdir(tmp, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory() || !/^wisal-(video|pdf)-/.test(e.name)) continue;
    const s = await stat(path.join(tmp, e.name)).catch(() => null);
    if (s && s.mtimeMs < limit) {
      await rm(path.join(tmp, e.name), { recursive: true, force: true });
      count++;
    }
  }
  return { count, bytes };
}

/** Étapes 1 à 4 du ménage (l'étape 5, fichiers orphelins sur le disque, est faite ensuite par l'automatisation). */
export async function housekeeping(db: Db, opts: { root: string; graceDays: number; quarantine: boolean; now: Date }) {
  const day = opts.now.toISOString().slice(0, 10);
  const r = await getSetting(db, 'storage.retention');
  const applications = await expireApplications(db, r.cvApplicationMonths, opts.now);
  const orphans = await orphanDocuments(db, { graceDays: opts.graceDays, now: opts.now });
  const docs = opts.quarantine ? await discardDocuments(db, orphans, { root: opts.root, day, quarantine: true }) : { count: 0, bytes: 0 };
  let media = { count: 0, bytes: 0 };
  if (r.unusedMediaDays > 0) {
    const m = await cleanupUnused(db, null, !opts.quarantine, r.unusedMediaDays * D);
    media = { count: m.count, bytes: m.bytes };
  }
  const temp = await sweepTempFiles(opts.root, r.tempHours, opts.now);
  logger.info({ applications, orphanDocuments: orphans.length, docs, media, temp }, 'Ménage du stockage');
  return {
    applications,
    orphanDocuments: { count: orphans.length, bytes: orphans.reduce((s, d) => s + (d.storedBytes ?? d.sizeBytes), 0), removed: docs.count },
    media,
    temp,
  };
}
