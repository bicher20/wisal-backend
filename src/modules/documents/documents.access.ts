import type { Db } from '../../db/client.js';
import type { documents } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { check, PLATFORM } from '../authz/authz.service.js';
import { assertCanReadCv } from '../career/career.service.js';
import { canReadProjectDocument } from '../designbuild/designbuild.service.js';
import { assertLeadDocAccess } from '../finance/finance.access.js';
import { loadOrderAsParty } from '../lab/lab.service.js';
import { getListingOr404 } from '../listings/listings.service.js';
import { assertRoomAccess } from '../transfer/transfer.service.js';

type Doc = Pick<typeof documents.$inferSelect, 'id' | 'contextType' | 'contextId' | 'uploadedById'>;
const introuvable = () => AppError.notFound('Document introuvable.');

/**
 * Droit de lire une pièce privée, relu à chaque ouverture : l'adresse signée seule ne suffit pas. Accès fermé, accord retiré, départ ou
 * rôle changé depuis l'envoi du lien : refusé tout de suite (décision du 26/12/2026, remplace les cinq minutes de R9). Les règles
 * sont celles qui délivrent le lien. Un type de pièce inconnu est refusé : tout nouveau dossier doit dire ici qui le lit.
 */
export async function assertCanReadDocument(db: Db, doc: Doc, userId: string): Promise<void> {
  switch (doc.contextType) {
    case 'career_cv':
    case 'career_application':
      return assertCanReadCv(db, doc, userId);
    case 'data_room': {
      // Pièce d'une annonce en attente : introuvable, comme son annonce (T2)
      const l = await getListingOr404(db, doc.contextId, userId).catch((err: unknown) => {
        throw err instanceof AppError && err.status < 500 ? introuvable() : err;
      });
      await assertRoomAccess(db, l, userId);
      return;
    }
    case 'lead':
      await assertLeadDocAccess(db, doc.contextId, userId);
      return;
    case 'lab_order':
      await loadOrderAsParty(db, userId, doc.contextId);
      return;
    case 'project_request':
    case 'project_quote':
      if (!(await canReadProjectDocument(db, userId, doc, await check(userId, 'can_manage_leads', PLATFORM)))) throw introuvable();
      return;
    default:
      throw introuvable();
  }
}
