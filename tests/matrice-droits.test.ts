/**
 * Matrice des accès : chaque route de l'API est appelée sans compte, en client, avec chaque rôle de l'équipe, et sans jeton CSRF.
 * Le droit de chaque rôle est écrit ici, à part du modèle OpenFGA : un droit élargi par erreur dans le modèle ou une garde oubliée
 * dans une route échoue. La liste des routes vient du contrat : une route ajoutée est essayée sans rien écrire ici.
 */
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { sessions } from '../src/db/schema.js';
import { adresse, remplir, routes, type Route } from './contrat-essais.js';
import { app, registeredAgent, resetDb, staffAgent } from './helpers.js';

const ROLES: Record<string, string[] | 'tout'> = {
  super_admin: 'tout',
  moderator: ['can_access_admin', 'can_moderate', 'can_manage_promotions', 'can_supervise_lab', 'can_supervise_career', 'can_manage_tags', 'can_manage_taxonomy', 'can_manage_content', 'can_manage_wisal_content', 'can_manage_accounts', 'can_view_audit', 'can_view_stats'],
  sales: ['can_access_admin', 'can_manage_leads', 'can_manage_catalog', 'can_manage_promotions', 'can_manage_orders', 'can_supervise_career', 'can_view_stats'],
  editor: ['can_access_admin', 'can_edit_content', 'can_manage_catalog', 'can_manage_tags', 'can_manage_taxonomy', 'can_manage_wisal_content'],
  notifications_manager: ['can_access_admin', 'can_manage_notifications'],
  staff: ['can_access_admin'],
};

/** Écritures ouvertes sans jeton CSRF : appels de machines ou signés, sans cookie lu. */
const SANS_CSRF = ['POST /api/emails/unsubscribe', 'POST /api/payments/cmi/callback', 'POST /api/payments/cmi/fail', 'POST /api/payments/cmi/ok', 'POST /api/promotions/events', 'POST /api/stats/collect', 'POST /api/webhooks/resend'];

/** Routes ouvertes à toute l’équipe par leur garde, puis réservées dans la route (droit commercial, demande confiée, catalogue ou modération). */
const FINS = ['GET /api/admin/crm/config/lost-reasons', 'GET /api/admin/crm/config/stages', 'GET /api/admin/crm/leads/{id}', 'POST /api/admin/crm/leads/{id}/invoiced', 'POST /api/admin/crm/leads/{id}/project-reopen', 'GET /api/admin/equip/products'];

let n = 0;
/** Une adresse IP par appel : la limite de débit globale n'est pas l'objet de l'essai. */
const ip = () => `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n++ & 255}`;
type Session = { cookie: string; csrf: string };
/** Cookies figés : une route qui en pose d’autres ne change pas la suite de l’essai. */
const figer = (ag: Awaited<ReturnType<typeof registeredAgent>>): Session => ({ cookie: ag.a.jar.getCookies({ domain: '127.0.0.1', path: '/api/auth', secure: false, script: false }).toValueString(), csrf: ag.csrf });

async function appeler(r: Route, s?: Session, avecCsrf = true) {
  const q = request(app)[r.methode](adresse(r, (nom) => (/id$/i.test(nom) ? randomUUID() : 'essai-inconnu'))).set('X-Forwarded-For', ip());
  q.set('Cookie', s?.cookie ?? 'wisal_csrf=essai');
  if (avecCsrf) q.set('X-CSRF-Token', s?.csrf ?? 'essai');
  const res = await (r.methode === 'get' ? q : q.send({}));
  return { statut: res.status, code: (res.body as { code?: string } | undefined)?.code, texte: res.status >= 500 ? res.text : '' };
}
type Vu = Awaited<ReturnType<typeof appeler>>;

/** Appelle chaque route de `liste` ; rend celles dont la réponse n’est pas celle attendue. Une erreur interne n’est jamais attendue. */
async function ecarts(liste: Route[], s: Session | undefined, attendu: (r: Route, v: Vu) => boolean, avecCsrf = true) {
  const faux: string[] = [];
  for (const r of liste) {
    const v = await appeler(r, s, avecCsrf);
    if (v.statut === 500 || !attendu(r, v)) faux.push(`${r.cle} : ${v.statut} ${v.code ?? ''} ${v.texte.slice(0, 200)}`);
  }
  return faux;
}

/** Routes qui ferment la session de l’essai. */
const FERMENT = ['POST /api/auth/logout', 'POST /api/auth/logout-all', 'POST /api/auth/refresh'];
const equipe = routes.filter((r) => r.acces === 'equipe');
const autres = routes.filter((r) => r.acces !== 'equipe' && !FERMENT.includes(r.cle));

beforeAll(resetDb);
afterAll(() => rm('./storage-test', { recursive: true, force: true }));

