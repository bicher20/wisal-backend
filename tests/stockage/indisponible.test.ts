import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { LocalStorageDriver } from '../../src/shared/storage/storage.js';

/** Volume non monté, plein ou en lecture seule (lot « pannes », 26/12/2026) : la photo donnait « Erreur interne » (500). */
it('dossier de stockage inutilisable : 503 « réessayez », jamais une erreur interne', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'wisal-stockage-'));
  try {
    writeFileSync(path.join(dir, 'fichier'), '');
    const s = new LocalStorageDriver(path.join(dir, 'fichier'));
    await expect(s.put('public', 'listings/a.webp', Buffer.from('x'), 'image/webp')).rejects.toMatchObject({ status: 503, code: 'STORAGE_FULL', message: expect.stringContaining('momentanément suspendus') });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
