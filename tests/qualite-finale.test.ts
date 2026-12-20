import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { eq } from 'drizzle-orm';
import { auditLogs, users } from '../src/db/schema.js';
import { WELCOME_TIPS_DEFAULT } from '../src/modules/automations/automations.catalog.js';
import { targetLabel } from '../src/modules/admin-content/admin-ops.service.js';
import { registeredAgent, resetDb, staffAgent } from './helpers.js';

beforeEach(resetDb);

describe('QUALITE-FINALE', () => {
  it('admin-16 : cible du journal lisible pour une clé du dictionnaire (message d’erreur ou libellé)', async () => {
    expect(targetLabel('content', 'erreur.18850f7dca')).toBe('« Email ou mot de passe incorrect. »');
    expect(targetLabel('content', 'statut.commande')).toBe('Fournitures : statut d’une commande');
    expect(targetLabel('content', 'cle.inconnue')).toBeNull();
    expect(targetLabel('listing', 'erreur.18850f7dca')).toBeNull();

    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    await db.insert(auditLogs).values({ action: 'content.updated', targetType: 'content', targetId: 'erreur.18850f7dca', meta: { version: 2 } });
    const j = await mod.get('/api/admin/journal?targetType=content');
    expect(j.status).toBe(200);
    expect(j.body.items[0]).toMatchObject({ targetId: 'erreur.18850f7dca', targetLabel: '« Email ou mot de passe incorrect. »' });
  });

  it('parcours-24 : inscription « Architecte / entreprise de travaux » sans structure (créée ensuite dans le profil pro)', async () => {
    await registeredAgent({ email: 'archi@example.ma', accountType: 'designbuild_pro' });
    const [u] = await db.select().from(users).where(eq(users.email, 'archi@example.ma'));
    expect(u!.accountType).toBe('designbuild_pro');
    expect(WELCOME_TIPS_DEFAULT.designbuild_pro!.link).toBe('/espace/pro');
  });
});
