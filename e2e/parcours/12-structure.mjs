// Parcours 12, Structure : un responsable invite une personne par e-mail ; le lien ne vaut que pour l'adresse invitée ; elle se connecte,
// accepte, et rejoint l'équipe. Joué quand l'API et le site ont tous les deux les invitations (accords.mjs).
import { logMark, SITE } from '../e2e-env.mjs';
import { compte, lienRecu, unique } from './donnees.mjs';
import { aller, appuyer, attendreChemin, attendreTexte, erreurAttendue, saisir, seConnecter, trouver } from './navigateur.mjs';

export const nom = 'Structure : invitation par e-mail, acceptée par la bonne personne';
const REJOINDRE = 'Rejoindre la structure', ACCEPTER = 'POST /api/invitations/accept';

export async function parcours({ navigateur, etape }) {
  const structure = `Cabinet Exemple ${unique()}`;
  const responsable = await compte('responsable', { firstName: 'Leila', organizationName: structure });
  const invite = await compte('invite', { accountType: 'candidate', organizationName: undefined, firstName: 'Salma' });
  const autre = await compte('intrus', { accountType: 'candidate', organizationName: undefined, firstName: 'Karim' });

  const equipe = await navigateur.page({ cookies: responsable.api.cookies() });
  await aller(equipe, `${SITE}/espace/equipe`);
  const repere = logMark();
  await saisir(equipe, 'form input[name="email"]', invite.email);
  await appuyer(equipe, 'Envoyer l’invitation', { envoie: 'POST /api/account/organizations/*/members' });
  await trouver(equipe, 'button', 'Annuler l’invitation', { dans: ['li', invite.email] });
  const lien = await lienRecu(invite.email, '/invitation', { after: repere });
  etape('invitation envoyée depuis l’espace, en attente');

  const chezAutre = await navigateur.page({ cookies: autre.api.cookies() });
  await aller(chezAutre, lien);
  await attendreTexte(chezAutre, structure);
  erreurAttendue(chezAutre);
  await appuyer(chezAutre, REJOINDRE, { envoie: ACCEPTER });
  await attendreTexte(chezAutre, 'liée à une autre adresse');
  if ((await autre.api('/api/auth/me')).organizations?.length) throw new Error('Un autre compte a rejoint la structure');
  etape('lien refusé à un autre compte');

  const page = await navigateur.page();
  await aller(page, lien);
  await attendreTexte(page, structure);
  // Le jeton ne reste pas dans l'adresse : historique, copie, capture
  if (new URL(page.url()).hash) throw new Error('Le jeton de l’invitation reste dans l’adresse');
  await appuyer(page, 'Se connecter', { dans: ['main', structure] });
  await attendreChemin(page, '/connexion');
  await seConnecter(page, invite, '/invitation');
  await appuyer(page, REJOINDRE, { envoie: ACCEPTER });
  await attendreTexte(page, 'Vous faites maintenant partie de');
  etape('lien ouvert sans compte connecté, connexion, invitation acceptée');

  await aller(equipe, `${SITE}/espace/equipe`);
  await trouver(equipe, 'button', 'Retirer', { dans: ['li', invite.email] });
  await attendreTexte(equipe, 'Aucune invitation en attente.');
  etape('nouveau membre vu par le responsable, plus rien en attente');
}
