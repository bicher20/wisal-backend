// Calculs des écrans, sans Chrome : essayés dans tests/mesures.test.ts.
import { centile } from './commun.mjs';

/** Avertissements de Next par page : { '/campus': 3 }. */
export function avertissementsCache(texte) {
  const pages = {};
  for (const [, page] of texte.matchAll(/Route "([^"]+)": Unexpected cache miss/g)) pages[page] = (pages[page] ?? 0) + 1;
  return pages;
}

/** Temps bloquant : ce qui dépasse 50 ms dans chaque tâche longue, après le premier affichage. */
export const tempsBloquant = (longues, fcp) => longues.reduce((s, [debut, duree]) => { const utile = Math.min(duree, debut + duree - fcp); return s + Math.max(0, utile - 50); }, 0);

/** Lu dans la page une fois chargée, avant tout geste : le premier geste arrête la mesure du LCP. */
export const APRES_CHARGEMENT = `(() => {
  const m = window.__mesures, fcp = performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? 0;
  return { lcp: m.lcp?.ms ?? null, element: m.lcp ? m.lcp.element + (m.lcp.image === 'oui' ? ' (image)' : '') : null, cls: m.cls, fcp, tbt: (${tempsBloquant.toString()})(m.longues, fcp) };
})()`;

/** 75e centile de chaque valeur, comme les Core Web Vitals. Null sans mesure. */
export function resumerEcran(essais) {
  const p75 = (cle) => centile(essais.map((e) => e[cle]).filter((v) => v !== null && v !== undefined), 75);
  return { ...Object.fromEntries(['lcp', 'cls', 'fcp', 'tbt', 'inp', 'js', 'html', 'images', 'css', 'polices', 'donnees', 'apres'].map((c) => [c, p75(c)])), element: essais.at(-1)?.element ?? null };
}
