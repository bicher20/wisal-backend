// Refuse une condition des parcours devenue vraie (attendus.mjs) : l'API et le site ont la fonction, elle doit être exigée.
//   node e2e/parcours/conditions.mjs <dossier de l'API> <dossier du site>
// Joué par le job « contrat » des PR de l'API, avec le site de main. Pas dans la CI du site : la PR qui apporte la fonction doit passer.
import { accordsNommes } from './accords.mjs';
import { conditionsDevenues } from './attendus.mjs';

const [api, site] = process.argv.slice(2);
if (!api || !site) throw new Error('usage : conditions.mjs <dossier de l’API> <dossier du site>');
const vraies = conditionsDevenues(accordsNommes({ api, site }));
if (vraies.length) {
  console.log(`::error::Présent dans l'API et le site de main, mais encore facultatif dans les parcours : ${vraies.join(', ')}. Retirer la condition (e2e/README.md, « Écrit d'avance »).`);
  process.exit(1);
}
console.log('Aucune condition des parcours devenue vraie');
