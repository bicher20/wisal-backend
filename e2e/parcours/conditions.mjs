// Refuse une condition des parcours devenue vraie (attendus.mjs) : l'API et le site ont la fonction, elle doit être exigée.
//   node e2e/parcours/conditions.mjs <dossier de l'API> <dossier du site> <dossier de l'admin>
// Joué par le job « contrat » des PR de l'API, avec le site et l'admin de main. Pas dans leur CI : la PR qui apporte la fonction doit passer.
import { accordsNommes } from './accords.mjs';
import { conditionsDevenues } from './attendus.mjs';

const [api, site, admin] = process.argv.slice(2);
if (!api || !site || !admin) throw new Error('usage : conditions.mjs <dossier de l’API> <dossier du site> <dossier de l’admin>');
const vraies = conditionsDevenues(accordsNommes({ api, site, admin }));
if (vraies.length) {
  console.log(`::error::Présent dans le main de l'API et du site (ou de l'admin), mais encore facultatif dans les parcours : ${vraies.join(', ')}. Retirer la condition (e2e/README.md, « Écrit d'avance »).`);
  process.exit(1);
}
console.log('Aucune condition des parcours devenue vraie');
