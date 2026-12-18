/**
 * Protocole d'évaluation de la qualité du géocodage au Maroc — OBLIGATOIRE avant la mise en production.
 * À lancer sur le serveur, contre la vraie base Photon :
 *   PHOTON_URL=http://127.0.0.1:2322 npx tsx scripts/geocoding-eval.ts [--min=80] [--json=rapport.json]
 *
 * Un résultat est jugé pertinent si l'un des 5 premiers résultats tombe à moins de `maxKm` du point attendu
 * (et, si `expectText` est donné, contient ce texte dans son libellé ou ses composantes).
 * Les points attendus sont des repères approximatifs connus (centres de quartiers, monuments) : la tolérance
 * en km en tient compte. Les corriger si une vérification sur le terrain montre un écart.
 */
import { writeFile } from 'node:fs/promises';
import { normalizeQuery } from '../src/modules/geo/geo.normalize.js';
import type { GeocodingResult } from '../src/modules/geo/geo.types.js';
import { PhotonProvider } from '../src/modules/geo/photon.provider.js';

type Case = {
  city: 'Casablanca' | 'Rabat' | 'Marrakech' | 'Tanger';
  category: 'ville' | 'quartier' | 'rue' | 'lieu' | 'arabe' | 'faute' | 'inverse';
  q?: string;
  reverse?: [number, number];
  expect: [number, number];
  maxKm: number;
  expectText?: string;
};

const CENTERS = { Casablanca: [33.5731, -7.5898], Rabat: [34.0209, -6.8416], Marrakech: [31.6295, -7.9811], Tanger: [35.7595, -5.834] } as const;

const CASES: Case[] = [
  // Villes (français, arabe, variantes)
  { city: 'Casablanca', category: 'ville', q: 'Casablanca', expect: [...CENTERS.Casablanca], maxKm: 10 },
  { city: 'Rabat', category: 'ville', q: 'Rabat', expect: [...CENTERS.Rabat], maxKm: 8 },
  { city: 'Marrakech', category: 'ville', q: 'Marrakech', expect: [...CENTERS.Marrakech], maxKm: 8 },
  { city: 'Tanger', category: 'ville', q: 'Tanger', expect: [...CENTERS.Tanger], maxKm: 8 },
  { city: 'Tanger', category: 'ville', q: 'Tangier', expect: [...CENTERS.Tanger], maxKm: 8 },
  { city: 'Casablanca', category: 'arabe', q: 'الدار البيضاء', expect: [...CENTERS.Casablanca], maxKm: 10 },
  { city: 'Rabat', category: 'arabe', q: 'الرباط', expect: [...CENTERS.Rabat], maxKm: 8 },
  { city: 'Marrakech', category: 'arabe', q: 'مراكش', expect: [...CENTERS.Marrakech], maxKm: 8 },
  { city: 'Tanger', category: 'arabe', q: 'طنجة', expect: [...CENTERS.Tanger], maxKm: 8 },
  // Quartiers connus
  { city: 'Casablanca', category: 'quartier', q: 'Maârif', expect: [33.586, -7.632], maxKm: 2 },
  { city: 'Casablanca', category: 'quartier', q: 'Gauthier', expect: [33.592, -7.627], maxKm: 2 },
  { city: 'Casablanca', category: 'quartier', q: 'Ain Diab', expect: [33.596, -7.68], maxKm: 3 },
  { city: 'Rabat', category: 'quartier', q: 'Agdal Rabat', expect: [33.999, -6.851], maxKm: 2 },
  { city: 'Rabat', category: 'quartier', q: 'Hay Riad', expect: [33.959, -6.87], maxKm: 3 },
  { city: 'Marrakech', category: 'quartier', q: 'Guéliz', expect: [31.637, -8.011], maxKm: 2 },
  { city: 'Marrakech', category: 'quartier', q: 'Hivernage', expect: [31.623, -8.013], maxKm: 2 },
  { city: 'Tanger', category: 'quartier', q: 'Malabata', expect: [35.777, -5.785], maxKm: 3 },
  { city: 'Casablanca', category: 'arabe', q: 'المعاريف', expect: [33.586, -7.632], maxKm: 3 },
  // Rues et avenues connues
  { city: 'Casablanca', category: 'rue', q: 'Boulevard Zerktouni Casablanca', expect: [33.585, -7.63], maxKm: 3 },
  { city: 'Casablanca', category: 'rue', q: 'Boulevard Mohammed V Casablanca', expect: [33.594, -7.613], maxKm: 3 },
  { city: 'Rabat', category: 'rue', q: 'Avenue Mohammed V Rabat', expect: [34.017, -6.835], maxKm: 3 },
  { city: 'Marrakech', category: 'rue', q: 'Avenue Mohammed VI Marrakech', expect: [31.615, -8.02], maxKm: 5 },
  { city: 'Tanger', category: 'rue', q: 'Boulevard Pasteur Tanger', expect: [35.781, -5.812], maxKm: 2 },
  // Lieux connus
  { city: 'Casablanca', category: 'lieu', q: 'Mosquée Hassan II', expect: [33.608, -7.633], maxKm: 1.5 },
  { city: 'Rabat', category: 'lieu', q: 'Tour Hassan', expect: [34.024, -6.823], maxKm: 1.5 },
  { city: 'Marrakech', category: 'lieu', q: 'Jemaa el-Fna', expect: [31.626, -7.989], maxKm: 1 },
  { city: 'Marrakech', category: 'arabe', q: 'جامع الفنا', expect: [31.626, -7.989], maxKm: 1.5 },
  { city: 'Tanger', category: 'lieu', q: 'Gare Tanger Ville', expect: [35.773, -5.794], maxKm: 2 },
  // Fautes de frappe courantes
  { city: 'Casablanca', category: 'faute', q: 'Casablanaca', expect: [...CENTERS.Casablanca], maxKm: 10 },
  { city: 'Marrakech', category: 'faute', q: 'Marakech', expect: [...CENTERS.Marrakech], maxKm: 8 },
  { city: 'Rabat', category: 'faute', q: 'Rabbat', expect: [...CENTERS.Rabat], maxKm: 8 },
  { city: 'Marrakech', category: 'faute', q: 'Gueliz', expect: [31.637, -8.011], maxKm: 2 },
  { city: 'Casablanca', category: 'faute', q: 'Maarif', expect: [33.586, -7.632], maxKm: 2 },
  { city: 'Tanger', category: 'faute', q: 'Malabatta', expect: [35.777, -5.785], maxKm: 3 },
  // Recherche inverse (la ville attendue doit apparaître)
  { city: 'Casablanca', category: 'inverse', reverse: [33.586, -7.632], expect: [33.586, -7.632], maxKm: 1, expectText: 'Casablanca' },
  { city: 'Rabat', category: 'inverse', reverse: [34.0, -6.85], expect: [34.0, -6.85], maxKm: 1, expectText: 'Rabat' },
  { city: 'Marrakech', category: 'inverse', reverse: [31.637, -8.011], expect: [31.637, -8.011], maxKm: 1, expectText: 'Marrakech' },
  { city: 'Tanger', category: 'inverse', reverse: [35.777, -5.8], expect: [35.777, -5.8], maxKm: 1, expectText: 'Tanger' },
];

