// Parcours 9, équipe et Actualités : connexion à l'admin avec mot de passe et code de l'application, publication d'un article vu sur
// le site, puis correction de son titre, visible sans attendre la fin du cache.
import { ADMIN, API, SITE } from '../e2e-env.mjs';
import { unique } from './donnees.mjs';
import { aller, appuyer, attendreChemin, attendrePage, attendreTexte, confirmer, remplir } from './navigateur.mjs';

export const nom = 'Équipe et Actualités : double authentification, article publié puis corrigé';

export async function parcours({ navigateur, equipe, etape }) {
  const page = await navigateur.page();
  await page.goto(`${ADMIN}/cms/pages`, { waitUntil: 'load' });
  await attendreChemin(page, '/connexion');
  await aller(page, page.url());
  await remplir(page, 'Email', equipe.email);
  await remplir(page, 'Mot de passe', equipe.password);
  await appuyer(page, 'Se connecter', { envoie: 'POST /api/auth/login' });
  await attendreTexte(page, 'Code de l’application');
  // Le mot de passe seul n'ouvre rien
  const sans = await page.evaluate((u) => fetch(u, { credentials: 'include' }).then((r) => r.status), `${API}/api/auth/me`);
  if (sans !== 401) throw new Error(`Session ouverte avant le code de l’application (${sans})`);
  await remplir(page, 'Code', await equipe.codeEquipe());
  await appuyer(page, 'Valider', { envoie: 'POST /api/auth/login/verify' });
  await attendreChemin(page, '/cms/pages');
  etape('équipe connectée avec le code de l’application, pas avant');

  const cle = unique(), slug = `article-exemple-${cle}`, titre = `Bien choisir son local ${cle}`, resume = `Trois points à vérifier avant de signer (${cle}). Article fictif.`;
  await appuyer(page, 'Nouvelle page');
  const fenetre = { dans: ['[role="dialog"]', 'Nouvelle page'] };
  await remplir(page, 'Titre', titre, fenetre);
  await remplir(page, 'Adresse', slug, fenetre);
  await appuyer(page, 'Enregistrer', { ...fenetre, envoie: 'POST /api/admin/cms/pages' });
  await attendreChemin(page, /^\/cms\/pages\/[0-9a-f-]{36}$/);
  await remplir(page, 'Résumé', resume);
  const publier = async () => {
    await appuyer(page, 'Publier');
    await confirmer(page, 'Publier ces modifications sur le site ?', 'Publier', 'POST /api/admin/cms/pages/*/draft/publish');
  };
  // Rien de cet article n'était en cache avant ce moment
  const publie = Date.now();
  await publier();
  await attendreTexte(page, 'Publié : le site est à jour');
  await attendrePage(`${SITE}/media`, titre);
  const lecteur = await navigateur.page();
  await aller(lecteur, `${SITE}/media/${slug}`);
  await attendreTexte(lecteur, titre);
  await attendreTexte(lecteur, resume);
  etape('article publié, visible dans Actualités');

  const corrige = `Choisir son premier local ${cle}`;
  await remplir(page, 'Titre', corrige);
  await publier();
  // Vu moins d'une minute après la première publication : le renouvellement normal du cache n'a pas pu le faire
  await attendrePage(`${SITE}/media/${slug}`, corrige, { depuis: publie });
  await aller(lecteur, `${SITE}/media/${slug}`);
  await attendreTexte(lecteur, corrige);
  etape('titre corrigé, visible sans le renouvellement normal du cache');
}
