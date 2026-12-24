// Signale une condition des parcours devenue vraie (attendus.mjs) : l'API et le site ont la fonction, elle doit être exigée. Avertissement
// pendant la transition, échec ensuite (`conditionsDevenues`).
//   node e2e/parcours/conditions.mjs <dossier de l'API> <dossier du site> <dossier de l'admin>
// Joué par le job « contrat » des PR de l'API, avec le site et l'admin de main. Pas dans leur CI : la PR qui apporte la fonction doit passer.
import { accordsNommes } from './accords.mjs';
import { conditionsDevenues, ECHEANCE } from './attendus.mjs';

const [api, site, admin] = process.argv.slice(2);
if (!api || !site || !admin) throw new Error('usage : conditions.mjs <dossier de l’API> <dossier du site> <dossier de l’admin>');
const { vraies, attendues, bloquant } = conditionsDevenues(accordsNommes({ api, site, admin }));
if (!vraies.length) console.log('Aucune condition des parcours devenue vraie');
else {
  const suite = bloquant ? '' : attendues.length ? ` Pas d'échec tant que ces fonctions sont attendues : ${attendues.join(', ')}.` : ` Échec à partir du ${ECHEANCE}.`;
  console.log(`::${bloquant ? 'error' : 'warning'}::Dans le main de l'API et du site (ou de l'admin), mais encore facultatif dans les parcours : ${vraies.join(', ')}. Mettre « exige: true » dans e2e/parcours/accords.mjs.${suite}`);
}
process.exit(bloquant ? 1 : 0);
