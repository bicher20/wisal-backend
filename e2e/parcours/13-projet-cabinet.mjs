// Parcours 13, Projet de cabinet, sur téléphone : un visiteur commence sans compte, s'inscrit sans nom de structure et retrouve sa saisie ; une annonce
// et une demande d'aménagement préremplie rejoignent son projet ; il règle puis rouvre une étape. Un autre compte n'en voit rien.
import { API, logMark, otpFor, SITE } from '../e2e-env.mjs';
import { envoyerProjet, FORMULAIRE } from './amenagement.mjs';
import { adresse, annonceImmo, compte, motDePasse } from './donnees.mjs';
import { aller, appuyer, attendreChemin, attendreEtat, attendreTexte, choisir, cliquer, element, saisir, saisirCode, trouver, verifierLargeur } from './navigateur.mjs';

export const nom = 'Projet de cabinet : visiteur, inscription, annonce, demande rattachée, étapes';
const PROJET = 'Mon cabinet à Casablanca';

/** Étape du projet dans l'état `etat` (`data-etat`), avec ces textes. */
const attendreEtape = (page, etape, etat, ...textes) =>
  attendreEtat(page, `étape « ${etape} » ${etat}${textes.length ? ` avec « ${textes.join(' », « ')} »` : ''}`, (id, e, ts) => {
    const li = document.querySelector(`#etape-${id}`);
    return li?.dataset.etat === e && ts.every((t) => li.innerText.includes(t));
  }, etape, etat, textes);

/** Le projet, lu par l'API avec la session de la page. */
const lireProjet = (page, id) => page.evaluate((u) => fetch(u, { credentials: 'include' }).then((r) => r.json()), `${API}/api/cabinet-projects/${id}`);

