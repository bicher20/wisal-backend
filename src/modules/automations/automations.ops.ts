/**
 * Règles « qualité/modération » et « exploitation » (#55) : pré-tri des annonces, vérifications en attente,
 * comptes inactifs (loi 09-08), rapport hebdomadaire, contrôle des sauvegardes, fichiers orphelins, newsletter.
 */
import { mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { and, count, eq, gt, gte, inArray, isNull, lt, ne, sql } from 'drizzle-orm';
import { env } from '../../config/env.js';
import type { Db } from '../../db/client.js';
import {
  academyCourses,
  academySessions,
  automationSends,
  cmsPages,
  documents,
  emailDeliveries,
  leads,
  leadStages,
  listingPrescreens,
  listings,
  newsletterDrafts,
  newsletterSubscribers,
  organizations,
  payments,
  proProfiles,
  staffNotifications,
  supplyOrders,
  users,
} from '../../db/schema.js';
import { sendMail } from '../../shared/email/mailer.js';
import { escape } from '../../shared/email/templates.js';
import { logger } from '../../shared/utils/logger.js';
import { anonymizeAccount } from '../account/account.service.js';
import { espaceDisque } from '../documents/documents.service.js';
import { referencedUuids } from '../stockage/references.js';
import { housekeeping } from '../stockage/stockage.lifecycle.js';
import { RUBRIC_LABELS } from '../leads/leads.schema.js';
import { articlePath } from '../media/media.service.js';
import { unsubscribeLink as newsletterUnsubscribeLink } from '../newsletter/newsletter.routes.js';
import { weeklyAudience } from '../stats/stats.service.js';
import { RULES_BY_KEY } from './automations.catalog.js';
import { dispatch, effectiveTemplate, renderEmail, type Target } from './automations.engine.js';
import type { RuleResult, RuleRunner } from './automations.rules.js';

const H = 3600_000;
const D = 24 * H;
const num = (v: unknown) => Number(v);
const frDate = (d: Date) => new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeZone: 'Africa/Casablanca' }).format(d);
const mad = (cents: number) => `${new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 }).format(Math.round(cents / 100)).replace(/\u202f|\u00a0/g, ' ')} MAD`;
const RUBRIC = RUBRIC_LABELS as Record<string, string>;
const one = (r: RuleResult['sent']) => ({ candidates: r, sent: r, skipped: 0, converted: 0 });

// ------------------------------------------------------------------ Pré-tri des annonces

/** Minuscules, sans accents ni ponctuation (comparaison des textes). */
export const normalize = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9@+]+/g, ' ')
    .trim();

const PHONE_RE = /(?:\+|00)?212[\s.-]*[5-7](?:[\s.-]*\d){8}|\b0[5-7](?:[\s.-]*\d){8}\b/;
const EMAIL_RE = /[A-Za-z0-9._%+-]+\s*(?:@|\(at\)|\[at\])\s*[A-Za-z0-9.-]+\.[A-Za-z]{2,}/i;
const MESSAGING_RE = /\b(whats\s?app|wa\.me|telegram|viber)\b/i;

/** Analyse une annonce : coordonnées dans le texte, mots interdits, doublons. Score : plus haut = à regarder d'abord. */
export async function prescreenListing(db: Db, l: typeof listings.$inferSelect, bannedWords: string[], duplicateDays: number) {
  const text = `${l.title}\n${l.description}`;
  const flags: { code: string; detail: string }[] = [];
  if (PHONE_RE.test(text)) flags.push({ code: 'contact_in_text', detail: 'Numéro de téléphone dans le texte' });
  if (EMAIL_RE.test(text)) flags.push({ code: 'contact_in_text', detail: 'Adresse e-mail dans le texte' });
  if (MESSAGING_RE.test(text)) flags.push({ code: 'contact_in_text', detail: 'Messagerie externe citée' });
  const norm = ` ${normalize(text)} `;
  for (const w of bannedWords) {
    const nw = normalize(w);
    if (nw && norm.includes(` ${nw} `)) flags.push({ code: 'banned_word', detail: `Mot interdit : « ${w} »` });
  }
  const since = new Date(Date.now() - duplicateDays * D);
  const normTitle = normalize(l.title);
  const normDesc = normalize(l.description).slice(0, 300);
  const others = await db
    .select({ id: listings.id, title: listings.title, description: listings.description, ownerId: listings.ownerId })
    .from(listings)
    .where(and(ne(listings.id, l.id), eq(listings.rubric, l.rubric), gt(listings.createdAt, since), ne(listings.status, 'draft')))
    .limit(2000);
  const dup = others.find((o) => (o.ownerId === l.ownerId && normalize(o.title) === normTitle) || (normDesc.length >= 60 && normalize(o.description).slice(0, 300) === normDesc));
  if (dup) flags.push({ code: 'duplicate', detail: `Doublon probable de « ${dup.title} »` });
  const weights: Record<string, number> = { duplicate: 50, banned_word: 40, contact_in_text: 30 };
  const score = Math.min(200, flags.reduce((s, f) => s + (weights[f.code] ?? 10), 0));
  await db
    .insert(listingPrescreens)
    .values({ listingId: l.id, score, flags, listingUpdatedAt: l.updatedAt })
    .onConflictDoUpdate({ target: listingPrescreens.listingId, set: { score, flags, listingUpdatedAt: l.updatedAt, checkedAt: new Date() } });
  return { score, flags };
}

