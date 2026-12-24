// Parcours 3, Immobilier : un praticien publie une annonce en six étapes, l'équipe l'approuve, elle apparaît sur le site.
import { ADMIN, SITE } from '../e2e-env.mjs';
import { compte, fichier, unique } from './donnees.mjs';
import { aller, appuyer, attendreChemin, attendrePage, attendreTexte, choisir, element, joindre, remplir } from './navigateur.mjs';

export const nom = 'Immobilier : publication, modération, mise en ligne';

export async function parcours({ navigateur, equipe, etape }) {
  const { api } = await compte('annonceur', { firstName: 'Leila' });
  const titre = `Plateau médical lumineux ${unique()}`;
  const page = await navigateur.page({ cookies: api.cookies() });
  await aller(page, `${SITE}/immo/publier`);

  await appuyer(page, 'Location', { sur: '[role="radio"]', debut: true });
  await choisir(page, 'Type de bien', 'Plateau médical');
  await appuyer(page, 'Continuer');
  await choisir(page, 'Ville', 'Rabat');
  await remplir(page, 'Quartier', 'Agdal');
  await appuyer(page, 'Continuer');
  await remplir(page, 'Titre de l’annonce', titre);
  await remplir(page, 'Description', 'Plateau au deuxième étage avec ascenseur, quatre pièces et arrivées d’eau, pour un cabinet de deux fauteuils. Annonce fictive.');
  await remplir(page, 'Surface', '110');
  await appuyer(page, 'Enregistrer et continuer', { envoie: 'POST /api/immo/my-listings' });
  await attendreTexte(page, 'Glissez vos photos ici');
  etape('brouillon enregistré');

  await joindre(page, 'input[type="file"]', await fichier('facade.jpg'));
  // Photo enregistrée, pas son aperçu : pendant l'envoi, « Continuer » répond « Ajoutez au moins une photo », puis efface ce message
  await element(page, 'ul[aria-label="Photos de l’annonce"] img[alt="Photo 1"]');
  await appuyer(page, 'Continuer');
  await remplir(page, 'Prix', '15000');
  await appuyer(page, 'Continuer');
  await attendreTexte(page, '1 photo(s)');
  await appuyer(page, 'Envoyer en vérification', { envoie: 'POST /api/immo/my-listings/*/submit' });
  await attendreTexte(page, 'Annonce envoyée en vérification');
  etape('annonce envoyée avec sa photo');

  const admin = await navigateur.page({ cookies: equipe.api.cookies() });
  await aller(admin, `${ADMIN}/moderation/annonces`);
  await appuyer(admin, titre);
  await appuyer(admin, 'Approuver et publier', { envoie: 'POST /api/admin/moderation/listings/*/decision' });
  await attendreTexte(admin, 'Annonce publiée');
  etape('annonce approuvée dans l’admin');

  await aller(page, `${SITE}/espace/annonces`);
  await element(page, 'li[data-ad][data-status="published"]');
  await attendreTexte(page, titre);
  await attendrePage(`${SITE}/immo?city=Rabat`, titre);
  const visiteur = await navigateur.page();
  await aller(visiteur, `${SITE}/immo?city=Rabat`);
  await appuyer(visiteur, titre);
  await attendreChemin(visiteur, /^\/immo\/annonce\//);
  await attendreTexte(visiteur, 'Être rappelé par Wisal');
  etape('annonce en ligne : espace, recherche et fiche');
}
