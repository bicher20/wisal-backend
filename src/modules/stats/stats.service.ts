import { and, count, eq, gte, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../../db/client.js';
import { leads, leadStages, supplyOrders } from '../../db/schema.js';
import { redis } from '../../shared/jobs/redis.js';
import { logger } from '../../shared/utils/logger.js';
import { RUBRICS } from '../leads/leads.schema.js';
import { projectStats } from '../projets/projets.stats.js';
import { collectHealth, trackingConfig, type TrackingConfig } from './stats.collect.js';
import { STATS_EVENTS, type StatsEventDef } from './stats.catalog.js';
import { statsEnv } from './stats.env.js';
import { scCached, scCredentials, scInspect, scQuery, scSitemaps, SearchConsoleError, type ScRow } from './stats.searchconsole.js';
import { umamiGet, umamiReadConfigured, umamiWebsiteId, UmamiError } from './stats.umami.js';

export const STATS_TZ = 'Africa/Casablanca';

// ------------------------------------------------------------------ Période

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)), 'Date invalide.');
export const rangeQuery = z
  .strictObject({ from: day, to: day, compare: z.enum(['prev', 'yoy', 'none']).default('prev') })
  .refine((v) => v.from <= v.to, { path: ['to'], message: 'La fin doit suivre le début.' })
  .refine((v) => (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000 <= 400, { path: ['from'], message: 'Période de 400 jours au plus.' });
export type RangeQuery = z.infer<typeof rangeQuery>;

/** Décalage (ms) du fuseau du Maroc à une date donnée (heure d'été / Ramadan gérées par Intl). */
function tzOffsetMs(at: Date, tz = STATS_TZ): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(at).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  return asUtc - at.getTime();
}
/** Minuit (heure du Maroc) du jour donné, en millisecondes UTC. */
export function moroccoMidnight(dayStr: string): number {
  const guess = Date.parse(`${dayStr}T00:00:00Z`);
  return guess - tzOffsetMs(new Date(guess));
}
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const addYears = (d: string, n: number) => `${Number(d.slice(0, 4)) + n}${d.slice(4)}`;

export type Period = { from: string; to: string; startAt: number; endAt: number; unit: 'hour' | 'day' | 'month' };
export function periods(q: RangeQuery): { cur: Period; prev: Period | null } {
  const days = Math.round((Date.parse(q.to) - Date.parse(q.from)) / 86_400_000) + 1;
  const unit: Period['unit'] = days <= 2 ? 'hour' : days <= 120 ? 'day' : 'month';
  const mk = (from: string, to: string): Period => ({ from, to, startAt: moroccoMidnight(from), endAt: moroccoMidnight(addDays(to, 1)) - 1, unit });
  const cur = mk(q.from, q.to);
  if (q.compare === 'none') return { cur, prev: null };
  if (q.compare === 'yoy') return { cur, prev: mk(addYears(q.from, -1), addYears(q.to, -1)) };
  return { cur, prev: mk(addDays(q.from, -days), addDays(q.from, -1)) };
}

// ------------------------------------------------------------------ État de connexion

export type NotConnected = { connected: false; reason: string };
export function umamiState(): NotConnected | null {
  if (!statsEnv().UMAMI_URL) return { connected: false, reason: 'not_configured' };
  if (!umamiReadConfigured()) return { connected: false, reason: 'no_read_access' };
  return null;
}
function failure(err: unknown): NotConnected {
  if (err instanceof UmamiError || err instanceof SearchConsoleError) return { connected: false, reason: err.kind };
  logger.error({ err }, 'Statistiques : erreur inattendue');
  return { connected: false, reason: 'bad_response' };
}

// ------------------------------------------------------------------ Lecture Umami (avec cache)

type Row = { name: string; value: number };
type MetricRow = { x: string | null; y: number };

