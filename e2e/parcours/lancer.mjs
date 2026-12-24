// Lance la pile, crée les données, joue les parcours dans l'ordre, puis arrête tout. Voir README.md § « Parcours de la CI ».
//   node parcours/lancer.mjs                 tous les parcours
//   node parcours/lancer.mjs 1 2             seulement ceux-là
//   node parcours/lancer.mjs --donnees       API, worker et données, deux fois de suite, sans site, admin ni Chrome
// Code de sortie : 0 si tout passe. Captures (en échec) et journaux masqués dans E2E_SORTIE.
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ICI = path.dirname(fileURLToPath(import.meta.url));
const options = process.argv.slice(2);
const donneesSeules = options.includes('--donnees');
const choisis = options.filter((o) => /^\d+$/.test(o));
const sortie = path.resolve(process.env.E2E_SORTIE ?? path.join(ICI, '..', 'captures', 'parcours'));
const bruts = mkdtempSync(path.join(tmpdir(), 'wisal-parcours-'));
mkdirSync(sortie, { recursive: true });

// Avant l'import de e2e-env.mjs, qui lit ces variables
const api = path.resolve(process.env.BACKEND_DIR ?? path.join(ICI, '..', '..'));
process.env.BACKEND_DIR = api;
process.env.WORKER_LOG = path.join(bruts, 'worker.log');
process.env.E2E_STATE = path.join(bruts, 'etat');
process.env.E2E_SHOTS = sortie;
process.env.REDIS_DB ??= new URL(process.env.REDIS_URL ?? 'redis://localhost').pathname.slice(1) || '0';
const { ADMIN, API, SITE, viderLimites } = await import('../e2e-env.mjs');
const { creerPile, masquer } = await import('./pile.mjs');

const noter = (l) => appendFileSync(path.join(sortie, 'parcours.log'), `${new Date().toISOString()} ${masquer(l)}\n`);
const dire = (l) => {
  console.log(masquer(l));
  noter(l);
};
/** Annotation visible sur la page de l'exécution GitHub. */
const annoter = (type, l) => process.env.GITHUB_ACTIONS && console.log(`::${type}::${masquer(l).replace(/%/g, '%25').replace(/\n/g, '%0A')}`);

const dossier = (nom) => {
  if (donneesSeules) return undefined;
  if (!process.env[nom]) throw new Error(`${nom} manquant : dossier du dépôt, déjà construit`);
  return path.resolve(process.env[nom]);
};
const pile = creerPile({ api, site: dossier('SITE_DIR'), admin: dossier('ADMIN_DIR'), urls: { api: API, site: SITE, admin: ADMIN }, bruts, journaux: sortie });
const echecs = [];
let navigateur;
try {
  await pile.demarrer();
  const { creerEquipe, ...donnees } = await import('./donnees.mjs');
  if (donneesSeules) {
    for (const passage of [1, 2]) {
      await viderLimites();
      const equipe = await creerEquipe(pile);
      // Chaque donnée de départ doit être publique une fois créée
      const publics = { annonceImmo: 'immo/listings', cession: 'transfer/listings', produit: 'supply/products', offre: 'career/jobs', materiel: 'equip/products', laboratoire: 'lab/labs', formation: 'academy/courses', evenement: 'campus/events', professionnel: 'pros' };
      for (const [quoi, chemin] of Object.entries(publics)) {
        await viderLimites();
        const { slug } = await donnees[quoi](equipe);
        const r = await fetch(`${API}/api/${chemin}/${slug}`);
        if (!r.ok) throw new Error(`${quoi} : ${chemin}/${slug} invisible (${r.status})`);
      }
      dire(`✔ données créées, passage ${passage}`);
    }
  } else {
    const fichiers = readdirSync(ICI)
      .filter((f) => /^\d+-.*\.mjs$/.test(f) && (!choisis.length || choisis.includes(f.split('-')[0])))
      .sort((a, b) => parseInt(a) - parseInt(b));
    if (!fichiers.length) throw new Error(`Aucun parcours pour : ${choisis.join(' ')}`);
    const { ouvrirNavigateur } = await import('./navigateur.mjs');
    const equipe = await creerEquipe(pile);
    dire('✔ équipe prête');
    navigateur = await ouvrirNavigateur({ captures: sortie, noter });
    for (const f of fichiers) {
      const { nom, parcours } = await import(`./${f}`);
      const debut = Date.now();
      dire(`— ${nom}`);
      try {
        // Chaque parcours est un visiteur différent, mais tous viennent de la même adresse
        await viderLimites();
        await parcours({
          navigateur,
          equipe,
          etape: (l) => dire(`  ✔ ${l}`),
          avertir: (l) => {
            dire(`  ! ${l}`);
            annoter('warning', `${nom} : ${l}`);
          },
        });
        dire(`  OK en ${Math.round((Date.now() - debut) / 1000)} s`);
      } catch (e) {
        echecs.push(nom);
        dire(`  ÉCHEC : ${e.message}`);
        noter(e.stack ?? '');
        annoter('error', `${nom} : ${e.message}`);
        await navigateur.captures(f.replace('.mjs', ''));
      }
      await navigateur.fermerPages();
      pile.verifier();
    }
  }
} catch (e) {
  echecs.push('pile et données');
  dire(`ÉCHEC : ${e.message}`);
  noter(e.stack ?? '');
  annoter('error', e.message);
} finally {
  await navigateur?.fermer().catch(() => undefined);
  await pile.arreter();
}
console.log(echecs.length ? `PARCOURS_ECHEC ${echecs.join(' ; ')}` : 'PARCOURS_OK');
process.exit(echecs.length ? 1 : 0);
