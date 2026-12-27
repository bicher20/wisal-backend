import { eq, sql } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { accessRequests, leads, listings, memberships } from '../src/db/schema.js';
import { runAlerts } from '../src/modules/alerts/alerts.service.js';
import { NDA_VERSION } from '../src/modules/transfer/transfer.nda.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { account, DAY, makeListing } from './annonces.helpers.js';
import type { Route } from './contrat-essais.js';
import { contiennent, lireTout, ouvertes, type Lecteur, type Lecture } from './lecture-complete.js';
import { agent, flushOutbox, joinOrg, resetDb, staffAgent } from './helpers.js';

/**
 * Prix masqué d'une cession : rien de ce que lit une personne sans droit ne dépend de ce prix. Tout est lu une fois avec un prix, puis avec un
 * autre, puis sans prix : les réponses doivent être identiques, au caractère près. Une fuite indirecte échoue donc aussi : ordre, compteur,
 * filtre, étiquette « prix élevé », calcul de budget, e-mail d'alerte. Les routes viennent du contrat : une route ajoutée est lue d'office.
 */
beforeEach(resetDb);

const [BAS, HAUT] = [2_345_671, 7_654_329];
const MONTANT = /2[^0-9a-z]{0,8}345[^0-9a-z]{0,8}671|7[^0-9a-z]{0,8}654[^0-9a-z]{0,8}329/i;
/** Filtres de prix et tris de chaque recherche, autour des deux montants (déduction par dichotomie). */
function variantes(r: Route): string[] {
  const prix = r.requete.filter((q) => /price|prix|budget|amount|montant/i.test(q.name)).map((q) => q.name);
  const tris = r.requete.find((q) => q.name === 'sort')?.schema.enum ?? [];
  const texte = r.requete.some((q) => q.name === 'q') ? ['q=cabinet'] : [];
  const oblige = r.requete.filter((q) => q.required && q.name !== 'q').map((q) => `${q.name}=transfer`).join('&');
  const seules = ['', ...texte, ...tris.map((t) => `sort=${String(t)}`), ...prix.flatMap((p) => [BAS - 1, BAS, 5_000_000, HAUT, HAUT + 1].map((v) => `${p}=${v}`)), ...(prix.length ? tris.map((t) => `${prix[0]}=5000000&sort=${String(t)}`) : [])];
  return seules.map((s) => [oblige, s].filter(Boolean).join('&'));
}