async function cached<T>(key: string, minutes: number, load: () => Promise<T>): Promise<T> {
  if (minutes <= 0) return load();
  const k = `stats:umami:${key}`;
  const hit = await redis.get(k).catch(() => null);
  if (hit) return JSON.parse(hit) as T;
  const v = await load();
  await redis.set(k, JSON.stringify(v), 'EX', minutes * 60).catch(() => undefined);
  return v;
}

async function ctx() {
  const cfg = await trackingConfig();
  const website = await umamiWebsiteId(cfg.hosts[0]!);
  const get = <T>(path: string, query: Record<string, string | number | undefined>) =>
    cached(`${website}:${path}:${JSON.stringify(query)}`, cfg.cacheMinutes, () => umamiGet<T>(`/api/websites/${website}${path}`, query));
  return { cfg, website, get };
}
type Ctx = Awaited<ReturnType<typeof ctx>>;
const rangeParams = (p: Period) => ({ startAt: p.startAt, endAt: p.endAt, timezone: STATS_TZ, unit: p.unit });

async function metric(c: Ctx, p: Period, type: string, limit = 10, extra: Record<string, string> = {}): Promise<Row[]> {
  const rows = await c.get<MetricRow[]>('/metrics', { ...rangeParams(p), type, limit, ...extra });
  return (Array.isArray(rows) ? rows : []).map((r) => ({ name: r.x ?? '', value: Number(r.y) || 0 }));
}

async function eventValues(c: Ctx, p: Period, eventName: string, propertyName: string): Promise<Row[]> {
  const rows = await c.get<{ value: string; total: number }[]>('/event-data/values', { startAt: p.startAt, endAt: p.endAt, eventName, propertyName });
  return (Array.isArray(rows) ? rows : []).map((r) => ({ name: String(r.value), value: Number(r.total) || 0 }));
}

type StatsValues = { pageviews: number; visitors: number; visits: number; bounces: number; totaltime: number };
const totalsOf = (v: Partial<StatsValues> | undefined) => {
  const visits = Number(v?.visits) || 0;
  return {
    visitors: Number(v?.visitors) || 0,
    pageviews: Number(v?.pageviews) || 0,
    visits,
    bounceRate: visits ? Math.round(((Number(v?.bounces) || 0) / visits) * 1000) / 10 : 0,
    avgDurationS: visits ? Math.round((Number(v?.totaltime) || 0) / visits) : 0,
  };
};

// ------------------------------------------------------------------ Vue d'ensemble

export async function overview(q: RangeQuery) {
  const off = umamiState();
  if (off) return off;
  try {
    const c = await ctx();
    const { cur, prev } = periods(q);
    const compare = q.compare === 'none' ? undefined : q.compare;
    const [stats, series, active, sources, channels, devices, browsers, os, countries, cities, pages, entries, campaigns] = await Promise.all([
      c.get<StatsValues & { comparison?: StatsValues }>('/stats', { ...rangeParams(cur), compare }),
      c.get<{ pageviews: { x: string; y: number }[]; sessions: { x: string; y: number }[]; compare?: { pageviews: { x: string; y: number }[]; sessions: { x: string; y: number }[] } }>('/pageviews', { ...rangeParams(cur), compare }),
      umamiGet<{ visitors: number }>(`/api/websites/${c.website}/active`).catch(() => ({ visitors: 0 })),
      metric(c, cur, 'referrer'),
      metric(c, cur, 'channel'),
      metric(c, cur, 'device'),
      metric(c, cur, 'browser'),
      metric(c, cur, 'os'),
      metric(c, cur, 'country'),
      metric(c, cur, 'city'),
      metric(c, cur, 'path'),
      metric(c, cur, 'entry'),
      metric(c, cur, 'utmCampaign'),
    ]);
    return {
      connected: true as const,
      period: cur,
      previous: prev,
      totals: totalsOf(stats),
      previousTotals: prev && stats.comparison ? totalsOf(stats.comparison) : null,
      series: (series.pageviews ?? []).map((pt, i) => ({ x: pt.x, pageviews: Number(pt.y) || 0, visits: Number(series.sessions?.[i]?.y) || 0 })),
      previousSeries: prev ? (series.compare?.pageviews ?? []).map((pt, i) => ({ x: pt.x, pageviews: Number(pt.y) || 0, visits: Number(series.compare?.sessions?.[i]?.y) || 0 })) : [],
      realtime: Number(active.visitors) || 0,
      breakdowns: { sources, channels, devices, browsers, os, countries, cities, pages, entries, campaigns },
      dashboardUrl: statsEnv().UMAMI_DASHBOARD_URL ?? null,
    };
  } catch (err) {
    return failure(err);
  }
}

