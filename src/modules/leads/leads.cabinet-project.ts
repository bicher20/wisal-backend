import { eq } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.js';
import { cabinetProjects } from '../../db/schema.js';

/** PROVISOIRE : à remplacer par `projectForStaff` de src/modules/projets (autre lot, avec les étapes). Jamais de budget ni de note. */
export async function projectForStaff(db: DbOrTx, id: string) {
  const [p] = await db.select({ id: cabinetProjects.id, name: cabinetProjects.name, kind: cabinetProjects.kind, city: cabinetProjects.city }).from(cabinetProjects).where(eq(cabinetProjects.id, id));
  return p ?? null;
}
