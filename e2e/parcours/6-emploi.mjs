// Parcours 6, Emploi, candidat sur téléphone (390 px) : offre trouvée, candidature avec CV, CV téléchargé et présélection par le recruteur.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { SITE, STATE } from '../e2e-env.mjs';
import { compte, fichier, offre, unique } from './donnees.mjs';
import { aller, appuyer, attendreChemin, attendrePage, attendreTexte, joindre, saisir, verifierLargeur } from './navigateur.mjs';
import { attendre } from './pile.mjs';

export const nom = 'Emploi : candidature avec CV sur téléphone, téléchargement par le recruteur';

export async function parcours({ navigateur, equipe, etape }) {
  const o = await offre(equipe);
  const lastName = `Exemple ${unique()}`, lettre = 'Disponible dès le mois prochain. Candidature fictive.';
  const candidat = await compte('candidat', { accountType: 'candidate', organizationName: undefined, firstName: 'Salma', lastName });

  const tel = await navigateur.page({ cookies: candidat.api.cookies(), telephone: true });
  await attendrePage(`${SITE}/career`, o.title);
  await aller(tel, `${SITE}/career`);
  await verifierLargeur(tel);
  await appuyer(tel, o.title);
  await attendreChemin(tel, `/career/${o.slug}`);
  await saisir(tel, '#postuler form textarea', lettre);
  const cv = await fichier('cv-fictif.pdf');
  await joindre(tel, '#cv-file', cv);
  await verifierLargeur(tel);
  await appuyer(tel, 'Envoyer ma candidature', { envoie: 'POST /api/career/jobs/*/apply' });
  await attendreTexte(tel, 'Candidature envoyée');
  etape('sur téléphone : offre trouvée, candidature envoyée avec son CV');

  const recus = path.join(STATE, `recus-${unique()}`);
  mkdirSync(recus, { recursive: true });
  const recruteur = await navigateur.page({ cookies: o.recruteur.api.cookies(), telechargements: recus });
  await aller(recruteur, `${SITE}/espace/career/offres/${o.id}`);
  await appuyer(recruteur, `Salma ${lastName}`, { debut: true });
  await attendreChemin(recruteur, /^\/espace\/career\/candidatures-recues\//);
  await attendreTexte(recruteur, lettre);
  // L'API envoie le CV en pièce jointe : le bouton le télécharge, comme pour une personne
  await appuyer(recruteur, 'CV (cv-fictif.pdf)', { envoie: 'GET /api/career/received/*/cv-link' });
  const recu = path.join(recus, 'cv-fictif.pdf');
  await attendre('CV téléchargé par le recruteur', () => existsSync(recu) && readFileSync(recu).equals(readFileSync(cv)), { delai: 30_000 });
  etape('candidature lue et CV téléchargé par le recruteur');

  await appuyer(recruteur, 'Présélectionnée', { envoie: 'POST /api/career/received/*/status' });
  await attendreTexte(recruteur, 'Candidature mise à jour');
  await aller(tel, `${SITE}/espace/career/candidatures`);
  await attendreTexte(tel, o.title);
  await attendreTexte(tel, 'Présélectionnée');
  await verifierLargeur(tel);
  etape('présélection vue par le candidat');
}