// ------------------------------------------------------------------ Événements

export async function events(q: RangeQuery) {
  const off = umamiState();
  if (off) return off;
  try {
    const c = await ctx();
    const { cur, prev } = periods(q);
    const [now, before] = await Promise.all([metric(c, cur, 'event', 100), prev ? metric(c, prev, 'event', 100) : Promise.resolve([] as Row[])]);
    const prevMap = new Map(before.map((r) => [r.name, r.value]));
    const catalog = STATS_EVENTS as Record<string, StatsEventDef>;
    const known = new Set(now.map((r) => r.name));
    const items = [
      ...now.map((r) => ({ key: r.name, count: r.value, previous: prev ? (prevMap.get(r.name) ?? 0) : null })),
      // Événements du catalogue sans occurrence : affichés à 0 (un compteur absent alerte sur un marquage cassé)
      ...Object.keys(catalog).filter((k) => !known.has(k)).map((k) => ({ key: k, count: 0, previous: prev ? (prevMap.get(k) ?? 0) : null })),
    ].map((e) => ({ ...e, label: catalog[e.key]?.label ?? e.key, source: catalog[e.key]?.source ?? 'inconnu', disabled: c.cfg.disabledEvents.includes(e.key) }));
    return { connected: true as const, period: cur, previous: prev, items };
  } catch (err) {
    return failure(err);
  }
}

// ------------------------------------------------------------------ Entonnoirs par rubrique

/**
 * Demandes créées dans la période (hors exemples) et, parmi ELLES, celles abouties à ce jour : gagnées dans le CRM ou, pour une commande de
 * fournitures, commande non annulée. Une commande et sa demande comptent une fois ; une commande par carte jamais payée n'a pas de demande.
 */
async function dbFunnel(db: Db, p: Period) {
  const order = sql`exists (select 1 from ${supplyOrders} where ${supplyOrders.id}::text = ${leads.subjectId} and ${supplyOrders.status} <> 'cancelled')`;
  const rows = await db
    .select({ rubric: leads.rubric, n: count(), won: sql<number>`count(*) filter (where case when ${leads.type} = 'commande_supply' then ${order} else ${leadStages.kind} = 'won' end)::int` })
    .from(leads)
    .innerJoin(leadStages, eq(leadStages.id, leads.stageId))
    .where(and(eq(leads.isExample, false), gte(leads.createdAt, new Date(p.startAt)), lt(leads.createdAt, new Date(p.endAt + 1))))
    .groupBy(leads.rubric);
  return new Map(rows.map((r) => [String(r.rubric), { leads: Number(r.n), won: Number(r.won) }]));
}

/**
 * Entonnoir par rubrique : fiches vues → contacts (appel, WhatsApp, e-mail, formulaire) → leads (CRM) → conversions
 * (voir `dbFunnel`). Vues et contacts viennent d'Umami, leads et conversions de la base Wisal (chiffres exacts, même si la
 * mesure d'audience est coupée ou bloquée).
 */
