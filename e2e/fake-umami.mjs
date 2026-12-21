// Faux Umami (v3) + faux Google Search Console pour les e2e de la mesure d'audience (aucun service réel contacté).
// Usage : FAKE_UMAMI_PORT=9193 node fake-umami.mjs
//   - POST /api/send : enregistre l'envoi (GET /__envois pour les lire, DELETE /__envois pour vider) ;
//   - lecture (clé « umami_e2e ») : /api/websites, /stats, /pageviews, /metrics, /event-data/values, /performance/*,
//     calculées à partir des envois reçus + un fond de données de DÉMONSTRATION (FAKE_UMAMI_DEMO=0 pour le couper) ;
//   - Google : /token (assertion JWT acceptée sans vérification de signature), Search Analytics, sitemaps, inspection.
import http from 'node:http';

const PORT = Number(process.env.FAKE_UMAMI_PORT ?? 9193);
const DEMO = process.env.FAKE_UMAMI_DEMO !== '0';
const WEBSITE = '7d3f9a52-3b8e-4c1d-9f6a-2e5b8c4d1a00';
const KEY = 'umami_e2e';
const sent = [];

const json = (res, status, body) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
const body = (req) => new Promise((r) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => r(b)); });
const inRange = (q) => (h) => h.at >= Number(q.get('startAt') ?? 0) && h.at <= Number(q.get('endAt') ?? Date.now() + 1);
const countBy = (items, f) => {
  const m = new Map();
  for (const i of items) { const k = f(i); if (k !== undefined && k !== null && k !== '') m.set(String(k), (m.get(String(k)) ?? 0) + 1); }
  return m;
};
const merge = (m, demo) => { for (const [k, v] of DEMO ? demo : []) m.set(k, (m.get(k) ?? 0) + v); return [...m].sort((a, b) => b[1] - a[1]); };

// Fond de démonstration (inventé) : proportions réalistes pour un lancement
const DEMO_DIM = {
  referrer: [['google.com', 412], ['facebook.com', 96], ['linkedin.com', 41], ['instagram.com', 33], ['wa.me', 18]],
  channel: [['organicSearch', 430], ['direct', 310], ['organicSocial', 170], ['referral', 64], ['email', 22]],
  device: [['mobile', 690], ['desktop', 280], ['tablet', 26]],
  browser: [['chrome', 620], ['ios', 210], ['samsung', 92], ['firefox', 41], ['edge', 33]],
  os: [['Android OS', 470], ['iOS', 240], ['Windows 10', 190], ['Mac OS', 96]],
  country: [['MA', 905], ['FR', 52], ['ES', 14], ['BE', 9]],
  city: [['Casablanca', 402], ['Rabat', 171], ['Marrakech', 96], ['Fès', 74], ['Tanger', 61], ['Agadir', 48], ['Meknès', 37]],
  path: [['/', 610], ['/immo', 302], ['/career', 214], ['/supply', 188], ['/immo/ville/casablanca', 120], ['/academy', 96], ['/transfer', 74]],
  entry: [['/', 380], ['/immo/ville/casablanca', 96], ['/career', 81], ['/supply', 60]],
  exit: [['/immo', 140], ['/', 122], ['/supply', 70]],
  utmCampaign: [['lancement-janvier', 58], ['newsletter-decembre', 21]],
  event: [['fiche_vue', 520], ['recherche', 340], ['contact', 74], ['demande_envoyee', 31], ['favori', 28], ['partage', 17], ['recherche_sans_resultat', 41], ['compte_cree', 22], ['commande_creee', 6], ['paiement_reussi', 4]],
};
const DEMO_VALUES = {
  'fiche_vue:rubrique': [['immo', 220], ['career', 140], ['supply', 90], ['transfer', 40], ['academy', 30]],
  'contact:rubrique': [['immo', 38], ['career', 15], ['supply', 9], ['transfer', 8]],
  'fiche_vue:fiche': [['/immo/annonce/plateau-medical-maarif', 61], ['/career/assistant-dentaire-rabat', 40], ['/supply/gants-nitrile-x100', 33]],
  'recherche:terme': [['local casablanca', 44], ['assistante dentaire', 31], ['fauteuil', 22], ['cabinet à reprendre rabat', 14]],
  'recherche_sans_resultat:terme': [['fauteuil occasion agadir', 9], ['radiologie panoramique', 6], ['local oujda', 5]],
  'recherche:rubrique': [['immo', 160], ['career', 98], ['supply', 52], ['academy', 30]],
  'recherche_sans_resultat:rubrique': [['immo', 18], ['supply', 13], ['equip', 10]],
  'recherche:filtres': [['city', 120], ['category,city', 64], ['max_price', 20]],
};