const listingPrescreen: RuleRunner = {
  async run(db, ctx) {
    const rows = await db
      .select({ l: listings })
      .from(listings)
      .leftJoin(listingPrescreens, eq(listingPrescreens.listingId, listings.id))
      .where(and(eq(listings.status, 'pending_review'), sql`(${listingPrescreens.listingId} is null or ${listingPrescreens.listingUpdatedAt} < ${listings.updatedAt})`))
      .limit(200);
    let sent = 0;
    for (const { l } of rows) {
      const r = await prescreenListing(db, l, ctx.cfg.params.bannedWords as string[], num(ctx.cfg.params.duplicateDays));
      if (r.score >= num(ctx.cfg.params.alertScore)) {
        const t: Target = {
          subjectKey: `pretri:${l.id}:${l.updatedAt.toISOString()}`,
          vars: { title: l.title, rubric: RUBRIC[l.rubric] ?? l.rubric, score: String(r.score), motifs: r.flags.map((f) => f.detail).join(' ; ') },
          path: '/moderation',
          meta: { listingId: l.id },
        };
        if ((await dispatch(db, 'listing_prescreen', t, ctx)) === 'sent') sent++;
      }
    }
    return { candidates: rows.length, sent, skipped: 0, converted: 0 };
  },
};

// ------------------------------------------------------------------ Vérifications en attente

const verificationReminder: RuleRunner = {
  async run(db, ctx) {
    const hours = num(ctx.cfg.params.hours);
    const before = new Date(ctx.now.getTime() - hours * H);
    const [[orgs], [pros], [profiles]] = await Promise.all([
      db.select({ n: count() }).from(organizations).where(and(eq(organizations.verificationStatus, 'pending'), lt(organizations.createdAt, before))),
      db.select({ n: count() }).from(users).where(and(eq(users.professionalVerification, 'pending'), lt(users.updatedAt, before))),
      db.select({ n: count() }).from(proProfiles).where(and(eq(proProfiles.status, 'pending'), lt(sql`coalesce(${proProfiles.submittedAt}, ${proProfiles.createdAt})`, before))),
    ]);
    const parts = [
      [orgs?.n ?? 0, 'structure(s) (laboratoires, fournisseurs, cabinets)'],
      [pros?.n ?? 0, 'praticien(s)'],
      [profiles?.n ?? 0, 'fiche(s) Aménagement et travaux'],
    ].filter(([n]) => Number(n) > 0);
    const total = parts.reduce((s, [n]) => s + Number(n), 0);
    if (total === 0) return { candidates: 0, sent: 0, skipped: 0, converted: 0 };
    const t: Target = { subjectKey: `verifications:${ctx.now.toISOString().slice(0, 10)}`, vars: { count: String(total), hours: String(hours), detail: parts.map(([n, l]) => `${n} ${l}`).join(', ') }, path: '/verifications' };
    return one((await dispatch(db, 'verification_reminder', t, ctx)) === 'sent' ? 1 : 0);
  },
};

// ------------------------------------------------------------------ Comptes inactifs (loi 09-08)

