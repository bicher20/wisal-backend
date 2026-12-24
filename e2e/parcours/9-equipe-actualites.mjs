// Parcours 9, équipe et Actualités : connexion à l'admin avec mot de passe et code de l'application, publication d'un article vu sur
// le site, puis correction de son titre, visible sans attendre la fin du cache.
import { ADMIN, API, SITE } from '../e2e-env.mjs';
import { unique } from './donnees.mjs';
import { aller, appuyer, attendreChemin, attendrePage, attendreTexte, saisir } from './navigateur.mjs';

export const nom = 'Équipe et Actualités : double authentification, article publié puis corrigé';

export async function parcours({ navigateur, equipe, etape }) {
  const page = await navigateur.page();
  await page.goto(`${ADMIN}/cms/pages`, { waitUntil: 'load' });
  await attendreChemin(page, '/connexion');
  await aller(page, page.url());
  await saisir(page, '#email', equipe.email);
  await saisir(page, '#password', equipe.password);
  await appuyer(page, 'Se connecter');
  await attendreTexte(page, 'Code de l’application');
  // Le mot de passe seul n'ouvre rien
  const sans = await page.evaluate((u) => fetch(u, { credentials: 'include' }).then((r) => r.status), `${API}/api/auth/me`);
  if (sans !== 401) throw new Error(`Session ouverte avant le code de l’application (${sans})`);
  await saisir(page, '#code', await equipe.codeEquipe());
  await appuyer(page, 'Valider');
  await attendreChemin(page, '/cms/pages');
  etape('équipe connectée avec le code de l’application, pas avant');

  const cle = unique(), slug = `article-exemple-${cle}`, titre = `Bien choisir son local ${cle}`, resume = `Trois points à vérifier avant de signer (${cle}). Article fictif.`;
  await appuyer(page, 'Nouvelle page');
  await saisir(page, '.ant-modal #title', titre);
  await saisir(page, '.ant-modal #slug', slug);
  await appuyer(page, 'Enregistrer', { sur: '.ant-modal button' });
  await page.waitForFunction(() => /^\/cms\/pages\/[0-9a-f-]{36}$/.test(location.pathname));
  await saisir(page, '#excerpt', resume);
  const publier = async () => {
    await appuyer(page, 'Publier');
    await appuyer(page, 'Publier', { sur: '.ant-popover button, .ant-popconfirm button' });
  };
  await publier();
  await attendreTexte(page, 'Publié : le site est à jour');
  await attendrePage(`${SITE}/media`, titre);
  const lecteur = await navigateur.page();
  await aller(lecteur, `${SITE}/media/${slug}`);
  await attendreTexte(lecteur, titre);
  await attendreTexte(lecteur, resume);
  etape('article publié, visible dans Actualités');

  const corrige = `Choisir son premier local ${cle}`;
  await saisir(page, '#title', corrige);
  await publier();
  await attendrePage(`${SITE}/media/${slug}`, corrige);
  await aller(lecteur, `${SITE}/media/${slug}`);
  await attendreTexte(lecteur, corrige);
  etape('titre corrigé, visible tout de suite sur le site');
}