const hits = (q) => sent.filter(inRange(q));
function dimension(h, type) {
  const p = h.payload;
  const url = String(p.url ?? '');
  if (type === 'path' || type === 'entry' || type === 'exit') return h.type === 'event' && !p.name ? url.split('?')[0] : undefined;
  if (type === 'event') return p.name;
  if (type === 'referrer') return p.referrer ? new URL(p.referrer).hostname.replace(/^www\./, '') : undefined;
  if (type === 'device') return /Mobile|iPhone|Android/.test(p.userAgent ?? '') ? 'mobile' : 'desktop';
  if (type === 'country') return 'MA';
  if (type === 'city') return 'Casablanca';
  return undefined;
}

function series(q, startAt, endAt) {
  const days = Math.max(1, Math.round((endAt - startAt) / 86400000));
  const out = { pageviews: [], sessions: [] };
  for (let i = 0; i < days; i++) {
    const day = new Date(startAt + i * 86400000);
    const real = sent.filter((h) => !h.payload.name && h.type === 'event' && h.at >= day.getTime() && h.at < day.getTime() + 86400000).length;
    const demo = DEMO ? Math.round(120 + 60 * Math.sin(i / 2.3) + (day.getUTCDay() === 0 ? -40 : 0) + i * 2) : 0;
    out.pageviews.push({ x: day.toISOString(), y: demo + real });
    out.sessions.push({ x: day.toISOString(), y: Math.round(demo * 0.38) + real });
  }
  return out;
}

