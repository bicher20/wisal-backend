import { inArray } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.js';
import { leads } from '../../db/schema.js';
import { LIEN_MASQUE } from '../../shared/email/liens.js';
import { consentLink } from '../consents/consents.service.js';

/** Contenu repris du journal : liens d'accord recalculés, seulement vers l'adresse actuelle de la demande. Sinon, plus de jeton. */
export async function retablirLiens<C extends { html: string; text: string }>(db: DbOrTx, contenu: C, to: string): Promise<C> {
  const ids = [...new Set([...`${contenu.html}\n${contenu.text}`.matchAll(LIEN_MASQUE)].map((m) => m[1]!))];
  if (!ids.length) return contenu;
  const rows = await db.select({ id: leads.id, guestEmail: leads.guestEmail }).from(leads).where(inArray(leads.id, ids));
  const jetons = new Map(rows.filter((l) => l.guestEmail?.toLowerCase() === to.toLowerCase()).map((l) => [l.id, consentLink(l)!.split('/accords')[1]!]));
  const poser = (t: string) => t.replace(LIEN_MASQUE, (_m, id: string) => `/accords${jetons.get(id) ?? ''}`);
  return { ...contenu, html: poser(contenu.html), text: poser(contenu.text) };
}