export async function funnels(db: Db, q: RangeQuery) {
  const { cur } = periods(q);
  const base = await dbFunnel(db, cur);
  let views: Row[] = [];
  let contacts: Row[] = [];
  let audience: NotConnected | null = umamiState();
  if (!audience) {
    try {
      const c = await ctx();
      [views, contacts] = await Promise.all([eventValues(c, cur, 'fiche_vue', 'rubrique'), eventValues(c, cur, 'contact', 'rubrique')]);
    } catch (err) {
      audience = failure(err);
    }
  }
  const v = new Map(views.map((r) => [r.name, r.value]));
  const ct = new Map(contacts.map((r) => [r.name, r.value]));
  const items = RUBRICS.map((r) => {
    const steps = {
      vues: v.get(r) ?? 0,
      contacts: ct.get(r) ?? 0,
      leads: base.get(r)?.leads ?? 0,
      conversions: base.get(r)?.won ?? 0,
    };
    return { rubrique: r, ...steps, tauxContact: steps.vues ? steps.contacts / steps.vues : null, tauxLead: steps.vues ? steps.leads / steps.vues : null, tauxConversion: steps.leads ? steps.conversions / steps.leads : null };
  });
  return { connected: true as const, audience: audience ?? { connected: true as const }, period: cur, items, projets: await projectStats(db, new Date(cur.startAt), new Date(cur.endAt + 1)) };
}

// ------------------------------------------------------------------ Contenus

export async function content(q: RangeQuery) {
  const off = umamiState();
  if (off) return off;
  try {
    const c = await ctx();
    const { cur } = periods(q);
    const [pages, entries, exits, fiches, fichesRubrique] = await Promise.all([
      metric(c, cur, 'path', 50),
      metric(c, cur, 'entry', 20),
      metric(c, cur, 'exit', 20),
      eventValues(c, cur, 'fiche_vue', 'fiche'),
      eventValues(c, cur, 'fiche_vue', 'rubrique'),
    ]);
    return { connected: true as const, period: cur, pages, entries, exits, fiches: fiches.slice(0, 50), fichesRubrique };
  } catch (err) {
    return failure(err);
  }
}

// ------------------------------------------------------------------ Recherche interne

/** Un terme tapé une ou deux fois peut être un nom saisi par erreur : ni affiché, ni exporté. Les totaux le comptent. */
export const TERM_MIN = 3;
const shownTerms = (rows: Row[]) => rows.filter((r) => r.value >= TERM_MIN).slice(0, 50);

export async function search(q: RangeQuery) {
  const off = umamiState();
  if (off) return off;
  try {
    const c = await ctx();
    const { cur } = periods(q);
    const [terms, empty, byRubric, emptyByRubric, filters] = await Promise.all([
      eventValues(c, cur, 'recherche', 'terme'),
      eventValues(c, cur, 'recherche_sans_resultat', 'terme'),
      eventValues(c, cur, 'recherche', 'rubrique'),
      eventValues(c, cur, 'recherche_sans_resultat', 'rubrique'),
      eventValues(c, cur, 'recherche', 'filtres'),
    ]);
    const total = byRubric.reduce((n, r) => n + r.value, 0);
    const zero = emptyByRubric.reduce((n, r) => n + r.value, 0);
    return {
      connected: true as const,
      period: cur,
      total,
      sansResultat: zero,
      tauxSansResultat: total ? zero / total : null,
      termes: shownTerms(terms),
      termesSansResultat: shownTerms(empty),
      seuilTermes: TERM_MIN,
      parRubrique: byRubric,
      sansResultatParRubrique: emptyByRubric,
      filtres: filters.slice(0, 30),
    };
  } catch (err) {
    return failure(err);
  }
}

// ------------------------------------------------------------------ Core Web Vitals

