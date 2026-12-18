/**
 * Rend les e-mails d'exemple dans un dossier (aperçu local, captures, validation HTML).
 * Usage : npx tsx scripts/email-render.ts <dossier>  — logo intégré en data URI, aucune base ni clé nécessaire.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PREVIEW_SAMPLES, renderPreview } from '../src/modules/emails/emails.previews.js';

const out = process.argv[2] ?? 'tmp-emails';
await mkdir(out, { recursive: true });
for (const key of Object.keys(PREVIEW_SAMPLES)) {
  const p = await renderPreview(null as never, key);
  if (!p) continue;
  await writeFile(path.join(out, `${key}.html`), p.html);
  await writeFile(path.join(out, `${key}.txt`), `Objet : ${p.subject}\n\n${p.text}\n`);
  process.stdout.write(`${key} : ${p.subject} (${p.priority}, ${p.audience})\n`);
}
process.exit(0);