const inactiveAccounts: RuleRunner = {
  async run(db, ctx) {
    const months = num(ctx.cfg.params.inactiveMonths);
    const graceDays = num(ctx.cfg.params.graceDays);
    const finalDays = num(ctx.cfg.params.finalNoticeDays);
    const max = num(ctx.cfg.params.maxPerRun);
    const limitDate = new Date(ctx.now);
    limitDate.setUTCMonth(limitDate.getUTCMonth() - months);
    const lastSeen = sql<Date>`coalesce(${users.lastLoginAt}, ${users.createdAt})`;
    const anonymizeAt = new Date(ctx.now.getTime() + graceDays * D);
    // 1. Premier avertissement (une fois par période d'inactivité : la clé porte la date de dernière visite)
    const rows = await db
      .select({ id: users.id, email: users.email, firstName: users.firstName, lastSeen })
      .from(users)
      .where(
        and(
          eq(users.kind, 'customer'),
          eq(users.status, 'active'),
          eq(users.isExample, false),
          sql`${lastSeen} < ${limitDate}`,
          sql`not exists (select 1 from automation_sends s where s.rule_key = 'inactive_accounts' and s.subject_key = 'inactif:' || ${users.id} || ':' || to_char(${lastSeen} at time zone 'UTC', 'YYYY-MM-DD'))`,
        ),
      )
      .limit(max);
    let sent = 0;
    for (const u of rows) {
      const t: Target = {
        subjectKey: `inactif:${u.id}:${new Date(u.lastSeen).toISOString().slice(0, 10)}`,
        userId: u.id,
        email: u.email,
        vars: { firstName: u.firstName, months: String(months), date: frDate(anonymizeAt) },
        path: `/connexion?methode=code&email=${encodeURIComponent(u.email)}`,
        bellPath: '/espace',
        meta: { stage: 1, lastSeen: new Date(u.lastSeen).toISOString(), anonymizeAt: anonymizeAt.toISOString() },
      };
      if ((await dispatch(db, 'inactive_accounts', t, ctx)) === 'sent') sent++;
    }
    // Avertissements en cours (hors dernier rappel), sans reconnexion depuis : dernier rappel puis anonymisation
    const pending = await db
      .select({ id: automationSends.id, subjectKey: automationSends.subjectKey, userId: automationSends.userId, meta: automationSends.meta, createdAt: automationSends.createdAt })
      .from(automationSends)
      .where(and(eq(automationSends.ruleKey, 'inactive_accounts'), eq(automationSends.status, 'sent'), isNull(automationSends.convertedAt), sql`${automationSends.subjectKey} not like '%:rappel'`, sql`not (${automationSends.meta} ? 'anonymizedAt')`))
      .limit(max * 4);
    let anonymized = 0;
    for (const s of pending) {
      if (!s.userId) continue;
      const [u] = await db.select().from(users).where(eq(users.id, s.userId));
      // Reconnexion : le compte sort du cycle (plus de rappel, pas d'anonymisation)
      if (!u || u.status !== 'active' || (u.lastLoginAt && u.lastLoginAt > s.createdAt)) continue;
      const due = new Date(s.createdAt.getTime() + graceDays * D);
      if (due <= ctx.now) {
        try {
          await anonymizeAccount(db, u, null);
          await db.update(automationSends).set({ meta: { ...s.meta, anonymizedAt: ctx.now.toISOString() } }).where(eq(automationSends.id, s.id));
          anonymized++;
        } catch (err) {
          // Structure avec d'autres membres : laissée à l'équipe (inscrit dans le journal de la règle)
          await db.update(automationSends).set({ meta: { ...s.meta, anonymizedAt: null, blocked: err instanceof Error ? err.message : 'refus' } }).where(eq(automationSends.id, s.id));
          logger.warn({ err, userId: s.userId }, 'Compte inactif non anonymisé');
        }
      } else if (due.getTime() - ctx.now.getTime() <= finalDays * D) {
        const t: Target = {
          subjectKey: `${s.subjectKey}:rappel`,
          userId: u.id,
          email: u.email,
          vars: { firstName: u.firstName, months: String(months), date: frDate(due) },
          path: `/connexion?methode=code&email=${encodeURIComponent(u.email)}`,
          bellPath: '/espace',
          emailVariant: 'rappel',
          meta: { stage: 2, anonymizeAt: due.toISOString() },
        };
        if ((await dispatch(db, 'inactive_accounts', t, ctx)) === 'sent') sent++;
      }
    }
    return { candidates: rows.length + pending.length, sent: sent + anonymized, skipped: 0, converted: 0 };
  },
  converted: async (db, s) => {
    if (!s.userId) return false;
    const [u] = await db.select({ l: users.lastLoginAt }).from(users).where(eq(users.id, s.userId));
    return Boolean(u?.l && u.l > s.createdAt);
  },
};