/** Seuils officiels (web.dev) : bon ≤ premier seuil, à améliorer ≤ second, mauvais au-delà. */
export const VITALS_THRESHOLDS = { lcp: [2500, 4000], inp: [200, 500], cls: [0.1, 0.25], fcp: [1800, 3000], ttfb: [800, 1800] } as const;
type VitalKey = keyof typeof VITALS_THRESHOLDS;
export function rateVital(key: VitalKey, p75: number): 'bon' | 'a_ameliorer' | 'mauvais' {
  const [good, poor] = VITALS_THRESHOLDS[key];
  return p75 <= good ? 'bon' : p75 <= poor ? 'a_ameliorer' : 'mauvais';
}

export async function vitals(q: RangeQuery) {
  const off = umamiState();
  if (off) return off;
  try {
    const c = await ctx();
    const { cur } = periods(q);
    const p = { ...rangeParams(cur) };
    type Summary = Partial<Record<VitalKey, { p50?: number; p75?: number; p95?: number }>> & { count?: number };
    type PerfRow = { name: string | null; p50: number; p75: number; p95: number; count: number };
    const [summary, pages, devices] = await Promise.all([
      c.get<Summary | { summary?: Summary }>('/performance/stats', p),
      c.get<PerfRow[]>('/performance/metrics', { ...p, type: 'path', metric: 'lcp', limit: 20 }),
      c.get<PerfRow[]>('/performance/metrics', { ...p, type: 'device', metric: 'lcp' }),
    ]);
    const s: Summary = 'summary' in summary && summary.summary ? summary.summary : (summary as Summary);
    const metrics = (Object.keys(VITALS_THRESHOLDS) as VitalKey[]).map((k) => {
      const p75 = Number(s[k]?.p75) || 0;
      return { key: k, p50: Number(s[k]?.p50) || 0, p75, p95: Number(s[k]?.p95) || 0, note: rateVital(k, p75), seuils: VITALS_THRESHOLDS[k] };
    });
    const rows = (r: PerfRow[]) => (Array.isArray(r) ? r : []).map((x) => ({ name: x.name ?? '', p75: Number(x.p75) || 0, count: Number(x.count) || 0, note: rateVital('lcp', Number(x.p75) || 0) }));
    return { connected: true as const, period: cur, samples: Number(s.count) || 0, metrics, pagesLcp: rows(pages).sort((a, b) => b.p75 - a.p75), devicesLcp: rows(devices) };
  } catch (err) {
    return failure(err);
  }
}

// ------------------------------------------------------------------ Référencement (Search Console)

export async function searchConsoleState() {
  try {
    const cred = scCredentials();
    if (!cred) return { connected: false as const, reason: 'not_configured', serviceAccount: null };
    return { connected: true as const, serviceAccount: cred.client_email };
  } catch (err) {
    return { ...failure(err), serviceAccount: null };
  }
}

const sumRows = (rows: ScRow[]) => {
  const t = rows.reduce((a, r) => ({ clicks: a.clicks + r.clicks, impressions: a.impressions + r.impressions, pos: a.pos + r.position * r.impressions }), { clicks: 0, impressions: 0, pos: 0 });
  return { clicks: t.clicks, impressions: t.impressions, ctr: t.impressions ? t.clicks / t.impressions : 0, position: t.impressions ? t.pos / t.impressions : 0 };
};
const scRow = (r: ScRow) => ({ key: r.keys[0] ?? '', clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: Math.round(r.position * 10) / 10 });

/**
 * Données Search Console de la période : totaux (et période de comparaison), courbe par jour, requêtes et pages
 * (clics, impressions, CTR, position), plans de site soumis (erreurs, avertissements) et état d'indexation des pages
 * les plus vues dans Google (inspection d'URL, mise en cache 24 h : quota de 2 000 inspections par jour).
 */