export async function parcours({ navigateur, equipe, etape, accords }) {
  const annonce = await annonceImmo(equipe);
  const page = await navigateur.page({ telephone: true });
  // Sur téléphone, les étapes sont repliées : l'ouvrir si elle ne l'est pas
  const ouvrir = async (id) => {
    await element(page, `#etape-${id} h3 button`);
    if (!(await page.$eval(`#etape-${id} h3 button`, (b) => b.getAttribute('aria-expanded') === 'true'))) await cliquer(page, `#etape-${id} h3 button`);
  };
  await aller(page, `${SITE}/mon-projet`);
  await verifierLargeur(page);
  await appuyer(page, 'Je crée mon cabinet', { debut: true });
  await attendreTexte(page, 'Vos premiers repères');
  await choisir(page, 'Ville', 'Casablanca');
  await saisir(page, 'input[name="surfaceM2"]', '110');
  await saisir(page, 'input[name="chairs"]', '2');
  await verifierLargeur(page);
  await appuyer(page, 'Continuer');
  await attendreTexte(page, 'Où en êtes-vous ?');
  await verifierLargeur(page);
  etape('sur téléphone : projet commencé sans compte');

  await appuyer(page, 'Enregistrer mon projet');
  await attendreChemin(page, '/inscription');
  const email = adresse('installation');
  for (const [champ, valeur] of Object.entries({ firstName: 'Yasmine', lastName: 'Exemple', email, phone: '0612345678', password: motDePasse() })) await saisir(page, `input[name="${champ}"]`, valeur);
  if (await (await element(page, 'input[name="organizationName"]')).evaluate((e) => e.value)) throw new Error('Nom de structure rempli sans geste de la personne');
  const repere = logMark();
  await cliquer(page, 'form:has(input[name="firstName"]) button[type="submit"]', { envoie: 'POST /api/auth/register' });
  await attendreTexte(page, 'Dernière étape');
  await saisirCode(page, await otpFor(email, { after: repere }));
  await attendreChemin(page, '/espace/projets/nouveau');
  await attendreTexte(page, 'Reprendre le projet commencé ?');
  await appuyer(page, 'Reprendre');
  await appuyer(page, 'Créer mon projet', { envoie: 'POST /api/cabinet-projects' });
  await attendreChemin(page, /^\/espace\/projets\/[0-9a-f-]{36}$/);
  const id = new URL(page.url()).pathname.split('/').pop(), chezMoi = `${SITE}/espace/projets/${id}`;
  // Nom composé avec la ville, surface et fauteuils : la saisie faite sans compte
  await attendreTexte(page, PROJET);
  await attendreEtat(page, 'surface et fauteuils saisis sans compte', () => /Surface\s+110 m²/.test(document.body.innerText) && /Fauteuils\s+2\b/.test(document.body.innerText));
  await verifierLargeur(page);
  etape('inscription sans nom de structure, saisie reprise, projet enregistré');

  await aller(page, `${SITE}/immo/annonce/${annonce.slug}`);
  await appuyer(page, 'Ajouter à mon projet', { envoie: 'POST /api/cabinet-projects/*/items' });
  await attendreTexte(page, 'Dans mon projet');
  await aller(page, chezMoi);
  await ouvrir('local');
  await attendreEtape(page, 'local', 'active', annonce.title);
  etape('annonce ajoutée au projet depuis sa fiche');

  await ouvrir('design');
  await appuyer(page, 'Décrire mon aménagement', { sur: '#etape-design a' });
  await attendreChemin(page, '/design/projet');
  await attendreEtat(page, 'ville, surface et projet repris', (f, projet) => {
    const listes = [...document.querySelectorAll(`${f} [data-slot="select"]`)].map((l) => l.innerText);
    const choisie = (libelle, valeur) => listes.some((l) => l.trim().startsWith(libelle) && l.includes(valeur));
    return document.querySelector(`${f} input[name="surfaceM2"]`)?.value === '110' && choisie('Ville', 'Casablanca') && choisie('Rattacher à mon projet', projet);
  }, FORMULAIRE, PROJET);
  const reference = await envoyerProjet(page, await equipe.api('/api/pros/meta'), { message: 'Deux salles de soins et une stérilisation. Projet fictif.', avantEnvoi: async () => {
    await attendreEtat(page, 'ville et surface du projet au récapitulatif', () => ['Casablanca', '110'].every((t) => document.querySelector('[data-testid="projet-recap"]')?.innerText.includes(t)));
    await verifierLargeur(page);
  } });
  etape('demande d’aménagement préremplie et envoyée depuis le projet');

  await aller(page, chezMoi);
  await ouvrir('design');
  await attendreEtape(page, 'design', 'waiting', 'En cours', reference);
  await trouver(page, 'li a', `Demande ${reference} envoyée`, { dans: ['section', 'Historique'] });
  etape('étape « En cours », demande et historique dans le projet');

  // Mots du site d'avant le 27/12/2026 acceptés aussi : un seul bouton y réglait puis rouvrait l'étape
  const dire = (id, mots) => appuyer(page, mots, { sur: `#etape-${id} [role="group"] button`, envoie: 'PUT /api/cabinet-projects/*/steps/*' });
  await ouvrir('local');
  await dire('local', ['Terminé', 'Déjà réglé']);
  await attendreEtape(page, 'local', 'done');
  await ouvrir('local');
  await dire('local', ['En cours', 'Déjà réglé']);
  await attendreEtape(page, 'local', 'active');
  // Relu depuis l'API : l'état affiché est bien celui qui est enregistré
  await aller(page, chezMoi);
  await ouvrir('local');
  await attendreEtape(page, 'local', 'active', annonce.title);
  await verifierLargeur(page);
  etape('étape marquée réglée, puis rouverte');

  if (accords.etats.api && accords.etats.site) {
    await ouvrir('team');
    await appuyer(page, 'Bloqué', { sur: '#etape-team [role="group"] button' });
    await saisir(page, '#etape-team input[name="blockReason"]', 'Budget à revoir');
    await verifierLargeur(page);
    await appuyer(page, 'Marquer comme bloqué', { envoie: 'PUT /api/cabinet-projects/*/steps/*' });
    await attendreEtape(page, 'team', 'blocked', 'Bloqué');
    const { nextActions } = await lireProjet(page, id);
    if (!nextActions.some((a) => a.step === 'team' && a.key.startsWith('debloquer_'))) throw new Error(`Aucune aide pour lever le blocage : ${nextActions.map((a) => a.key)}`);
    // Relu : la raison est enregistrée ; une étape dite « en cours » la lève
    await aller(page, chezMoi);
    await ouvrir('team');
    await attendreEtape(page, 'team', 'blocked', 'Budget à revoir');
    await dire('team', 'En cours');
    await attendreEtape(page, 'team', 'active');
    etape('étape bloquée avec sa raison, aide proposée, puis en cours');
  }

  const voisin = await compte('voisin');
  const ailleurs = await navigateur.page({ cookies: voisin.api.cookies() });
  await aller(ailleurs, chezMoi);
  await attendreTexte(ailleurs, 'Projet introuvable');
  if (await ailleurs.evaluate((t) => document.body.innerText.includes(t), PROJET)) throw new Error('Un autre compte lit le nom du projet');
  const lu = await voisin.api(`/api/cabinet-projects/${id}`).then(() => 'rendu', (e) => (/ → 404 /.test(e.message) ? null : e.message));
  if (lu) throw new Error(`Projet demandé par un autre compte : ${lu}`);
  etape('projet introuvable pour un autre compte');
}