// ------------------------------------------------------------------ Rapport hebdomadaire

async function weekFigures(db: Db, from: Date, to: Date) {
  const between = <T extends { getSQL: () => unknown }>(col: T) => and(gte(col as never, from), lt(col as never, to));
  const [[signups], [leadCount], [won], [orders], [paid], [emails], [conv]] = await Promise.all([
    db.select({ n: count() }).from(users).where(and(eq(users.kind, 'customer'), eq(users.isExample, false), between(users.createdAt))),
    db.select({ n: count() }).from(leads).where(and(eq(leads.isExample, false), between(leads.createdAt))),
    db.select({ n: count() }).from(leads).innerJoin(leadStages, eq(leadStages.id, leads.stageId)).where(and(eq(leadStages.kind, 'won'), eq(leads.isExample, false), between(leads.closedAt))),
    db.select({ n: count(), total: sql<number>`coalesce(sum(${supplyOrders.totalCents}), 0)::int` }).from(supplyOrders).where(and(ne(supplyOrders.status, 'cancelled'), between(supplyOrders.createdAt))),
    db.select({ n: count(), total: sql<number>`coalesce(sum(${payments.amountCents}), 0)::int` }).from(payments).where(and(eq(payments.status, 'paid'), between(payments.paidAt))),
    db.select({ n: count() }).from(emailDeliveries).where(and(inArray(emailDeliveries.status, ['sent', 'delivered', 'bounced', 'complained', 'delivery_failed']), between(emailDeliveries.createdAt))),
    db.select({ n: count() }).from(automationSends).where(between(automationSends.convertedAt)),
  ]);
  return {
    signups: signups?.n ?? 0,
    leads: leadCount?.n ?? 0,
    won: won?.n ?? 0,
    orders: orders?.n ?? 0,
    ordersTotal: orders?.total ?? 0,
    paid: paid?.total ?? 0,
    emails: emails?.n ?? 0,
    conversions: conv?.n ?? 0,
  };
}

export async function weeklyReportData(db: Db, now = new Date()) {
  const end = new Date(now);
  end.setUTCHours(0, 0, 0, 0);
  const start = new Date(end.getTime() - 7 * D);
  const prevStart = new Date(start.getTime() - 7 * D);
  const [cur, prev] = await Promise.all([weekFigures(db, start, end), weekFigures(db, prevStart, start)]);
  return { start, end, cur, prev };
}

const weeklyReport: RuleRunner = {
  async run(db, ctx) {
    const { start, end, cur, prev } = await weeklyReportData(db, ctx.now);
    const diff = (a: number, b: number) => (b === 0 ? (a === 0 ? '=' : 'nouveau') : `${a >= b ? '+' : ''}${Math.round(((a - b) / b) * 100)} %`);
    const rate = (w: number, l: number) => (l ? `${Math.round((w / l) * 100)} %` : '—');
    const lines: [string, string, string][] = [
      ['Inscriptions', String(cur.signups), diff(cur.signups, prev.signups)],
      ['Leads reçus', String(cur.leads), diff(cur.leads, prev.leads)],
      ['Leads gagnés', `${cur.won} (${rate(cur.won, cur.leads)})`, diff(cur.won, prev.won)],
      ['Commandes Fournitures', `${cur.orders} — ${mad(cur.ordersTotal)}`, diff(cur.ordersTotal, prev.ordersTotal)],
      ['Paiements en ligne encaissés', mad(cur.paid), diff(cur.paid, prev.paid)],
      ['Relances automatiques converties', String(cur.conversions), diff(cur.conversions, prev.conversions)],
      ['E-mails envoyés', String(cur.emails), diff(cur.emails, prev.emails)],
    ];
    // Audience (Umami) et Google (Search Console) : lignes ajoutées seulement si la mesure est connectée et activée
    const audience = await weeklyAudience(start, end).catch(() => null);
    if (audience) {
      const vs = (a: number, b: number | null) => (b === null ? '—' : diff(a, b));
      lines.unshift(
        ['Visiteurs du site', String(audience.visitors), vs(audience.visitors, audience.prevVisitors)],
        ['Pages vues', String(audience.pageviews), vs(audience.pageviews, audience.prevPageviews)],
      );
      if (audience.topSource) lines.push(['Première source de visites', audience.topSource, '']);
      if (audience.googleClicks !== null) lines.push(['Clics depuis Google', String(audience.googleClicks), vs(audience.googleClicks, audience.prevGoogleClicks)]);
    }
    const table = `<table role="presentation" cellpadding="6" style="border-collapse:collapse;width:100%">${lines.map(([a, b, c]) => `<tr><td>${escape(a)}</td><td style="text-align:right"><strong>${escape(b)}</strong></td><td style="text-align:right;color:#666">${escape(c)}</td></tr>`).join('')}</table>`;
    const t: Target = {
      subjectKey: `semaine:${start.toISOString().slice(0, 10)}`,
      vars: { periode: frDate(start), tableauHtml: table, resume: `${audience ? `${audience.visitors} visiteurs, ` : ''}${cur.signups} inscriptions, ${cur.leads} leads, ${cur.orders} commandes, ${cur.emails} e-mails` },
      path: '/',
      meta: { cur, prev, audience },
    };
    return one((await dispatch(db, 'weekly_report', t, ctx)) === 'sent' ? 1 : 0);
  },
};

