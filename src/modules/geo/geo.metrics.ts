/**
 * Indicateurs en mémoire du géocodage (par processus) : nombre d'appels, erreurs, cache, latences.
 * Exposés à l'équipe Wisal via GET /api/admin/geo/metrics ; chaque appel est aussi journalisé.
 */
const BUCKETS_MS = [50, 100, 250, 500, 1000, 2500, Infinity] as const;

type OpStats = { calls: number; errors: number; cacheHits: number; empty: number; latency: number[] };

const fresh = (): OpStats => ({ calls: 0, errors: 0, cacheHits: 0, empty: 0, latency: BUCKETS_MS.map(() => 0) });
let stats: Record<'search' | 'reverse', OpStats> = { search: fresh(), reverse: fresh() };
let since = new Date();

export function record(op: 'search' | 'reverse', r: { ms: number; error?: boolean; cacheHit?: boolean; results?: number }) {
  const s = stats[op];
  s.calls += 1;
  if (r.error) s.errors += 1;
  if (r.cacheHit) s.cacheHits += 1;
  if (!r.error && r.results === 0) s.empty += 1;
  const i = BUCKETS_MS.findIndex((b) => r.ms <= b);
  s.latency[i] = (s.latency[i] ?? 0) + 1;
}

export function snapshot() {
  const view = (s: OpStats) => ({
    calls: s.calls,
    errors: s.errors,
    errorRate: s.calls ? Number((s.errors / s.calls).toFixed(4)) : 0,
    cacheHitRate: s.calls ? Number((s.cacheHits / s.calls).toFixed(4)) : 0,
    emptyRate: s.calls ? Number((s.empty / s.calls).toFixed(4)) : 0,
    latencyMs: Object.fromEntries(BUCKETS_MS.map((b, i) => [b === Infinity ? '>2500' : `<=${b}`, s.latency[i] ?? 0])),
  });
  return { since: since.toISOString(), search: view(stats.search), reverse: view(stats.reverse) };
}

export function resetMetrics() {
  stats = { search: fresh(), reverse: fresh() };
  since = new Date();
}