http
  .createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://local');
    const raw = await body(req);
    const q = url.searchParams;
    // ---- outils du test
    if (url.pathname === '/__envois') {
      if (req.method === 'DELETE') { sent.length = 0; return json(res, 204, {}); }
      return json(res, 200, sent);
    }
    // ---- collecte
    if (url.pathname === '/api/send') {
      const b = JSON.parse(raw);
      sent.push({ ...b, at: Date.now(), ua: req.headers['user-agent'] });
      return json(res, 200, { cache: 'x' });
    }
    // ---- faux Google
    if (url.pathname === '/token') return json(res, 200, { access_token: 'jeton-e2e', expires_in: 3600 });
    if (url.pathname.includes('/searchAnalytics/query')) {
      const b = JSON.parse(raw);
      const dim = b.dimensions[0];
      if (dim === 'date') {
        const rows = [];
        for (let d = new Date(`${b.startDate}T00:00:00Z`); d <= new Date(`${b.endDate}T00:00:00Z`); d = new Date(d.getTime() + 86400000)) {
          const i = rows.length;
          rows.push({ keys: [d.toISOString().slice(0, 10)], clicks: 18 + (i % 7) * 3, impressions: 420 + (i % 5) * 40, ctr: 0.05, position: 9.2 - i * 0.05 });
        }
        return json(res, 200, { rows });
      }
      if (dim === 'query') return json(res, 200, { rows: [['local cabinet dentaire casablanca', 96, 1210, 6.4], ['emploi assistante dentaire rabat', 61, 980, 8.1], ['wisal', 58, 140, 1.2], ['cession cabinet dentaire maroc', 22, 610, 11.4], ['gants nitrile prix maroc', 14, 890, 17.6]].map(([k, c, i, p]) => ({ keys: [k], clicks: c, impressions: i, ctr: c / i, position: p })) });
      return json(res, 200, { rows: [['https://wisal.ma/', 120, 1600, 4.2], ['https://wisal.ma/immo/ville/casablanca', 88, 1310, 6.9], ['https://wisal.ma/career', 54, 990, 9.4], ['https://wisal.ma/supply', 21, 1450, 15.2]].map(([k, c, i, p]) => ({ keys: [k], clicks: c, impressions: i, ctr: c / i, position: p })) });
    }
    if (url.pathname.endsWith('/sitemaps')) return json(res, 200, { sitemap: [{ path: 'https://wisal.ma/sitemap.xml', lastDownloaded: new Date(Date.now() - 86400000).toISOString(), errors: '0', warnings: '0', contents: [{ type: 'web', submitted: '412' }] }] });
    if (url.pathname === '/v1/urlInspection/index:inspect') {
      const b = JSON.parse(raw);
      const ok = !b.inspectionUrl.includes('supply');
      return json(res, 200, { inspectionResult: { indexStatusResult: { verdict: ok ? 'PASS' : 'NEUTRAL', coverageState: ok ? 'Envoyée et indexée' : 'Détectée, actuellement non indexée', lastCrawlTime: new Date(Date.now() - 3 * 86400000).toISOString() } } });
    }
    // ---- lecture Umami
    if (req.headers.authorization !== `Bearer ${KEY}`) return json(res, 401, { error: 'unauthorized' });
    if (url.pathname === '/api/websites') return json(res, 200, { data: [{ id: WEBSITE, domain: 'wisal.ma', name: 'Wisal.ma' }] });
    const p = url.pathname.replace(`/api/websites/${WEBSITE}`, '');
    if (p === '/active') return json(res, 200, { visitors: DEMO ? 7 : 0 });
    if (p === '/stats') {
      const h = hits(q).filter((x) => x.type === 'event' && !x.payload.name);
      const v = new Set(h.map((x) => `${x.payload.ip}|${x.payload.userAgent}`)).size;
      const base = DEMO ? { pageviews: 4120, visitors: 996, visits: 1310, bounces: 540, totaltime: 1310 * 104 } : { pageviews: 0, visitors: 0, visits: 0, bounces: 0, totaltime: 0 };
      return json(res, 200, { pageviews: base.pageviews + h.length, visitors: base.visitors + v, visits: base.visits + v, bounces: base.bounces, totaltime: base.totaltime, comparison: DEMO ? { pageviews: 3310, visitors: 812, visits: 1090, bounces: 490, totaltime: 1090 * 97 } : base });
    }
    if (p === '/pageviews') {
      const s = Number(q.get('startAt')), e = Number(q.get('endAt'));
      const cur = series(q, s, e);
      const len = e - s;
      return json(res, 200, { ...cur, ...(q.get('compare') ? { compare: series(q, s - len, s) } : {}) });
    }
    if (p === '/metrics') {
      const type = q.get('type');
      const rows = merge(countBy(hits(q), (h) => dimension(h, type)), DEMO_DIM[type] ?? []);
      return json(res, 200, rows.slice(0, Number(q.get('limit') ?? 10)).map(([x, y]) => ({ x, y })));
    }
    if (p === '/event-data/values') {
      const ev = q.get('eventName'), prop = q.get('propertyName');
      const rows = merge(countBy(hits(q).filter((h) => h.payload.name === ev), (h) => h.payload.data?.[prop]), DEMO_VALUES[`${ev}:${prop}`] ?? []);
      return json(res, 200, rows.map(([value, total]) => ({ value, total })));
    }
    if (p === '/performance/stats') {
      const v = hits(q).filter((h) => h.type === 'performance');
      const p75 = (k, d) => { const xs = v.map((h) => h.payload[k]).filter((n) => typeof n === 'number').sort((a, b) => a - b); return xs.length ? xs[Math.floor(xs.length * 0.75)] ?? xs.at(-1) : d; };
      return json(res, 200, { lcp: { p50: 1500, p75: p75('lcp', 2140), p95: 3900 }, inp: { p50: 70, p75: p75('inp', 160), p95: 420 }, cls: { p50: 0.01, p75: p75('cls', 0.04), p95: 0.18 }, fcp: { p50: 900, p75: p75('fcp', 1320), p95: 2600 }, ttfb: { p50: 220, p75: p75('ttfb', 410), p95: 1200 }, count: v.length + (DEMO ? 812 : 0) });
    }
    if (p === '/performance/metrics') {
      if (q.get('type') === 'device') return json(res, 200, [{ name: 'mobile', p50: 1700, p75: 2380, p95: 4200, count: 560 }, { name: 'desktop', p50: 1100, p75: 1490, p95: 2600, count: 252 }]);
      return json(res, 200, [{ name: '/supply', p50: 2300, p75: 3120, p95: 5200, count: 92 }, { name: '/immo', p50: 1800, p75: 2410, p95: 4100, count: 160 }, { name: '/', p50: 1300, p75: 1780, p95: 2900, count: 300 }]);
    }
    return json(res, 404, { error: 'introuvable' });
  })
  .listen(PORT, '127.0.0.1', () => console.log(`faux Umami + Google sur :${PORT}`));