describe('garde de chaque route', () => {
  it('l’espace équipe est entièrement gardé, et rien d’autre ne se dit réservé à l’équipe', () => {
    expect(routes.length).toBeGreaterThan(600);
    expect(routes.filter((r) => r.chemin.startsWith('/api/admin') !== (r.acces === 'equipe')).map((r) => r.cle)).toEqual([]);
  });

  it('sans jeton CSRF, aucune écriture n’est traitée', async () => {
    const ecritures = routes.filter((r) => r.methode !== 'get');
    expect(ecritures.filter((r) => !r.csrf).map((r) => r.cle).sort()).toEqual([...SANS_CSRF].sort());
    expect(await ecarts(ecritures.filter((r) => r.csrf), undefined, (_r, v) => v.statut === 403 && v.code === 'CSRF_INVALID', false)).toEqual([]);
  }, 120_000);

  it('sans compte : 401 sur toute route de compte ou d’équipe, jamais d’erreur interne ailleurs', async () => {
    expect(await ecarts(routes, undefined, (r, v) => !['compte', 'equipe'].includes(r.acces) || v.statut === 401)).toEqual([]);
  }, 120_000);

  it('en client : 403 sur toute route d’équipe, jamais d’erreur interne ailleurs', async () => {
    const client = figer(await registeredAgent());
    expect(await ecarts(equipe, client, (_r, v) => v.statut === 403 && v.code === 'FORBIDDEN')).toEqual([]);
    expect(await ecarts(autres, client, (r, v) => r.acces !== 'compte' || v.statut !== 401)).toEqual([]);
  }, 120_000);
});

describe('droit de chaque rôle de l’équipe', () => {
  it('sans double authentification dans cette session : 403 partout, même super administrateur', async () => {
    const ag = await staffAgent('sans-mfa@wisal.ma', 'super_admin');
    await db.update(sessions).set({ mfaVerifiedAt: null }).where(eq(sessions.userId, ag.id));
    expect(await ecarts(equipe, figer(ag), (_r, v) => v.statut === 403 && v.code === 'MFA_REQUIRED')).toEqual([]);
  }, 120_000);

  it.each(Object.keys(ROLES).reverse())('%s : ses droits, et rien de plus', async (role) => {
    const s = figer(await staffAgent(`${role.replace('_', '-')}@wisal.ma`, role));
    const droits = ROLES[role]!;
    const permis = (r: Route) => droits === 'tout' || r.droits.every((d) => droits.includes(d));
    // Permis par la garde : un refus plus fin (demande non confiée, ligne inconnue) reste possible, jamais « non connecté »
    expect(await ecarts(equipe, s, (r, v) => (permis(r) ? v.statut !== 401 && (v.statut !== 403 || FINS.includes(r.cle)) : v.statut === 403 && v.code === 'FORBIDDEN'))).toEqual([]);
  }, 180_000);
});

/** Un robot, ou un copier-coller abîmé : la personne reçoit un refus, jamais « Erreur interne » (constaté sur 60 routes, dont les recherches publiques). */
describe('valeurs que la base ne sait pas lire', () => {
  const MAUVAISES = ['\0', "'", '-1', '2147483648', '99999999999999999999', '+275760-09-13'];
  it('recherches et filtres : jamais d’erreur interne', async () => {
    const [boss, client] = [figer(await staffAgent('valeurs@wisal.ma', 'super_admin')), figer(await registeredAgent({ email: 'valeurs@example.ma' }))];
    const pannes: string[] = [];
    for (const r of routes.filter((x) => x.methode === 'get'))
      for (const p of [...r.requete, ...r.chemins]) {
        const chemin = r.chemins.includes(p);
        const oblige = r.requete.filter((x) => x.required && x !== p).map((x) => `${x.name}=${encodeURIComponent(String(remplir(x.schema, { tout: false, uuid: randomUUID() }, x.name)))}`);
        for (const v of MAUVAISES) {
          const url = adresse(r, (nom) => (chemin && nom === p.name ? v : /id$/i.test(nom) ? randomUUID() : 'essai'));
          const s = r.acces === 'equipe' ? boss : client;
          const res = await request(app).get(`${url}?${[...oblige, ...(chemin ? [] : [`${p.name}=${encodeURIComponent(v)}`])].join('&')}`).set('Cookie', s.cookie).set('X-Forwarded-For', ip());
          if (res.status === 500) pannes.push(`${r.cle} ${p.name}=${JSON.stringify(v)}`);
        }
      }
    expect(pannes).toEqual([]);
  }, 180_000);

  it('caractère nul dans un formulaire, fiche liée supprimée : refus clairs', async () => {
    const client = await registeredAgent({ email: 'formulaire@example.ma' });
    const nul = await client.post('/api/alerts', { rubric: 'immo', name: 'Plateau\0', filters: { city: 'Rabat' }, frequency: 'daily' });
    expect([nul.status, nul.body.code]).toEqual([400, 'INVALID_VALUE']);
    const editeur = await staffAgent('fiches@wisal.ma', 'super_admin');
    const lien = await editeur.post('/api/admin/supply/products', { name: 'Gants nitrile', categoryId: randomUUID(), status: 'draft', variants: [{ sku: 'ESSAI-1', label: 'M', priceCents: 8000, stock: 5 }] });
    expect([lien.status, lien.body.code]).toEqual([409, 'LINKED_ITEM_MISSING']);
  });
});