// ------------------------------------------------------------------ Sauvegardes

/** État de la dernière sauvegarde réussie (fichier témoin écrit par le service « sauvegarde » : secondes Unix). */
export async function backupStatus(file = env.BACKUP_STATUS_FILE, now = new Date()) {
  if (!file) return { configured: false as const };
  try {
    const raw = (await readFile(file, 'utf8')).trim();
    const at = new Date(Number(raw) * 1000);
    if (!Number.isFinite(at.getTime()) || Number(raw) <= 0) return { configured: true as const, lastSuccessAt: null, ageHours: null, error: 'Fichier témoin illisible' };
    return { configured: true as const, lastSuccessAt: at, ageHours: Math.round(((now.getTime() - at.getTime()) / H) * 10) / 10 };
  } catch {
    return { configured: true as const, lastSuccessAt: null, ageHours: null, error: 'Aucune sauvegarde réussie enregistrée (fichier témoin absent)' };
  }
}

const backupCheck: RuleRunner = {
  async run(db, ctx) {
    const st = await backupStatus(env.BACKUP_STATUS_FILE, ctx.now);
    if (!st.configured) return { candidates: 0, sent: 0, skipped: 0, converted: 0 };
    const max = num(ctx.cfg.params.maxAgeHours);
    let detail: string | null = null;
    if (st.lastSuccessAt === null) detail = st.error ?? 'Sauvegarde introuvable';
    else if ((st.ageHours ?? 0) > max) detail = `Dernière sauvegarde réussie le ${frDate(st.lastSuccessAt)} (il y a ${st.ageHours} h, maximum ${max} h).`;
    if (!detail) return { candidates: 1, sent: 0, skipped: 0, converted: 0 };
    const t: Target = { subjectKey: `sauvegarde:${ctx.now.toISOString().slice(0, 10)}`, vars: { detail }, path: '/' };
    return one((await dispatch(db, 'backup_check', t, ctx)) === 'sent' ? 1 : 0);
  },
};

// ------------------------------------------------------------------ Publications programmées en retard

/** Page programmée qui n'est pas sortie (adresse prise entre-temps, contenu refusé…) : signalée une fois par date prévue. */
const cmsScheduleLate: RuleRunner = {
  async run(db, ctx) {
    const avant = new Date(ctx.now.getTime() - num(ctx.cfg.params.minutes) * 60_000);
    const pages = await db.select({ id: cmsPages.id, title: cmsPages.title, publishAt: cmsPages.publishAt }).from(cmsPages).where(and(eq(cmsPages.status, 'scheduled'), lt(cmsPages.publishAt, avant))).limit(50);
    let sent = 0;
    for (const p of pages) {
      const date = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Africa/Casablanca' }).format(p.publishAt!);
      const t: Target = { subjectKey: `page:${p.id}:${p.publishAt!.toISOString()}`, vars: { titre: p.title, date }, path: `/cms/pages/${p.id}` };
      if ((await dispatch(db, 'cms_schedule_late', t, ctx)) === 'sent') sent++;
    }
    return { candidates: pages.length, sent, skipped: 0, converted: 0 };
  },
};

// ------------------------------------------------------------------ Espace disque

