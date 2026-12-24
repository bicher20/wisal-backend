import { routesOf } from './routes-express.js'; // premier import : note les montages d'Express
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { auditLogs, organizations, outbox, users } from '../src/db/schema.js';
import { check, orgRef } from '../src/modules/authz/authz.service.js';
import { agent, app, flushOutbox, registeredAgent, resetDb, staffAgent } from './helpers.js';

beforeEach(resetDb);

describe('droits OpenFGA via l’outbox', () => {
  it('le propriétaire d’un cabinet peut le gérer une fois l’outbox traitée', async () => {
    await registeredAgent();
    const [u] = await db.select().from(users);
    const [org] = await db.select().from(organizations);
    expect(await check(u!.id, 'can_manage', orgRef(org!.id))).toBe(false); // pas encore appliqué
    await flushOutbox();
    expect(await check(u!.id, 'can_manage', orgRef(org!.id))).toBe(true);
    expect(await check(u!.id, 'can_verify', orgRef(org!.id))).toBe(false);
    const pending = await db.select().from(outbox).where(eq(outbox.status, 'pending'));
    expect(pending).toHaveLength(0);
  });
});

describe('vérification des structures par l’équipe Wisal', () => {
  it('refuse un utilisateur qui n’est pas modérateur', async () => {
    const { get } = await registeredAgent();
    await flushOutbox();
    expect((await get('/api/admin/organizations')).status).toBe(403);
  });

  it('un modérateur approuve, une seconde décision est refusée, tout est tracé', async () => {
    await registeredAgent({ email: 'agence@example.ma', accountType: 'agency', organizationName: 'Agence Atlas' });
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const modUser = { id: mod.id };

    const list = await mod.get('/api/admin/organizations?status=pending');
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(1);
    const orgId = list.body.items[0].id;

    const ok = await mod.post(`/api/admin/organizations/${orgId}/decision`, { decision: 'approve' });
    expect(ok.status).toBe(200);
    expect(ok.body.verificationStatus).toBe('approved');
    expect(ok.body.verifiedById).toBe(modUser.id);

    const again = await mod.post(`/api/admin/organizations/${orgId}/decision`, { decision: 'reject', reason: 'Doublon' });
    expect(again.status).toBe(409);

    const [log] = await db.select().from(auditLogs).where(eq(auditLogs.action, 'organization.approved'));
    expect(log?.actorId).toBe(modUser.id);
  });

  it('valide les paramètres (identifiant invalide)', async () => {
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const res = await mod.post('/api/admin/organizations/pas-un-uuid/decision', { decision: 'approve' });
    expect(res.status, JSON.stringify(res.body)).toBe(400);
  });
});

/**
 * Toutes les routes de l'équipe (A07-11, S-7) : la liste vient d'Express, aucun nombre ni chemin n'est écrit ici. Une route
 * ajoutée sans garde fait échouer ce test, y compris si un contrôle de saisie répond avant la garde.
 */
describe('routes /api/admin : session puis droit exigés, avant tout traitement', () => {
  const admin = () =>
    routesOf((app as unknown as { router: unknown }).router)
      .filter((r) => /^\/api\/admin(\/|$)/.test(r.path))
      .map((r) => ({ ...r, url: r.path.replace(/\*\w+/g, 'x').replace(/:\w+/g, '00000000-0000-4000-8000-000000000000') }));

  it('le relevé des routes est complet et sans syntaxe non prise en charge', () => {
    const routes = admin();
    const paths = routes.map((r) => `${r.method} ${r.path}`);
    // Un sous-routeur monté directement, un monté derrière un middleware, une route du routeur général
    expect(paths).toContain('get /api/admin/organizations');
    expect(paths).toContain('post /api/admin/equip/products');
    expect(paths).toContain('get /api/admin/staff');
    expect(routes.filter((r) => /[:*{}()]/.test(r.url))).toEqual([]);
  });

  it('sans session : 401 ; client connecté : 403', async () => {
    const visitor = await agent();
    const client = await registeredAgent();
    await flushOutbox();
    const open: string[] = [];
    let n = 0;
    const send = (ag: typeof visitor, method: string, url: string) => {
      // Une adresse IP par requête : la limite générale de débit ne répond pas à la place de la garde
      n += 1;
      const r = ag.a[method as 'post'](url).set('X-CSRF-Token', ag.csrf).set('X-Forwarded-For', `10.9.${n >> 8}.${n & 255}`);
      return method === 'get' ? r : r.send({});
    };
    for (const { method, url, path } of admin()) {
      const anonymous = await send(visitor, method, url);
      if (anonymous.status !== 401) open.push(`${method} ${path} sans session : ${anonymous.status}`);
      const customer = await send(client, method, url);
      if (customer.status !== 403 || customer.body.code !== 'FORBIDDEN') open.push(`${method} ${path} client : ${customer.status} ${customer.body.code}`);
    }
    expect(open).toEqual([]);
  }, 180_000);
});
