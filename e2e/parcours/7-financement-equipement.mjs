// Parcours 7, Financement et Équipement : demande de financement avec une pièce lue par l'équipe ; devis de matériel demandé sans
// compte et retrouvé dans le CRM.
import { ADMIN, SITE } from '../e2e-env.mjs';
import { adresse, compte, fichier, materiel, unique } from './donnees.mjs';
import { aller, appuyer, attendreChemin, attendreEtat, attendrePage, attendreTexte, choisir, joindre, saisir, trouver } from './navigateur.mjs';

export const nom = 'Financement et Équipement : dossier avec pièce, devis de matériel';

export async function parcours({ navigateur, equipe, etape }) {
  const client = await compte('emprunteur');
  const { objects, situations } = await client.api('/api/finance/meta');
  const page = await navigateur.page({ cookies: client.api.cookies() });
  await aller(page, `${SITE}/finance`);
  await appuyer(page, 'Demander ce financement', { debut: true });
  await attendreChemin(page, '/finance/demande');
  await choisir(page, 'Que voulez-vous financer', Object.values(objects)[0]);
  await choisir(page, 'Votre situation', situations.installing);
  // Rien n'a été simulé : le montant est à la personne, jamais une valeur donnée d'avance (l'ancien site en proposait une, remplacée ici)
  await saisir(page, '[data-slot="number-field"]:has(+ input[name="amount"]) input', '350000');
  await appuyer(page, 'Continuer vers les pièces', { envoie: 'POST /api/finance/requests' });
  await attendreTexte(page, 'Ajoutez vos pièces justificatives');
  await joindre(page, 'input[type="file"]', await fichier('previsionnel-fictif.pdf'));
  await trouver(page, 'li span', 'Envoyé', { dans: ['li', 'previsionnel-fictif.pdf'] });
  await appuyer(page, 'Envoyer mon dossier');
  await attendreTexte(page, ['Dossier bien reçu', 'Dossier transmis']);
  const { reference, title } = (await client.api('/api/leads/mine')).items[0];
  await attendreTexte(page, reference);
  await aller(page, `${SITE}/espace/demandes`);
  await attendreTexte(page, title);
  etape('demande de financement envoyée avec une pièce');

  const admin = await navigateur.page({ cookies: equipe.api.cookies() });
  await aller(admin, `${ADMIN}/finance`);
  await appuyer(admin, 'Pièces', { dans: ['tr', reference] });
  await attendreTexte(admin, 'previsionnel-fictif.pdf');
  etape('dossier et pièce visibles par l’équipe');

  const m = await materiel(equipe);
  await attendrePage(`${SITE}/equip`, m.name);
  const visiteur = await navigateur.page();
  await aller(visiteur, `${SITE}/equip/${m.slug}`);
  await attendreTexte(visiteur, m.name);
  // Depuis le 27/12/2026, un bouton ouvre le formulaire ; avant, il était déjà là
  const ouvrir = 'Demander un devis';
  await attendreEtat(visiteur, 'formulaire de devis, ou le bouton qui l’ouvre', (t) => !!document.querySelector('#devis form input[name="name"]') || [...document.querySelectorAll('#devis button')].some((b) => b.innerText.trim() === t), ouvrir);
  if (!(await visiteur.$('#devis form'))) await appuyer(visiteur, ouvrir, { sur: '#devis button' });
  const demandeur = `Nadia Exemple ${unique()}`, email = adresse('materiel');
  for (const [champ, valeur] of Object.entries({ name: demandeur, phone: '0655443322', email })) await saisir(visiteur, `#devis form input[name="${champ}"]`, valeur);
  await appuyer(visiteur, 'Recevoir mon devis', { envoie: 'POST /api/equip/requests' });
  await attendreTexte(visiteur, 'Demande envoyée');
  etape('matériel au catalogue, devis demandé sans compte');

  await aller(admin, `${ADMIN}/crm/liste`);
  await appuyer(admin, demandeur);
  await attendreChemin(admin, /^\/crm\/[0-9a-f-]{36}$/);
  await attendreTexte(admin, email);
  await attendreTexte(admin, 'Demande de devis');
  etape('demande de devis dans le CRM');
}