function km(a: [number, number], b: [number, number]) {
  const r = (d: number) => (d * Math.PI) / 180;
  const dLat = r(b[0] - a[0]);
  const dLng = r(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a[0])) * Math.cos(r(b[0])) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

function text(r: GeocodingResult) {
  return [r.label, ...Object.values(r.components)].filter(Boolean).join(' ').toLowerCase();
}

async function main() {
  const url = process.env.PHOTON_URL;
  if (!url) {
    process.stderr.write('PHOTON_URL manquant (ex. http://127.0.0.1:2322).\n');
    process.exit(2);
  }
  const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=') as [string, string]));
  const provider = new PhotonProvider({ baseUrl: url, timeoutMs: 5000, languages: (process.env.GEOCODER_LANGUAGES ?? 'fr,en').split(',') as never });
  const rows: { case: Case; ok: boolean; bestKm: number | null; ms: number; top: string | null }[] = [];

  for (const c of CASES) {
    const t0 = performance.now();
    let results: GeocodingResult[] = [];
    try {
      results = c.reverse
        ? await provider.reverse(c.reverse[0], c.reverse[1], { limit: 5, radiusKm: 1, lang: 'fr' })
        : await provider.search(normalizeQuery(c.q!), { limit: 5, lang: 'fr', bias: { ...{ lat: CENTERS[c.city][0], lng: CENTERS[c.city][1] }, zoom: 12 } });
    } catch (err) {
      process.stderr.write(`Erreur pour « ${c.q ?? c.reverse} » : ${(err as Error).message}\n`);
    }
    const ms = Math.round(performance.now() - t0);
    const distances = results.map((r) => km(c.expect, [r.lat, r.lng]));
    const ok = results.some((r, i) => distances[i]! <= c.maxKm && (!c.expectText || text(r).includes(c.expectText.toLowerCase())));
    rows.push({ case: c, ok, bestKm: distances.length ? Number(Math.min(...distances).toFixed(2)) : null, ms, top: results[0]?.label ?? null });
  }

  const pct = (list: typeof rows) => (list.length ? Math.round((list.filter((r) => r.ok).length / list.length) * 1000) / 10 : 0);
  const by = (k: 'city' | 'category') => Object.fromEntries([...new Set(rows.map((r) => r.case[k]))].map((v) => [v, pct(rows.filter((r) => r.case[k] === v))]));
  const latencies = rows.map((r) => r.ms).sort((a, b) => a - b);
  const report = {
    date: new Date().toISOString(),
    photon: url,
    total: rows.length,
    pertinents: rows.filter((r) => r.ok).length,
    pourcentage: pct(rows),
    parVille: by('city'),
    parCategorie: by('category'),
    latenceMs: { p50: latencies[Math.floor(latencies.length / 2)], p95: latencies[Math.floor(latencies.length * 0.95)] },
    echecs: rows.filter((r) => !r.ok).map((r) => ({ requete: r.case.q ?? r.case.reverse, ville: r.case.city, categorie: r.case.category, meilleurKm: r.bestKm, premier: r.top })),
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (args.json) await writeFile(args.json, JSON.stringify({ ...report, details: rows }, null, 2));
  if (args.min && report.pourcentage < Number(args.min)) process.exit(1);
}

void main();
