// Régénère le modèle de style MapLibre de Wisal (thème clair Protomaps, libellés en français, repli sur le nom local).
// À lancer sur un poste de développement, jamais sur le serveur :
//   npm i @protomaps/basemaps@5.7.2 && node make-style.mjs wisal-light.template.json
// Le serveur remplace ensuite __TILES_BASE__ et __PMTILES_FILE__ (voir build-morocco.sh).
import { layers, namedFlavor } from '@protomaps/basemaps';
import { writeFileSync } from 'node:fs';
const style = {
  version: 8,
  name: 'Wisal clair (Protomaps)',
  glyphs: '__TILES_BASE__/assets/fonts/{fontstack}/{range}.pbf',
  sprite: '__TILES_BASE__/assets/sprites/v4/light',
  sources: {
    protomaps: {
      type: 'vector',
      url: 'pmtiles://__TILES_BASE__/__PMTILES_FILE__',
      attribution: '<a href="https://protomaps.com">Protomaps</a> © <a href="https://www.openstreetmap.org/copyright">les contributeurs d’OpenStreetMap</a>',
    },
  },
  layers: layers('protomaps', namedFlavor('light'), { lang: 'fr' }),
};
writeFileSync(process.argv[2], JSON.stringify(style));
console.log('couches', style.layers.length);
