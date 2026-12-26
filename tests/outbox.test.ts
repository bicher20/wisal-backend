import { execFile } from 'node:child_process';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { promisify } from 'node:util';
import { asc, desc, eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { db } from '../src/db/client.js';
import { auditLogs, outbox, staffNotifications, users } from '../src/db/schema.js';
import { enqueueTuples, PLATFORM } from '../src/modules/authz/authz.service.js';
import { fga, resetFgaClient, writeTuples, type Tuple } from '../src/modules/authz/fga.js';
import { processOutboxBatch } from '../src/modules/outbox/outbox.processor.js';
import { acquitter, rejouer, signalerEchecs } from '../src/modules/outbox/outbox.service.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { flushOutbox, resetDb, staffAgent } from './helpers.js';
import { attendre } from './tools/processus.js';

/** Outbox des droits : ordre, pannes d'OpenFGA (vrai serveur, adresse coupée pour simuler la panne), échecs définitifs. */
const adresse = env.OPENFGA_API_URL;
function panne(active: boolean) {
  (env as { OPENFGA_API_URL: string }).OPENFGA_API_URL = active ? 'http://127.0.0.1:9' : adresse;
  resetFgaClient();
}
/** Les reprises deviennent dues tout de suite. */
const echeance = () => db.execute(sql`update outbox set available_at = now() where status = 'pending'`);
const existe = async (t: Tuple) => ((await fga().read(t)).tuples ?? []).length > 0;
const statuts = async () => (await db.select().from(outbox).orderBy(asc(outbox.id))).map((r) => r.status);

let n = 0;
/** Droit propre à chaque test : le magasin OpenFGA n'est pas vidé entre deux tests. */
const droit = (relation = 'moderator'): Tuple => ({ user: `user:outbox-${Date.now()}-${++n}`, relation, object: PLATFORM });

beforeEach(resetDb);
afterEach(() => panne(false));

describe('le dernier changement d’un même droit gagne (A09-1, A06-11)', () => {
  it('octroi en échec, retrait appliqué, reprise de l’octroi : le droit reste retiré', async () => {
    const t = droit();
    await enqueueTuples(db, { writes: [t] });
    panne(true);
    await processOutboxBatch(db);
    panne(false);
    await enqueueTuples(db, { deletes: [t] });
    await flushOutbox();
    await echeance();
    await flushOutbox();
    expect(await statuts()).toEqual(['done', 'done']);
    expect(await existe(t)).toBe(false);
  });

  it('membre → admin en échec, puis admin → membre : la reprise ne redonne pas le rôle admin', async () => {
    const membre = droit('moderator');
    const admin = { ...membre, relation: 'sales' };
    await enqueueTuples(db, { writes: [membre] });
    await flushOutbox();
    await enqueueTuples(db, { deletes: [membre], writes: [admin] });
    panne(true);
    await processOutboxBatch(db);
    panne(false);
    await enqueueTuples(db, { deletes: [admin], writes: [membre] });
    await flushOutbox();
    await echeance();
    await flushOutbox();
    expect([await existe(membre), await existe(admin)]).toEqual([true, false]);
  });

  it('retrait en échec puis nouvel octroi : la reprise du retrait ne supprime pas le droit redonné', async () => {
    const t = droit();
    await enqueueTuples(db, { writes: [t] });
    await flushOutbox();
    await enqueueTuples(db, { deletes: [t] });
    panne(true);
    await processOutboxBatch(db);
    panne(false);
    await enqueueTuples(db, { writes: [t] });
    await flushOutbox();
    await echeance();
    await flushOutbox();
    expect(await existe(t)).toBe(true);
  });

  it('un message dépassé en partie applique quand même ses autres droits', async () => {
    const [a, b] = [droit(), droit()];
    await enqueueTuples(db, { writes: [a, b] });
    panne(true);
    await processOutboxBatch(db);
    panne(false);
    await enqueueTuples(db, { deletes: [a] });
    await flushOutbox();
    await echeance();
    await flushOutbox();
    expect([await existe(a), await existe(b)]).toEqual([false, true]);
  });
});

describe('transactions concurrentes sur le même droit : l’ordre des numéros est celui des validations', () => {
  it('la seconde transaction attend la validation de la première', async () => {
    const t = droit();
    const autre = droit();
    const ordre: string[] = [];
    let liberer!: () => void;
    let inscrite!: () => void;
    const attente = new Promise<void>((r) => (liberer = r));
    const premiereInscrite = new Promise<void>((r) => (inscrite = r));
    const premiere = db
      .transaction(async (tx) => {
        await enqueueTuples(tx, { writes: [t] });
        inscrite();
        await attente;
      })
      .then(() => ordre.push('octroi'));
    await premiereInscrite;
    const seconde = enqueueTuples(db, { deletes: [t] }).then(() => ordre.push('retrait'));
    // Un autre droit n'attend pas
    await enqueueTuples(db, { writes: [autre] }).then(() => ordre.push('autre'));
    await attendre(400);
    await flushOutbox();
    liberer();
    await Promise.all([premiere, seconde]);
    await flushOutbox();
    expect(ordre).toEqual(['autre', 'octroi', 'retrait']);
    expect(await existe(t)).toBe(false);
    expect(await existe(autre)).toBe(true);
  });

  it('octrois et retraits simultanés pendant que le worker tourne : OpenFGA finit comme la base', async () => {
    await db.execute(sql`create table if not exists test_outbox_etat (id int primary key, droit boolean not null)`);
    try {
      for (let tour = 0; tour < 4; tour++) {
        const t = droit();
        await db.execute(sql`truncate test_outbox_etat`);
        let fini = false;
        const worker = (async () => {
          while (!fini) if ((await processOutboxBatch(db)) === 0) await attendre(5);
        })();
        await Promise.all(
          Array.from({ length: 8 }, (_, i) =>
            db.transaction(async (tx) => {
              const donner = (i + tour) % 2 === 0;
              await attendre(Math.random() * 20);
              await enqueueTuples(tx, donner ? { writes: [t] } : { deletes: [t] });
              await attendre(Math.random() * 40);
              await tx.execute(sql`insert into test_outbox_etat values (1, ${donner}) on conflict (id) do update set droit = excluded.droit`);
              await attendre(Math.random() * 20);
            }),
          ),
        );
        fini = true;
        await worker;
        await flushOutbox();
        const etat = await db.execute<{ droit: boolean }>(sql`select droit from test_outbox_etat`);
        expect(await existe(t), `tour ${tour}`).toBe(etat.rows[0]!.droit);
      }
    } finally {
      await db.execute(sql`drop table if exists test_outbox_etat`);
    }
  });
});

describe('panne d’OpenFGA (A09-2, A09-13)', () => {
  it('20 passes pendant la panne : le message n’est jamais abandonné et passe au retour', async () => {
    const t = droit();
    await enqueueTuples(db, { writes: [t] });
    panne(true);
    for (let i = 0; i < 20; i++) {
      await echeance();
      await processOutboxBatch(db);
    }
    expect(await statuts()).toEqual(['pending']);
    const [m] = await db.select().from(outbox);
    // Reprise au plus tard cinq minutes après
    expect(m!.availableAt.getTime() - Date.now()).toBeLessThanOrEqual(5 * 60_000 + 1000);
    panne(false);
    await echeance();
    await flushOutbox();
    expect(await existe(t)).toBe(true);
  }, 180_000);

  it('50 messages en attente : une passe reste courte', async () => {
    for (let i = 0; i < 50; i++) await enqueueTuples(db, { writes: [droit()] });
    panne(true);
    const debut = Date.now();
    await processOutboxBatch(db);
    expect(Date.now() - debut).toBeLessThan(15_000);
  }, 180_000);

  it('un message refusé (400) ne bloque pas ceux qui le suivent', async () => {
    const t = droit();
    await enqueueTuples(db, { writes: [droit('relation_inconnue')] });
    await enqueueTuples(db, { writes: [t] });
    await processOutboxBatch(db);
    expect(await existe(t)).toBe(true);
    for (let i = 0; i < 10; i++) {
      await echeance();
      await processOutboxBatch(db);
    }
    expect(await statuts()).toEqual(['failed', 'done']);
    const [m] = await db.select().from(outbox).where(eq(outbox.status, 'failed'));
    expect(m!.attempts).toBe(10);
  });
});

// Ces tests vérifient l'état annoncé, pas la rapidité : le délai court des sondes échoue sur un poste très chargé
(env as { HEALTH_CHECK_TIMEOUT_MS: number }).HEALTH_CHECK_TIMEOUT_MS = 20_000;

describe('échec définitif : visible, signalé, rejouable, acquittable (A09-1)', () => {
  /** Échec définitif réel d'un ancien message (contenu valide, dépassé ou non selon le test). */
  const echec = async (payload: { writes: Tuple[]; deletes: Tuple[] }) => {
    await enqueueTuples(db, payload);
    const [m] = await db.select().from(outbox).orderBy(desc(outbox.id)).limit(1);
    await db.update(outbox).set({ status: 'failed', attempts: 10, lastError: 'relation inconnue' }).where(eq(outbox.id, m!.id));
    return m!.id;
  };
  const lire = async (id: number) => (await db.select().from(outbox).where(eq(outbox.id, id)))[0]!;
  const pret = async () => (await request(createApp()).get('/health/ready')) as { status: number; body: { status: string; checks: Record<string, string> } };
  const membre = async () => {
    const s = await staffAgent('sara@wisal.ma', 'super_admin');
    return s.id;
  };

  it('signalé une fois pour tous, rappelé le lendemain, plus jamais après acquittement ; /health/ready reste 200', async () => {
    const actorId = await membre();
    const t = droit();
    const octroi = await echec({ writes: [droit()], deletes: [] });
    const retrait = await echec({ writes: [], deletes: [t] });
    const jour = (n: number) => new Date(Date.now() + n * 25 * 3600_000);
    expect(await signalerEchecs(db)).toBe(2);
    expect(await signalerEchecs(db)).toBe(0);
    const alertes = await db.select().from(staffNotifications).where(eq(staffNotifications.category, 'system_alert'));
    expect(alertes).toHaveLength(1);
    expect(alertes[0]!.payload).toEqual({ outboxIds: [octroi, retrait], critiques: 1 });
    // Aucun compte ni droit dans le message
    expect(JSON.stringify(alertes)).not.toContain('outbox-');
    expect(await pret()).toMatchObject({ status: 200, body: { status: 'ok', checks: { outbox: 'ok', outbox_echecs: 'a_traiter' } } });
    expect(await signalerEchecs(db, jour(1))).toBe(2);
    for (const id of [octroi, retrait]) await acquitter(db, id, { actorId, motif: 'comptes supprimés' });
    expect(await signalerEchecs(db, jour(3))).toBe(0);
    expect(await pret()).toMatchObject({ status: 200, body: { status: 'ok', checks: { outbox_echecs: 'ok' } } });
    expect((await db.select().from(auditLogs).where(eq(auditLogs.action, 'outbox.acknowledged'))).map((a) => (a.meta as { motif: string }).motif)).toEqual(['comptes supprimés', 'comptes supprimés']);
  });

  it('sans destinataire réglé : e-mail aux super administrateurs, même si le résumé quotidien est coupé ; sinon aux destinataires réglés (E5)', async () => {
    const actorId = await membre();
    const [lina, parti] = [await staffAgent('lina@wisal.ma', 'editor'), await staffAgent('parti@wisal.ma', 'super_admin')];
    await db.update(users).set({ status: 'disabled' }).where(eq(users.id, parti.id));
    const c = (enabled: boolean, recipients: string[] = []) => ({ enabled, recipients });
    const base = { new_lead: c(true), overdue_callback: c(true), chat_message: c(true), daily_summary: c(false, ['compta@wisal.ma']) };
    const recus = async () => {
      devOutbox.length = 0;
      await echec({ writes: [droit()], deletes: [] });
      await signalerEchecs(db);
      return devOutbox.filter((m) => m.tag === 'system_alert').map((m) => m.to);
    };
    await setSetting(db, 'notifications.team', base, actorId);
    expect(await recus()).toEqual(['sara@wisal.ma']);
    expect((await db.select().from(staffNotifications))[0]!.emailOutcome).toBe('sent');
    await setSetting(db, 'notifications.team', { ...base, system_alert: c(true, ['technique@wisal.ma']) }, actorId);
    expect(await recus()).toEqual(['technique@wisal.ma']);
    // Coupée exprès pour cette catégorie : respecté
    await setSetting(db, 'notifications.team', { ...base, system_alert: c(false) }, lina.id);
    expect(await recus()).toEqual([]);
  });

  it('retrait valide et octroi refusé dans le même message : l’accès est retiré tout de suite, l’échec restant s’acquitte (F3)', async () => {
    const actorId = await membre();
    const [ferme, invalide] = [droit(), droit('relation_absente_du_modele')];
    await writeTuples([ferme], []);
    await enqueueTuples(db, { writes: [invalide], deletes: [ferme] });
    await processOutboxBatch(db);
    expect(await existe(ferme)).toBe(false);
    const [m] = await db.select().from(outbox).orderBy(desc(outbox.id)).limit(1);
    expect(m).toMatchObject({ status: 'pending', attempts: 1 }); // l'octroi reste signalé
    for (let i = 0; i < 9; i++) {
      await echeance();
      await processOutboxBatch(db);
    }
    expect(await lire(m!.id)).toMatchObject({ status: 'failed' });
    await acquitter(db, m!.id, { actorId, motif: 'relation supprimée du modèle' });
    expect(await signalerEchecs(db)).toBe(0);
  });

  it('un octroi refusé ne bloque pas les octrois valides, et reste signalé (S4)', async () => {
    const [ok1, invalide, ok2] = [droit(), droit('relation_absente_du_modele'), droit()];
    await enqueueTuples(db, { writes: [ok1, invalide, ok2] });
    await processOutboxBatch(db);
    expect([await existe(ok1), await existe(ok2)]).toEqual([true, true]);
    const [m] = await db.select().from(outbox).orderBy(desc(outbox.id)).limit(1);
    expect(m).toMatchObject({ status: 'pending', attempts: 1, lastError: expect.stringContaining('relation_absente_du_modele') });
    for (let i = 0; i < 9; i++) {
      await echeance();
      await processOutboxBatch(db);
    }
    expect(await lire(m!.id)).toMatchObject({ status: 'failed' });
    expect(await signalerEchecs(db)).toBe(1);
    // Sans retrait non plus : un droit retiré depuis ne revient pas pendant les reprises
    await enqueueTuples(db, { deletes: [ok1] });
    await flushOutbox();
    await rejouer(db, m!.id, await membre());
    await flushOutbox();
    expect([await existe(ok1), await existe(ok2)]).toEqual([false, true]);
  });

  /** Mandataire devant OpenFGA : compte les écritures. */
  async function compter<T>(action: (n: () => number) => Promise<T>): Promise<T> {
    let ecritures = 0;
    const serveur = http.createServer((req, res) => {
      if (req.url!.endsWith('/write')) ecritures++;
      const morceaux: Buffer[] = [];
      req.on('data', (d: Buffer) => morceaux.push(d)).on('end', () => {
        void fetch(`${adresse}${req.url}`, { method: req.method!, headers: { 'content-type': 'application/json' }, ...(morceaux.length ? { body: Buffer.concat(morceaux) } : {}) })
          .then(async (r) => res.writeHead(r.status, { 'content-type': 'application/json' }).end(await r.text()));
      });
    });
    await new Promise<void>((r) => serveur.listen(0, '127.0.0.1', r));
    (env as { OPENFGA_API_URL: string }).OPENFGA_API_URL = `http://127.0.0.1:${(serveur.address() as AddressInfo).port}`;
    resetFgaClient();
    try {
      return await action(() => ecritures);
    } finally {
      panne(false);
      serveur.closeAllConnections();
      serveur.close();
    }
  }

  it('cent droits dont un refusé : quinze appels au plus, tous les autres appliqués (T2)', async () => {
    const [retraits, octrois, invalide] = [Array.from({ length: 40 }, () => droit()), Array.from({ length: 59 }, () => droit()), droit('relation_absente_du_modele')];
    await writeTuples(retraits, []);
    await enqueueTuples(db, { deletes: retraits, writes: [...octrois.slice(0, 30), invalide, ...octrois.slice(30)] });
    const appels = await compter(async (n) => {
      await processOutboxBatch(db);
      return n();
    });
    expect(appels).toBeLessThanOrEqual(15);
    expect(await Promise.all(retraits.map(existe))).toEqual(retraits.map(() => false));
    expect(await Promise.all(octrois.map(existe))).toEqual(octrois.map(() => true));
    const [m] = await db.select().from(outbox).orderBy(desc(outbox.id)).limit(1);
    expect(m).toMatchObject({ status: 'pending', attempts: 1, lastError: expect.stringContaining('relation_absente_du_modele') });
  });

  it('arrêt demandé pendant un message : il rend la main, sans compter d’échec, et reprend au démarrage (T2)', async () => {
    const [octrois, invalide] = [Array.from({ length: 20 }, () => droit()), droit('relation_absente_du_modele')];
    await enqueueTuples(db, { writes: [invalide, ...octrois] });
    const [m] = await db.select().from(outbox).orderBy(desc(outbox.id)).limit(1);
    const appels = await compter(async (n) => {
      expect(await processOutboxBatch(db, 50, () => n() >= 3)).toBe(0);
      return n();
    });
    expect(appels).toBe(3);
    expect(await lire(m!.id)).toMatchObject({ status: 'pending', attempts: 0, outages: 0, lastError: null });
    await processOutboxBatch(db);
    expect(await Promise.all(octrois.map(existe))).toEqual(octrois.map(() => true));
  });

  it('même droit retiré et redonné dans un message : c’est un octroi, donc acquittable (F3)', async () => {
    const actorId = await membre();
    const t = droit();
    await writeTuples([t], []);
    const id = await echec({ writes: [t], deletes: [t] });
    await acquitter(db, id, { actorId, motif: 'droit voulu' });
    expect((await lire(id)).acknowledgedAt).not.toBeNull();
  });

  it('plus de 100 droits d’un coup : tous appliqués ; un ancien message trop gros se rejoue (F4)', async () => {
    const actorId = await membre();
    const lot = Array.from({ length: 230 }, () => droit());
    await enqueueTuples(db, { writes: lot });
    await flushOutbox();
    expect(await existe(lot[0]!) && (await existe(lot[229]!))).toBe(true);
    await enqueueTuples(db, { deletes: lot });
    await flushOutbox();
    for (const i of [0, 99, 100, 200, 229]) expect(await existe(lot[i]!)).toBe(false);
    expect(new Set(await statuts())).toEqual(new Set(['done']));
    // Message écrit avant ce découpage
    const [m] = await db.insert(outbox).values({ topic: 'authz.tuples', payload: { writes: lot, deletes: [] }, status: 'failed', attempts: 10 }).returning();
    await rejouer(db, m!.id, actorId);
    await flushOutbox();
    expect(await lire(m!.id)).toMatchObject({ status: 'done' });
    expect(await existe(lot[229]!)).toBe(true);
  });

  it('notification impossible : le signalement est retenté', async () => {
    await echec({ writes: [droit()], deletes: [] });
    await db.execute(sql.raw(`create or replace function test_panne_n() returns trigger language plpgsql as $$ begin raise exception 'panne simulée'; end $$`));
    await db.execute(sql.raw('create trigger test_panne_n before insert on staff_notifications for each row execute function test_panne_n()'));
    try {
      await expect(signalerEchecs(db)).rejects.toThrow();
    } finally {
      await db.execute(sql.raw('drop trigger test_panne_n on staff_notifications'));
    }
    expect(await signalerEchecs(db)).toBe(1);
  });

  it('rejeu : appliqué, sauf les droits changés depuis ; sans effet sur le retard mesuré', async () => {
    const actorId = await membre();
    const [garde, change] = [droit(), droit()];
    const id = await echec({ writes: [garde, change], deletes: [] });
    await enqueueTuples(db, { deletes: [change] });
    await flushOutbox();
    await db.update(outbox).set({ createdAt: new Date(Date.now() - 30 * 86_400_000) }).where(eq(outbox.id, id));
    await rejouer(db, id, actorId);
    expect((await pret()).body.checks.outbox).toBe('ok');
    await flushOutbox();
    expect(await lire(id)).toMatchObject({ status: 'done' });
    expect([await existe(garde), await existe(change)]).toEqual([true, false]);
    await expect(rejouer(db, id, actorId)).rejects.toMatchObject({ code: 'NOT_FAILED' });
  });

  it('acquittement refusé tant que l’accès à retirer est ouvert', async () => {
    const actorId = await membre();
    const t = droit();
    await enqueueTuples(db, { writes: [t] });
    await flushOutbox();
    const id = await echec({ writes: [], deletes: [t] });
    await expect(acquitter(db, id, { actorId, motif: 'x' })).rejects.toMatchObject({ code: 'ACCESS_STILL_OPEN' });
    panne(true);
    await expect(acquitter(db, id, { actorId, motif: 'x' })).rejects.toThrow();
    panne(false);
    expect((await lire(id)).acknowledgedAt).toBeNull();
    // Droit redonné depuis par un message plus récent : l'ancien retrait n'a plus d'objet
    await enqueueTuples(db, { writes: [t] });
    await acquitter(db, id, { actorId, motif: 'droit redonné' });
    expect((await lire(id)).acknowledgedById).toBe(actorId);
  });

  it('outil en ligne de commande : lister, rejouer, acquitter ; compte de l’équipe exigé', async () => {
    await membre();
    const [a, b] = [await echec({ writes: [droit()], deletes: [] }), await echec({ writes: [droit()], deletes: [] })];
    const outil = (...args: string[]) => promisify(execFile)(process.execPath, ['--import', 'tsx', 'scripts/outbox.ts', ...args], { env: process.env });
    expect((await outil('lister')).stdout).toContain('2 échec(s) à traiter');
    await expect(outil('rejouer', String(a), '--par', 'inconnu@example.ma')).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('--par') });
    await outil('rejouer', String(a), '--par', 'sara@wisal.ma');
    await outil('acquitter', String(b), '--par', 'sara@wisal.ma', '--motif', 'compte supprimé');
    expect([(await lire(a)).status, (await lire(b)).acknowledgedAt !== null]).toEqual(['pending', true]);
    expect((await outil('lister')).stdout).toContain('0 échec(s) à traiter');
  }, 120_000);
});
