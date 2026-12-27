import { eq, sql } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { auditLogs, listings, users } from '../src/db/schema.js';
import { purgeExpiredTrash } from '../src/modules/admin-content/admin-content.service.js';
import { storage } from '../src/shared/storage/storage.js';
import { account, makeListing } from './annonces.helpers.js';
import { flushOutbox, resetDb } from './helpers.js';

/** Compte supprimé : toute la base est relue, table par table, à la recherche de ce qui désigne la personne. */
beforeEach(resetDb);

const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
const TRACES = /zoubida|tracemarqueur|612998877|06 12 99 88 77|inpe-998877|rue-cachee|lettre-marqueur|chapeau-marqueur/i;

async function traces(): Promise<string[]> {
  const cols = await db.execute<{ t: string; c: string }>(sql`select c.table_name as t, c.column_name as c from information_schema.columns c join information_schema.tables x on x.table_name = c.table_name and x.table_schema = c.table_schema and x.table_type = 'BASE TABLE' where c.table_schema = 'public' and c.data_type in ('text', 'character varying', 'jsonb', 'json', 'ARRAY') order by 1, 2`);
  const vues: string[] = [];
  for (const { t, c } of cols.rows) {
    const r = await db.execute<{ v: string }>(sql`select ${sql.identifier(c)}::text as v from ${sql.identifier(t)} where ${sql.identifier(c)}::text ~* ${TRACES.source}`);
    if (r.rows.length) vues.push(`${t}.${c} : ${r.rows[0]!.v.slice(0, 120)}`);
  }
  return vues;
}

it('ni nom, ni e-mail, ni téléphone, ni pièce ne restent en base ou sur le disque ; un second essai ne casse rien', async () => {
  const vendeur = await account('vendeur@example.ma');
  const z = await account('zoubida.trace@example.ma', { firstName: 'Zoubida', lastName: 'Tracemarqueur', phone: '06 12 99 88 77', accountType: 'practitioner', organizationName: 'Cabinet Neutre' });
  const immo = await makeListing(vendeur.id, {});
  const offre = await makeListing(vendeur.id, { rubric: 'career' });
  const sien = await makeListing(z.id, { addressPrivate: 'Rue-cachee 12' });
  const ok = (r: { status: number; body: unknown }) => expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
  ok(await z.photo(`/api/immo/my-listings/${sien.id}/photos`));
  ok(await z.post('/api/account/verification', { professionalNumber: 'INPE-998877' }));
  ok(await z.post(`/api/immo/listings/${immo.id}/contact`, { message: 'Bonjour, ce local m’intéresse beaucoup.' }));
  ok(await z.post('/api/alerts', { rubric: 'immo', name: 'Zoubida', filters: {}, frequency: 'daily' }));
  ok(await z.post('/api/newsletter/subscribe', { email: 'zoubida.trace@example.ma' }));
  ok(await z.a.put('/api/career/profile').set('X-CSRF-Token', z.csrf).send({ headline: 'Chapeau-marqueur', profession: 'dentist', experienceLevel: 'experienced', yearsExperience: 5, city: 'Rabat', contractTypes: ['cdi'], skills: [], visibility: 'searchable' }));
  ok(await z.a.post('/api/career/profile/cv').set('X-CSRF-Token', z.csrf).attach('cv', pdf, 'CV Zoubida Tracemarqueur.pdf'));
  ok(await z.post(`/api/career/jobs/${offre.id}/apply`, { coverLetter: 'Lettre-marqueur : je souhaite rejoindre votre cabinet.' }));
  ok(await vendeur.post(`/api/account/organizations/${(await vendeur.get('/api/auth/me')).body.organizations[0].id}/members`, { email: 'zoubida.trace@example.ma', role: 'member' }));
  ok(await z.post('/api/cabinet-projects', { kind: 'creation', name: 'Cabinet de Zoubida' }));
  await flushOutbox();
  const cv = (await db.execute<{ k: string }>(sql`select storage_key as k from documents`)).rows[0]!.k;
  expect((await traces()).length).toBeGreaterThan(8);
  expect(await storage.exists('private', cv)).toBe(true);

  // Double envoi : une seule suppression
  const supprimer = () => z.send('delete', '/api/account', { password: z.user.password, confirm: 'SUPPRIMER' }).then((r) => r.status);
  const statuts = await Promise.all([supprimer(), supprimer()]);
  expect(statuts).toContain(204);
  expect(statuts.filter((s) => s >= 500)).toEqual([]);
  expect(await db.select().from(auditLogs).where(eq(auditLogs.action, 'account.deleted'))).toHaveLength(1);
  expect(await supprimer()).toBe(401);
  await flushOutbox();
  expect(await traces()).toEqual([]);
  expect(await storage.exists('private', cv)).toBe(false);
  expect((await db.select().from(users).where(eq(users.id, z.id)))[0]).toMatchObject({ status: 'disabled', firstName: 'Compte' });
  expect((await db.select().from(listings).where(eq(listings.id, sien.id)))[0]!.status).toBe('archived');
  await purgeExpiredTrash(db);
  expect(await traces()).toEqual([]);
});