/** Alerte avant le disque plein (A11-9) : les envois échouent et PostgreSQL peut s'arrêter s'il partage le même disque. */
const diskSpace: RuleRunner = {
  async run(db, ctx) {
    const d = env.STORAGE_DRIVER === 'local' ? await espaceDisque() : null;
    if (!d) return { candidates: 0, sent: 0, skipped: 0, converted: 0 };
    const pct = Math.floor((d.libre / d.total) * 100);
    if (pct >= num(ctx.cfg.params.minFreePct)) return { candidates: 1, sent: 0, skipped: 0, converted: 0 };
    const t: Target = { subjectKey: `disque:${ctx.now.toISOString().slice(0, 10)}`, vars: { pct: String(pct), libre: fmtSize(d.libre) }, path: '/', meta: d };
    return one((await dispatch(db, 'disk_space', t, ctx)) === 'sent' ? 1 : 0);
  },
};

// ------------------------------------------------------------------ Fichiers orphelins

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const QUARANTINE = 'quarantaine';

async function walk(dir: string, base: string, out: { rel: string; full: string; size: number; mtime: Date }[]) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await walk(full, base, out);
    else if (e.isFile()) {
      const s = await stat(full);
      out.push({ rel: path.relative(base, full), full, size: s.size, mtime: s.mtime });
    }
  }
}

export async function scanOrphans(db: Db, opts: { graceDays: number; root?: string; now?: Date }) {
  const root = path.resolve(opts.root ?? env.STORAGE_LOCAL_ROOT);
  const now = opts.now ?? new Date();
  const files: { rel: string; full: string; size: number; mtime: Date }[] = [];
  for (const vis of ['public', 'private']) await walk(path.join(root, vis), root, files);
  const old = files.filter((f) => now.getTime() - f.mtime.getTime() > opts.graceDays * D);
  const uuidsOf = (f: { rel: string }) => f.rel.toLowerCase().match(UUID_RE) ?? [];
  // Prudence : un fichier sans identifiant dans son chemin n'est jamais considéré orphelin
  const withIds = old.filter((f) => uuidsOf(f).length > 0);
  const refs = await referencedUuids(db, [...new Set(withIds.flatMap(uuidsOf))]);
  // Documents privés (A11-8) : rangés sous l'identifiant de leur dossier (compte, demande, annonce), presque toujours cité.
  // Seule une ligne de `documents` qui porte ce chemin exact garde le fichier. Brouillons du studio visuel : règle générale.
  const cleDocument = (f: { rel: string }) => {
    const [zone, dossier, ...reste] = f.rel.split(path.sep);
    return zone === 'private' && dossier !== 'visuels' ? [dossier, ...reste].join('/') : null;
  };
  const connus = new Set((await db.selectDistinct({ k: documents.storageKey }).from(documents)).map((r) => r.k));
  const orphans = withIds.filter((f) => {
    const cle = cleDocument(f);
    return cle ? !connus.has(cle) : !uuidsOf(f).some((u) => refs.has(u));
  });
  return { root, scanned: files.length, orphans };
}

const fmtSize = (b: number) => (b > 1e9 ? `${(b / 1e9).toFixed(1)} Go` : b > 1e6 ? `${(b / 1e6).toFixed(1)} Mo` : `${Math.ceil(b / 1e3)} Ko`);

const orphanFiles: RuleRunner = {
  async run(db, ctx) {
    if (env.STORAGE_DRIVER !== 'local') return { candidates: 0, sent: 0, skipped: 0, converted: 0 };
    const quarantine = ctx.cfg.params.mode === 'quarantine';
    // Stockage léger : candidatures expirées, documents orphelins, médias inutilisés, fichiers temporaires (même passage)
    const house = await housekeeping(db, { root: path.resolve(env.STORAGE_LOCAL_ROOT), graceDays: num(ctx.cfg.params.graceDays), quarantine, now: ctx.now });
    const { root, orphans } = await scanOrphans(db, { graceDays: num(ctx.cfg.params.graceDays), now: ctx.now });
    const day = ctx.now.toISOString().slice(0, 10);
    if (quarantine) {
      for (const f of orphans) {
        const dest = path.join(root, QUARANTINE, day, f.rel);
        await mkdir(path.dirname(dest), { recursive: true });
        await rename(f.full, dest);
      }
      // Purge de la quarantaine au-delà du délai (dossiers datés AAAA-MM-JJ)
      const purgeBefore = new Date(ctx.now.getTime() - num(ctx.cfg.params.purgeDays) * D).toISOString().slice(0, 10);
      for (const d of await readdir(path.join(root, QUARANTINE)).catch(() => [] as string[])) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d < purgeBefore) await rm(path.join(root, QUARANTINE, d), { recursive: true, force: true });
      }
    }
    const total = orphans.length + house.orphanDocuments.count + house.media.count;
    if (total === 0) return { candidates: 0, sent: 0, skipped: 0, converted: 0 };
    const size = orphans.reduce((s, f) => s + f.size, 0) + house.orphanDocuments.bytes + house.media.bytes;
    const t: Target = {
      subjectKey: `orphelins:${day}`,
      vars: { count: String(total), size: fmtSize(size), action: quarantine ? `déplacés en quarantaine (${QUARANTINE}/${day}), supprimés dans ${num(ctx.cfg.params.purgeDays)} jours` : 'aucune (rapport seulement)' },
      path: '/automatisations',
      meta: { files: orphans.slice(0, 50).map((f) => f.rel), size, documents: house.orphanDocuments, media: house.media, temp: house.temp, applications: house.applications },
    };
    const r = await dispatch(db, 'orphan_files', t, ctx);
    return { candidates: total, sent: r === 'sent' ? 1 : 0, skipped: 0, converted: 0 };
  },
};

