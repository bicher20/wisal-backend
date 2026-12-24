// Parcours 10, Formation et Campus : inscription à une formation gratuite, vue par l'organisme, puis annulée ; stage et événement
// trouvés depuis Campus, sur téléphone.
import { SITE } from '../e2e-env.mjs';
import { compte, evenement, formation, offre } from './donnees.mjs';
import { aller, appuyer, attendreChemin, attendrePage, attendreTexte, trouver, verifierLargeur } from './navigateur.mjs';

export const nom = 'Formation et Campus : inscription, annulation, stage et événement';

export async function parcours({ navigateur, equipe, etape }) {
  const f = await formation(equipe);
  const participant = await compte('participant', { firstName: 'Yasmine' });
  await attendrePage(`${SITE}/academy`, f.title);
  const page = await navigateur.page({ cookies: participant.api.cookies() });
  await aller(page, `${SITE}/academy`);
  await appuyer(page, f.title);
  await attendreChemin(page, `/academy/${f.slug}`);
  // Avant de s'inscrire, la personne lit à qui vont ses coordonnées (A03-4)
  await attendreTexte(page, 'En vous inscrivant, vos nom, e-mail et téléphone sont transmis');
  await appuyer(page, 'S’inscrire', { sur: 'li button', envoie: 'POST /api/academy/sessions/*/register' });
  await trouver(page, 'button', 'Annuler mon inscription');
  etape('inscription, après information sur les coordonnées');

  const organisme = await navigateur.page({ cookies: f.organisme.api.cookies() });
  const inscrits = async () => {
    await aller(organisme, `${SITE}/espace/academy/organisateur/${f.id}`);
    await appuyer(organisme, 'Voir les inscrits');
  };
  await inscrits();
  await attendreTexte(organisme, participant.email);
  etape('inscrit et coordonnées vus par l’organisme');

  await aller(page, `${SITE}/espace/academy`);
  await appuyer(page, 'Annuler', { dans: ['li', f.title], envoie: 'POST /api/academy/registrations/*/cancel' });
  await attendreTexte(page, 'Passées et annulées');
  await inscrits();
  await attendreTexte(organisme, 'Aucun inscrit pour l’instant');
  if (await organisme.evaluate((t) => document.body.innerText.includes(t), participant.email)) throw new Error('Coordonnées encore visibles par l’organisme après l’annulation');
  etape('inscription annulée : coordonnées retirées à l’organisme');

  const stage = await offre(equipe, { stage: true }), e = await evenement(equipe);
  await attendrePage(`${SITE}/campus`, stage.title);
  await attendrePage(`${SITE}/campus`, e.title);
  const tel = await navigateur.page({ telephone: true });
  await aller(tel, `${SITE}/campus`);
  await verifierLargeur(tel);
  await appuyer(tel, stage.title);
  await attendreChemin(tel, `/career/${stage.slug}`);
  await trouver(tel, 'a', 'Se connecter pour postuler');
  await aller(tel, `${SITE}/campus`);
  await appuyer(tel, e.title);
  await attendreChemin(tel, `/campus/evenements/${e.slug}`);
  await attendreTexte(tel, 'Organisateur Exemple');
  await verifierLargeur(tel);
  etape('sur téléphone : stage et événement ouverts depuis Campus');
}
