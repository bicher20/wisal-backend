// Parcours 6, Emploi, candidat sur téléphone (390 px) : offre trouvée, candidature avec CV, lecture et présélection par le recruteur.
import { API, SITE } from '../e2e-env.mjs';
import { compte, fichier, offre, unique } from './donnees.mjs';
import { aller, appuyer, attendrePage, attendreTexte, saisir, trouver, verifierLargeur } from './navigateur.mjs';

export const nom = 'Emploi : candidature avec CV sur téléphone, lecture par le recruteur';

export async function parcours({ navigateur, equipe, etape }) {
  const o = await offre(equipe);
  const lastName = `Exemple ${unique()}`, lettre = 'Disponible dès le mois prochain. Candidature fictive.';
  const candidat = await compte('candidat', { accountType: 'candidate', organizationName: undefined, firstName: 'Salma', lastName });

  const tel = await navigateur.page({ cookies: candidat.api.cookies(), telephone: true });
  await attendrePage(`${SITE}/career`, o.title);
  await aller(tel, `${SITE}/career`);
  await verifierLargeur(tel);
  await appuyer(tel, o.title);
  await tel.waitForFunction((s) => location.pathname === `/career/${s}`, {}, o.slug);
  await saisir(tel, '#postuler form textarea', lettre);
  await (await tel.$('#cv-file')).uploadFile(await fichier('cv-fictif.pdf'));
  await verifierLargeur(tel);
  await appuyer(tel, 'Envoyer ma candidature');
  await attendreTexte(tel, 'Candidature envoyée');
  etape('sur téléphone : offre trouvée, candidature envoyée avec son CV');

  const recruteur = await navigateur.page({ cookies: o.recruteur.api.cookies() });
  await aller(recruteur, `${SITE}/espace/career/offres/${o.id}`);
  await appuyer(recruteur, `Salma ${lastName}`, { debut: true });
  await recruteur.waitForFunction(() => location.pathname.startsWith('/espace/career/candidatures-recues/'));
  await attendreTexte(recruteur, lettre);
  await trouver(recruteur, 'button', 'CV (cv-fictif.pdf)');
  const id = new URL(recruteur.url()).pathname.split('/').pop();
  const { url } = await o.recruteur.api(`/api/career/received/${id}/cv-link`);
  const cv = await fetch(`${API}${url}`, { headers: { Cookie: [...o.recruteur.api.jar].map(([k, v]) => `${k}=${v}`).join('; ') } });
  if (!cv.ok || !(await cv.text()).startsWith('%PDF')) throw new Error(`CV illisible par le recruteur (${cv.status})`);
  etape('candidature et CV lus par le recruteur');

  await appuyer(recruteur, 'Présélectionnée');
  await attendreTexte(recruteur, 'Candidature mise à jour');
  await aller(tel, `${SITE}/espace/career/candidatures`);
  await attendreTexte(tel, o.title);
  await attendreTexte(tel, 'Présélectionnée');
  await verifierLargeur(tel);
  etape('présélection vue par le candidat');
}
