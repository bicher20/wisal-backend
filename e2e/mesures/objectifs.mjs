// Objectifs proposés (à valider par le client). « Atteint » n'est jamais écrit sans mesure : sans valeur, le résultat est « non mesuré ».
export const OBJECTIFS = {
  lecture: { texte: 'Recherches et fiches publiques : p95 ≤ 300 ms à 20 utilisateurs', max: 300, source: 'Proposition Wisal : part de l’API dans un TTFB « bon » de 800 ms (web.dev/articles/ttfb), le reste allant au réseau 4G et au rendu du site' },
  suggestion: { texte: 'Suggestions pendant la saisie : p95 ≤ 200 ms à 20 utilisateurs', max: 200, source: 'Proposition Wisal, d’après la limite de 100 ms ressentie comme immédiate (nngroup.com, Response Times: The 3 Important Limits), plus le réseau' },
  envoi: { texte: 'Envoi d’une demande : p95 ≤ 1 000 ms à 20 utilisateurs', max: 1000, source: 'Limite de 1 s sans rupture d’attention (nngroup.com, Response Times: The 3 Important Limits)' },
  admin: { texte: 'Écrans de l’admin : p95 ≤ 1 000 ms à 20 utilisateurs', max: 1000, source: 'Limite de 1 s sans rupture d’attention (nngroup.com, Response Times: The 3 Important Limits)' },
};
export const verdict = (valeur, max) => (valeur === null || valeur === undefined ? 'non mesuré' : valeur <= max ? 'atteint' : 'NON atteint');