// ------------------------------------------------------------------ Newsletter mensuelle

const period = (d: Date) => d.toISOString().slice(0, 7);
const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

/** Prépare le brouillon du mois (articles, annonces, formations) : jamais envoyé sans validation de l'équipe. */
export async function buildNewsletterDraft(db: Db, now = new Date(), maxItems = 5) {
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const articles = await db
    .select({ type: cmsPages.type, slug: cmsPages.slug, title: cmsPages.title, excerpt: cmsPages.excerpt })
    .from(cmsPages)
    .where(and(inArray(cmsPages.type, ['article', 'guide']), eq(cmsPages.status, 'published'), gte(cmsPages.publishedAt, from), lt(cmsPages.publishedAt, to), eq(cmsPages.locale, 'fr')))
    .limit(maxItems);
  const byRubric = await db
    .select({ rubric: listings.rubric, n: sql<number>`count(*)::int` })
    .from(listings)
    .where(and(eq(listings.status, 'published'), gte(listings.publishedAt, from), lt(listings.publishedAt, to)))
    .groupBy(listings.rubric);
  const sessions = await db
    .select({ title: academyCourses.title, slug: academyCourses.slug, startsAt: academySessions.startsAt, city: academySessions.city })
    .from(academySessions)
    .innerJoin(academyCourses, eq(academyCourses.id, academySessions.courseId))
    .where(and(eq(academySessions.status, 'scheduled'), eq(academyCourses.status, 'published'), gte(academySessions.startsAt, to), lt(academySessions.startsAt, new Date(to.getTime() + 45 * D))))
    .orderBy(academySessions.startsAt)
    .limit(maxItems);
  const u = (p: string) => escape(`${env.WEB_URL}${p}`);
  const sections: string[] = [];
  if (articles.length) sections.push(`<h2>À lire</h2><ul>${articles.map((a) => `<li><a href="${u(articlePath(a.type, a.slug))}">${escape(a.title)}</a>${a.excerpt ? ` — ${escape(a.excerpt)}` : ''}</li>`).join('')}</ul>`);
  if (byRubric.length) sections.push(`<h2>Nouvelles annonces</h2><ul>${byRubric.map((r) => `<li><a href="${u(`/${r.rubric}`)}">${escape(RUBRIC[r.rubric] ?? r.rubric)}</a> : ${r.n} nouvelle(s) annonce(s)</li>`).join('')}</ul>`);
  if (sessions.length) sections.push(`<h2>Formations à venir</h2><ul>${sessions.map((s) => `<li><a href="${u(`/academy/${s.slug}`)}">${escape(s.title)}</a> — ${escape(frDate(s.startsAt))}${s.city ? `, ${escape(s.city)}` : ''}</li>`).join('')}</ul>`);
  const def = RULES_BY_KEY.newsletter_monthly!;
  const tpl = (await effectiveTemplate(db, def))!;
  const mois = `${MONTHS[from.getUTCMonth()]} ${from.getUTCFullYear()}`;
  const vars = { mois, sommaireHtml: sections.join('') || '<p>(Aucun contenu publié ce mois-ci : complétez ce brouillon avant validation.)</p>', link: env.WEB_URL };
  const fillVars = (s: string) => s.replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, k: string) => (k in vars ? (k.endsWith('Html') ? vars[k as keyof typeof vars] : escape(vars[k as keyof typeof vars])) : ''));
  return { period: period(from), subject: fillVars(tpl.subject).replace(/&#39;/g, '’'), body: fillVars(tpl.body), empty: sections.length === 0 };
}

/** Envoi d'une newsletter validée aux abonnés confirmés (priorité marketing : uniquement en mode Pro). */
export async function sendNewsletterDraft(db: Db, id: string) {
  // Début d'envoi posé en base : le texte est figé jusqu'à la fin, modification et abandon sont refusés (automations.service.ts)
  const [d] = await db
    .update(newsletterDrafts)
    .set({ sentAt: sql`coalesce(${newsletterDrafts.sentAt}, now())` })
    .where(and(eq(newsletterDrafts.id, id), eq(newsletterDrafts.status, 'approved')))
    .returning();
  if (!d) return 0;
  // Marquée « envoyée » une fois tous les abonnés traités : un arrêt au milieu est repris au passage suivant. La clé d'unicité
  // garantit un seul e-mail par abonné, même si deux tâches tournent en même temps (A09-11)
  let complet = true;
  let traites = 0;
  const subs = await db.select({ email: newsletterSubscribers.email }).from(newsletterSubscribers).where(eq(newsletterSubscribers.status, 'confirmed'));
  for (const s of subs) {
    const body = `${d.body}<p style="font-size:13px;color:#666"><a href="${escape(newsletterUnsubscribeLink(s.email))}">Se désinscrire de la newsletter</a></p>`;
    const mail = renderEmail({ subject: d.subject, body }, {});
    await sendMail({ to: s.email, ...mail, tag: 'newsletter_issue', priority: 'marketing', audience: 'user', cle: `newsletter:${id}:${s.email}` }).then(
      () => void traites++,
      (err: unknown) => {
        complet = false;
        logger.error({ err, draftId: id }, 'Newsletter : envoi en échec, repris au passage suivant');
      },
    );
  }
  if (complet) await db.update(newsletterDrafts).set({ status: 'sent', sentAt: new Date(), recipients: subs.length }).where(and(eq(newsletterDrafts.id, id), eq(newsletterDrafts.status, 'approved')));
  // Personne n'a rien reçu (journal indisponible) : la newsletter redevient modifiable
  else if (!traites) await db.update(newsletterDrafts).set({ sentAt: null }).where(and(eq(newsletterDrafts.id, id), eq(newsletterDrafts.status, 'approved')));
  return subs.length;
}

const newsletterMonthly: RuleRunner = {
  async run(db, ctx) {
    let sent = 0;
    // Brouillons validés : partent dès que le mode Pro est actif
    if (ctx.proMode) {
      for (const d of await db.select({ id: newsletterDrafts.id }).from(newsletterDrafts).where(eq(newsletterDrafts.status, 'approved'))) sent += await sendNewsletterDraft(db, d.id);
    }
    if (ctx.now.getUTCDate() < num(ctx.cfg.params.dayOfMonth)) return { candidates: 0, sent, skipped: 0, converted: 0 };
    const draft = await buildNewsletterDraft(db, ctx.now, num(ctx.cfg.params.maxItems));
    const [created] = await db.insert(newsletterDrafts).values({ period: draft.period, subject: draft.subject, body: draft.body }).onConflictDoNothing().returning({ id: newsletterDrafts.id });
    if (created) {
      await db.insert(staffNotifications).values({ category: 'weekly_report', title: `Newsletter de ${draft.period} prête à relire`, summary: ctx.proMode ? 'Validez-la pour l’envoyer.' : 'Validez-la : elle partira au passage en mode Pro.', link: '/automatisations?onglet=newsletter', payload: { automation: 'newsletter_monthly', draftId: created.id }, emailOutcome: 'skipped_disabled' });
    }
    return { candidates: created ? 1 : 0, sent, skipped: 0, converted: 0 };
  },
};

export const OPS_RUNNERS: Record<string, RuleRunner> = {
  listing_prescreen: listingPrescreen,
  verification_reminder: verificationReminder,
  inactive_accounts: inactiveAccounts,
  weekly_report: weeklyReport,
  backup_check: backupCheck,
  disk_space: diskSpace,
  cms_schedule_late: cmsScheduleLate,
  orphan_files: orphanFiles,
  newsletter_monthly: newsletterMonthly,
};