export async function searchConsole(q: RangeQuery) {
  const state = await searchConsoleState();
  if (!state.connected) return state;
  const cfg: TrackingConfig = await trackingConfig();
  const sc = cfg.searchConsole;
  const { cur, prev } = periods(q);
  try {
    const load = (p: Period, dims: ('page' | 'query' | 'date')[], rowLimit: number) =>
      scCached(`${sc.siteUrl}:${p.from}:${p.to}:${dims.join(',')}:${rowLimit}`, sc.cacheMinutes, () => scQuery(sc.siteUrl, { startDate: p.from, endDate: p.to, dimensions: dims, rowLimit }));
    const [byDate, prevByDate, queries, pages, sitemaps] = await Promise.all([
      load(cur, ['date'], 500),
      prev ? load(prev, ['date'], 500) : Promise.resolve([] as ScRow[]),
      load(cur, ['query'], 250),
      load(cur, ['page'], 250),
      scCached(`${sc.siteUrl}:sitemaps`, sc.cacheMinutes, () => scSitemaps(sc.siteUrl)),
    ]);
    const toInspect = pages.slice(0, sc.inspectPages).map((r) => r.keys[0]!).filter(Boolean);
    const inspections = await Promise.all(
      toInspect.map((u) => scCached(`${sc.siteUrl}:inspect:${u}`, 24 * 60, () => scInspect(sc.siteUrl, u)).catch((err: unknown) => ({ url: u, verdict: 'ERREUR', coverageState: (err as Error).message, lastCrawlTime: null, indexingState: null, robotsTxtState: null, pageFetchState: null }))),
    );
    return {
      connected: true as const,
      serviceAccount: state.serviceAccount,
      siteUrl: sc.siteUrl,
      period: cur,
      previous: prev,
      totals: sumRows(byDate),
      previousTotals: prev ? sumRows(prevByDate) : null,
      series: byDate.map((r) => ({ x: r.keys[0] ?? '', clicks: r.clicks, impressions: r.impressions })).sort((a, b) => a.x.localeCompare(b.x)),
      queries: queries.map(scRow),
      pages: pages.map(scRow),
      sitemaps: sitemaps.map((s) => ({ path: s.path, lastSubmitted: s.lastSubmitted ?? null, lastDownloaded: s.lastDownloaded ?? null, pending: Boolean(s.isPending), errors: Number(s.errors ?? 0), warnings: Number(s.warnings ?? 0), submitted: (s.contents ?? []).reduce((n, x) => n + Number(x.submitted ?? 0), 0) })),
      inspections,
      indexed: inspections.filter((i) => i.verdict === 'PASS').length,
      notIndexed: inspections.filter((i) => i.verdict !== 'PASS').length,
    };
  } catch (err) {
    return { ...failure(err), serviceAccount: state.serviceAccount };
  }
}

// ------------------------------------------------------------------ Santé et réglages

export async function status() {
  const cfg = await trackingConfig();
  const env = statsEnv();
  let umami: { connected: boolean; reason?: string } = umamiState() ?? { connected: true };
  if (umami.connected) {
    try {
      await umamiWebsiteId(cfg.hosts[0]!);
    } catch (err) {
      umami = failure(err);
    }
  }
  return {
    tracking: cfg,
    collecte: { configured: Boolean(env.UMAMI_URL), health: await collectHealth(7) },
    umami,
    dashboardUrl: env.UMAMI_DASHBOARD_URL ?? null,
    purge: Boolean(env.UMAMI_DATABASE_URL),
    searchConsole: await searchConsoleState(),
    catalog: Object.entries(STATS_EVENTS as Record<string, StatsEventDef>).map(([key, d]) => ({ key, label: d.label, source: d.source, funnel: d.funnel ?? null, description: d.description, props: Object.keys(d.props) })),
  };
}

// ------------------------------------------------------------------ Export CSV

export const EXPORT_SECTIONS = ['pages', 'sources', 'pays', 'villes', 'appareils', 'evenements', 'entonnoirs', 'recherches', 'recherches-sans-resultat', 'fiches', 'vitals-pages', 'google-requetes', 'google-pages'] as const;
export type ExportSection = (typeof EXPORT_SECTIONS)[number];