/** Ce qui change d'une lecture à l'autre sans rapport avec le prix : date du moment, lien signé, jeton de formulaire. */
const net = (l: Lecture, debut: number) =>
  l.texte
    .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, (d) => (Date.parse(d) >= debut && Date.parse(d) < debut + DAY / 2 ? 'MAINTENANT' : d))
    .replace(/"(csrfToken|uptime\w*|latencyMs|ms|tookMs)":("[^"]*"|[\d.]+)/g, '"$1":0')
    .replace(/\/api\/files\/[\w.-]+/g, '/api/files/JETON');

it('aucune réponse ni aucun e-mail ne change avec le prix masqué, pour qui n’y a pas droit', { timeout: 600_000 }, async () => {
  const debut = Date.now();
  const cedant = await account('cedant@example.ma', { organizationName: 'Cabinet Cédant' });
  const l = await makeListing(cedant.id, { rubric: 'transfer', title: 'Cabinet à céder', price: BAS, priceUnit: 'total', city: 'Rabat', details: { priceVisible: false, chairs: 2 } });
  // Deuxième cession, réglage du prix jamais rempli : masquée aussi
  const muette = await makeListing(cedant.id, { rubric: 'transfer', title: 'Cabinet sans réglage', price: BAS, priceUnit: 'total', city: 'Rabat', details: {} });
  // Prix affichés de part et d'autre : un tri ou un filtre qui lirait le prix masqué changerait l'ordre
  for (const [i, price] of [1_000_000, 5_000_000, 9_000_000].entries()) await makeListing(cedant.id, { rubric: 'transfer', title: `Cabinet affiché ${i}`, price, priceUnit: 'total', city: 'Rabat', details: { priceVisible: true } });
  const { enqueueTuples, PLATFORM, userRef } = await import('../src/modules/authz/authz.service.js');
  await enqueueTuples(db, { writes: [{ user: PLATFORM, relation: 'platform', object: `listing:${l.id}` }, { user: userRef(cedant.id), relation: 'owner', object: `listing:${l.id}` }, { user: `listing:${l.id}`, relation: 'deal', object: `data_room:${l.id}` }] });
  await flushOutbox();

  // Repreneur qui a tout fait : favori, alertes bornées, contact, financement, dossier ouvert, projet de cabinet partagé avec sa structure
  const repreneur = await account('repreneur@example.ma', { organizationName: 'Cabinet Repreneur' });
  const collegue = await account('collegue@example.ma', { organizationName: 'Cabinet Collègue' });
  const [org] = await db.select({ id: memberships.organizationId }).from(memberships).where(eq(memberships.userId, repreneur.id));
  await joinOrg(org!.id, 'collegue@example.ma', 'member');
  await flushOutbox();
  const projet = await repreneur.post('/api/cabinet-projects', { kind: 'takeover', city: 'Rabat', items: [{ kind: 'listing', refId: l.id }, { kind: 'listing', refId: muette.id }] });
  expect(projet.status, projet.text).toBe(201);
  await repreneur.post(`/api/immo/listings/${l.id}/favorite`).expect((r) => expect(r.status).toBeLessThan(300));
  await repreneur.post(`/api/immo/listings/${l.id}/contact`, { message: 'Bonjour, ce cabinet m’intéresse beaucoup.', cabinetProjectId: projet.body.id }).expect(201);
  await repreneur.post(`/api/transfer/listings/${l.id}/finance`, { personalContribution: 300_000 }).expect(201);
  const demande = await repreneur.post(`/api/transfer/listings/${l.id}/access`, { message: 'Je souhaite reprendre un cabinet à Rabat.', acceptNda: true, ndaVersion: NDA_VERSION }).expect(201);
  await repreneur.a.put(`/api/cabinet-projects/${projet.body.id}/share`).set('X-CSRF-Token', repreneur.csrf).send({ organizationId: org!.id }).expect(200);
  // Bornes voisines des deux montants, jamais égales : une alerte rend à la personne le montant qu'elle a saisi
  for (const maxPrice of [BAS + 1, 5_000_000, HAUT + 1]) await repreneur.post('/api/alerts', { rubric: 'transfer', name: `Jusqu’à ${maxPrice === 5_000_000 ? 'cinq' : maxPrice === BAS + 1 ? 'bas' : 'haut'}`, filters: { city: 'Rabat', maxPrice }, frequency: 'daily' }).expect(201);
  const ventes = await staffAgent('karim@wisal.ma', 'sales');
  await ventes.post(`/api/admin/transfer/access-requests/${demande.body.id}`, { decision: 'prequalify' }).expect(200);
  await cedant.post(`/api/transfer/my-listings/${l.id}/access-requests/${demande.body.id}`, { decision: 'approve' }).expect(200);
  await flushOutbox();

  const dossiers = await db.select().from(leads);
  const [acces] = await db.select().from(accessRequests);
  const ids = [l.id, muette.id, org!.id, repreneur.id, cedant.id, projet.body.id as string, acces!.id, ...dossiers.map((d) => d.id)];
  const slugs = [l.slug, muette.slug];
  const client = (r: Route) => !r.chemin.startsWith('/api/admin');
  const equipe = (r: Route) => r.chemin.startsWith('/api/admin') || r.chemin.startsWith('/api/transfer');
  const lecteurs: [string, Lecteur, (r: Route) => boolean][] = [['visiteur', await agent(), client], ['repreneur au dossier ouvert', repreneur, client], ['collègue du projet partagé', collegue, client]];
  for (const role of ['editor', 'notifications_manager', 'staff']) lecteurs.push([role, await staffAgent(`${role.replace('_', '-')}@wisal.ma`, role), equipe]);

  // Première lecture : toutes les adresses. Les suivantes : celles qui ont répondu (un refus ne dépend pas du prix, et ne montre rien)
  const connues = new Map<string, Set<string>>();
  const lecture = async () => {
    // Journal et compteur des e-mails remis à zéro : ils grossissent à chaque lecture, qui envoie les alertes
    await db.execute(sql`delete from email_deliveries`);
    await db.execute(sql`delete from email_usage`);
    const vues = new Map<string, string>();
    for (const [nom, p, filtre] of lecteurs) {
      const lues = await lireTout(p, { ids, slugs, filtre, variantes, seules: connues.get(nom) });
      connues.set(nom, ouvertes(lues));
      expect(contiennent(lues, MONTANT), nom).toEqual([]);
      expect(lues.filter((x) => x.statut === 200).length, nom).toBeGreaterThan(25);
      for (const x of lues) vues.set(`${nom} ${x.url}`, `${x.statut} ${net(x, debut)}`);
    }
    // Alertes : mêmes messages, au mot près
    devOutbox.length = 0;
    await db.execute(sql`update saved_searches set last_notified_at = now() - interval '8 days'`);
    await runAlerts(db);
    vues.set('e-mails d’alerte', devOutbox.map((m) => `${m.to} ${m.subject} ${m.text}`).sort().join('\n'));
    return vues;
  };
  const prix = (price: number | null) => db.execute(sql`update listings set price = ${price}, updated_at = updated_at where id in (${l.id}::uuid, ${muette.id}::uuid)`);
  // Première lecture à blanc : ouvrir une fiche ou une notification peut changer un état « lu »
  await lecture();
  const bas = await lecture();
  expect(bas.get('e-mails d’alerte')).toMatch(/affiché 0/);
  for (const autre of [HAUT, null]) {
    await prix(autre);
    const vues = await lecture();
    expect([...vues.keys()]).toEqual([...bas.keys()]);
    const changees = [...vues].filter(([k, v]) => v !== bas.get(k)).map(([k]) => k);
    expect(changees, `prix ${autre}`).toEqual([]);
  }

  // Témoin : le prix affiché change bien ces mêmes réponses, donc la comparaison voit ce qu'elle doit voir
  await db.update(listings).set({ price: HAUT, details: { priceVisible: true, chairs: 2 } }).where(eq(listings.id, l.id));
  const lues = await lireTout(repreneur, { ids, slugs, filtre: client, variantes });
  expect(contiennent(lues, MONTANT)).toEqual(expect.arrayContaining(['/api/transfer/listings', '/api/transfer/listings/{slug}', '/api/favorites']));
});
