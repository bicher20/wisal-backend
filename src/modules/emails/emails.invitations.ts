import { sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { staffNotifications, users } from '../../db/schema.js';
import { teamText } from '../notifications/notifications.service.js';

/**
 * Invitation dont le code a expiré avant l'envoi (panne) : signalée au centre de notifications, pour que l'équipe la renvoie avec un
 * code neuf. Client : lisible par la modération ; membre de l'équipe : par tous, comme les autres alertes techniques.
 */
export async function signalerInvitation(db: Db, email: string): Promise<void> {
  const [u] = await db.select({ id: users.id, kind: users.kind, firstName: users.firstName, lastName: users.lastName }).from(users).where(sql`lower(${users.email}) = ${email.toLowerCase()}`);
  if (!u) return;
  const equipe = u.kind === 'staff';
  await db.insert(staffNotifications).values({
    category: equipe ? 'system_alert' : 'moderation_queue',
    ...(await teamText(db, 'equipe.invitation_perimee', { nom: `${u.firstName} ${u.lastName}`.trim() })),
    link: equipe ? '/equipe' : '/utilisateurs',
    payload: { userId: u.id },
    emailOutcome: 'skipped_disabled',
  });
}