/** Lignes d'une section (en-têtes français) ; null si la source n'est pas connectée. */
export async function exportRows(db: Db, section: ExportSection, q: RangeQuery): Promise<Record<string, unknown>[] | null> {
  const asRows = (rows: Row[], label: string) => rows.map((r) => ({ [label]: r.name, Nombre: r.value }));
  if (section === 'entonnoirs') {
    const f = await funnels(db, q);
    return f.items.map((i) => ({ Rubrique: i.rubrique, 'Fiches vues': i.vues, Contacts: i.contacts, Leads: i.leads, Conversions: i.conversions }));
  }
  if (section === 'google-requetes' || section === 'google-pages') {
    const s = await searchConsole(q);
    if (!s.connected || !('queries' in s)) return null;
    const list = section === 'google-requetes' ? s.queries : s.pages;
    return list.map((r) => ({ [section === 'google-requetes' ? 'Requête' : 'Page']: r.key, Clics: r.clicks, Impressions: r.impressions, CTR: `${(r.ctr * 100).toFixed(1)} %`, Position: r.position }));
  }
  if (section === 'evenements') {
    const e = await events(q);
    if (!e.connected) return null;
    return e.items.map((i) => ({ Événement: i.label, Clé: i.key, Source: i.source, Nombre: i.count, 'Période précédente': i.previous ?? '' }));
  }
  if (section === 'recherches' || section === 'recherches-sans-resultat') {
    const s = await search(q);
    if (!s.connected) return null;
    return asRows(section === 'recherches' ? s.termes : s.termesSansResultat, 'Terme');
  }
  if (section === 'fiches') {
    const c = await content(q);
    if (!c.connected) return null;
    return asRows(c.fiches, 'Fiche');
  }
  if (section === 'vitals-pages') {
    const v = await vitals(q);
    if (!v.connected) return null;
    return v.pagesLcp.map((r) => ({ Page: r.name, 'LCP p75 (ms)': Math.round(r.p75), Mesures: r.count, Note: r.note }));
  }
  const o = await overview(q);
  if (!o.connected) return null;
  const map = { pages: [o.breakdowns.pages, 'Page'], sources: [o.breakdowns.sources, 'Source'], pays: [o.breakdowns.countries, 'Pays'], villes: [o.breakdowns.cities, 'Ville'], appareils: [o.breakdowns.devices, 'Appareil'] } as const;
  const [rows, label] = map[section];
  return asRows(rows, label);
}

// ------------------------------------------------------------------ Rapport hebdomadaire

/** Chiffres d'audience de la semaine pour le rapport hebdomadaire (null : mesure non connectée ou coupée). */
export async function weeklyAudience(from: Date, to: Date) {
  const cfg = await trackingConfig();
  if (!cfg.weeklyReport) return null;
  const fmt = (d: Date) => new Intl.DateTimeFormat('fr-CA', { timeZone: STATS_TZ }).format(d);
  const q: RangeQuery = { from: fmt(from), to: fmt(new Date(to.getTime() - 1)), compare: 'prev' };
  const [o, s] = await Promise.all([overview(q), searchConsole(q).catch(() => null)]);
  const out: { visitors: number; prevVisitors: number | null; pageviews: number; prevPageviews: number | null; topSource: string | null; googleClicks: number | null; prevGoogleClicks: number | null } | null = o.connected
    ? {
        visitors: o.totals.visitors,
        prevVisitors: o.previousTotals?.visitors ?? null,
        pageviews: o.totals.pageviews,
        prevPageviews: o.previousTotals?.pageviews ?? null,
        topSource: o.breakdowns.sources[0]?.name || null,
        googleClicks: s && s.connected && 'totals' in s ? s.totals.clicks : null,
        prevGoogleClicks: s && s.connected && 'previousTotals' in s ? (s.previousTotals?.clicks ?? null) : null,
      }
    : null;
  return out;
}
