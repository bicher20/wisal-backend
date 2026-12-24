// Objectifs proposés (à valider par le client). « Atteint » n'est jamais écrit sans mesure : sans valeur, le résultat est « non mesuré ».
export const OBJECTIFS = {
  lecture: { texte: 'Recherches et fiches publiques : p95 ≤ 300 ms à 20 utilisateurs', max: 300, source: 'Proposition Wisal : part de l’API dans un TTFB « bon » de 800 ms (web.dev/articles/ttfb), le reste allant au réseau 4G et au rendu du site' },
  suggestion: { texte: 'Suggestions pendant la saisie : p95 ≤ 200 ms à 20 utilisateurs', max: 200, source: 'Proposition Wisal, d’après la limite de 100 ms ressentie comme immédiate (nngroup.com, Response Times: The 3 Important Limits), plus le réseau' },
  envoi: { texte: 'Envoi d’une demande : p95 ≤ 1 000 ms à 20 utilisateurs', max: 1000, source: 'Limite de 1 s sans rupture d’attention (nngroup.com, Response Times: The 3 Important Limits)' },
  admin: { texte: 'Écrans de l’admin : p95 ≤ 1 000 ms à 20 utilisateurs', max: 1000, source: 'Limite de 1 s sans rupture d’attention (nngroup.com, Response Times: The 3 Important Limits)' },
};
/** Écrans, dans Chrome. Les trois premiers sont les Core Web Vitals : seuil « bon », atteint pour 75 % des visites réelles ; ici, 75 % des essais. */
export const OBJECTIFS_ECRANS = {
  lcp: { texte: 'LCP (plus grand élément affiché) ≤ 2 500 ms', max: 2500, source: 'Google, Core Web Vitals (web.dev/articles/vitals)' },
  inp: { texte: 'INP (réponse à un geste) ≤ 200 ms', max: 200, source: 'Google, Core Web Vitals (web.dev/articles/vitals) ; ici, simulé par quelques gestes' },
  cls: { texte: 'CLS (décalages) ≤ 0,1', max: 0.1, source: 'Google, Core Web Vitals (web.dev/articles/vitals)' },
  tbt: { texte: 'Temps bloquant (TBT) ≤ 200 ms', max: 200, source: 'Google, « tested on average mobile hardware » (web.dev/articles/tbt)' },
  js: { texte: 'JavaScript reçu ≤ 170 Ko', max: 170, source: 'Repère de Google pour toutes les ressources critiques, compressées (web.dev/articles/performance-budgets-101, 2018) ; compté ici sur le seul JavaScript' },
};
export const OBJECTIFS_WORKER = {
  code: { texte: 'Code de connexion parti en 5 s au plus pendant un envoi de masse', max: 5000, source: 'Proposition Wisal : la personne attend devant l’écran, et 10 s est la limite d’attention (nngroup.com, Response Times: The 3 Important Limits)' },
  outbox: { texte: '5 000 droits en attente appliqués en 5 min au plus', max: 300, source: 'Proposition Wisal : au-delà de 300 s de retard, /health/ready déclare l’API « non prête » (HEALTH_OUTBOX_MAX_LAG_S)' },
};
export const verdict = (valeur, max) => (valeur === null || valeur === undefined ? 'non mesuré' : valeur <= max ? 'atteint' : 'NON atteint');
