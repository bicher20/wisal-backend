import { createReadStream } from 'node:fs';
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { env } from '../../config/env.js';
import { AppError } from '../utils/AppError.js';
import { logger } from '../utils/logger.js';

/**
 * Couche de stockage unique. Le code métier ne connaît que cette interface :
 * passer du disque local à un stockage S3 (R2, OVH) = ajouter un pilote, sans toucher au reste.
 * Voir docs/00-decisions.md, « Stockage des fichiers » et la procédure de migration.
 */
export type Visibility = 'public' | 'private';

export interface StorageDriver {
  put(visibility: Visibility, key: string, data: Buffer, contentType: string): Promise<void>;
  get(visibility: Visibility, key: string): Promise<Readable>;
  exists(visibility: Visibility, key: string): Promise<boolean>;
  delete(visibility: Visibility, key: string): Promise<void>;
  /** URL publique (zone publique uniquement). Les fichiers privés passent par le backend après contrôle des droits. */
  publicUrl(key: string): string;
}

// Clés générées par le serveur uniquement : segments sûrs, pas de « .. », pas de chemin absolu.
const KEY_RE = /^[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9._-]*)*$/;

export function assertSafeKey(key: string): void {
  if (!KEY_RE.test(key) || key.includes('..') || key.length > 300) {
    throw new Error(`Clé de stockage invalide : ${key}`);
  }
}

export class LocalStorageDriver implements StorageDriver {
  /** Distingue deux écritures de la même clé dans la même milliseconde. */
  private numero = 0;
  constructor(private readonly root: string) {}

  private resolve(visibility: Visibility, key: string): string {
    assertSafeKey(key);
    const base = path.resolve(this.root, visibility);
    const full = path.resolve(base, key);
    if (!full.startsWith(base + path.sep)) throw new Error('Chemin hors de la zone de stockage');
    return full;
  }

  async put(visibility: Visibility, key: string, data: Buffer, _contentType: string): Promise<void> {
    const full = this.resolve(visibility, key);
    // Écriture atomique : fichier temporaire puis renommage
    const tmp = `${full}.tmp-${process.pid}-${Date.now()}${String(this.numero++ % 1000).padStart(3, '0')}`;
    try {
      await mkdir(path.dirname(full), { recursive: true });
      await writeFile(tmp, data, { mode: 0o640 });
      await rename(tmp, full);
    } catch (err) {
      // Disque plein : le morceau déjà écrit ne doit pas aggraver la situation
      await rm(tmp, { force: true }).catch(() => undefined);
      // Plein, en lecture seule, non monté ou en erreur : la personne n'y est pour rien et peut réessayer. La vraie cause est au journal
      logger.error({ err, key }, 'Stockage indisponible : fichier non enregistré');
      throw new AppError(503, 'STORAGE_FULL', 'Les envois de fichiers sont momentanément suspendus. Réessayez plus tard.');
    }
  }

  async get(visibility: Visibility, key: string): Promise<Readable> {
    return createReadStream(this.resolve(visibility, key));
  }

  async exists(visibility: Visibility, key: string): Promise<boolean> {
    try {
      return (await stat(this.resolve(visibility, key))).isFile();
    } catch {
      return false;
    }
  }

  async delete(visibility: Visibility, key: string): Promise<void> {
    await rm(this.resolve(visibility, key), { force: true });
  }

  publicUrl(key: string): string {
    assertSafeKey(key);
    return `${env.MEDIA_PUBLIC_URL.replace(/\/$/, '')}/${key}`;
  }
}

export const storage: StorageDriver = new LocalStorageDriver(env.STORAGE_LOCAL_ROOT);
