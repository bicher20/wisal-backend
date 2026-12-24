// Parcours 11, Aménagement et Travaux : projet d'un praticien avec accord, transmis par l'équipe, devis du professionnel lu par le
// praticien ; puis demande de travaux d'un visiteur sans accord, transmise sans ses coordonnées.
import { ADMIN, SITE } from '../e2e-env.mjs';
import { adresse, compte, fichier, professionnel, unique } from './donnees.mjs';
import { traces } from './gestes.mjs';
import { aller, appuyer, attendreCase, attendreChemin, attendrePage, attendreTexte, cases, choisir, cliquer, cocher, estCochee, joindre, saisir } from './navigateur.mjs';

export const nom = 'Aménagement et Travaux : projet transmis, devis, demande sans accord';
const FORMULAIRE = 'form:has(input[name="surfaceM2"])';

/**
 * Formulaire de projet, avec le professionnel choisi depuis sa fiche. Rend la référence. `coche` : début du libellé à cocher. `refuse` : la case
 * d'accord du professionnel nommé doit être proposée et décochée ; elle le reste.
 */
async function demander(page, { rubrique, pro, meta, champs = {}, coche, refuse, message }) {
  await aller(page, `${SITE}/${rubrique}/pro/${pro.slug}`);
  await attendreTexte(page, pro.name);
  const projet = rubrique === 'design' ? '/design/projet' : '/build/devis';
  await cliquer(page, `a[href="${projet}?pro=${pro.slug}"]`);
  await attendreChemin(page, projet);
  await attendreTexte(page, 'Vous avez choisi');
  await choisir(page, 'Ville', 'Casablanca');
  for (const [champ, valeur] of Object.entries({ surfaceM2: '110', chairs: '2', ...champs })) await saisir(page, `${FORMULAIRE} input[name="${champ}"]`, valeur);
  await choisir(page, 'Démarrage souhaité', meta.timelines.within_3_months);
  await choisir(page, 'Votre local', meta.premises.found_elsewhere);
  await saisir(page, `${FORMULAIRE} textarea[name="message"]`, message);
  if (coche) {
    const i = (await cases(page, FORMULAIRE)).findIndex((l) => l.startsWith(coche));
    if (i < 0) throw new Error(`Case « ${coche} » absente du formulaire`);
    await cocher(page, FORMULAIRE, i);
  }
  if (refuse && (await estCochee(page, FORMULAIRE, await attendreCase(page, FORMULAIRE, pro.name)))) throw new Error(`Accord pour « ${pro.name} » coché sans geste de la personne`);
  await cliquer(page, `${FORMULAIRE} button[type="submit"]`, { envoie: 'POST /api/projects' });
  await attendreTexte(page, 'L’équipe Wisal étudie votre projet');
  return /WSL-\d{4}-[A-Z0-9]{6}/.exec(await page.evaluate(() => document.body.innerText))[0];
}

/** L'équipe transmet la demande au professionnel choisi. */
async function transmettre(admin, reference, pro) {
  await aller(admin, `${ADMIN}/design-build`);
  await appuyer(admin, reference);
  await attendreTexte(admin, pro.name);
  await appuyer(admin, 'Transmettre à 1 professionnel(s)', { envoie: 'POST /api/admin/designbuild/projects/*/forward' });
  await attendreTexte(admin, 'Demande transmise à 1 professionnel(s)');
}

/** Le professionnel ouvre la demande reçue. */
async function ouvrir(page, reference) {
  await aller(page, `${SITE}/espace/pro/demandes`);
  await appuyer(page, '', { sur: 'a', debut: true, dans: ['li', reference] });
  await attendreChemin(page, /^\/espace\/pro\/demandes\/[0-9a-f-]{36}$/);
  await attendreTexte(page, 'Le projet');
  return new URL(page.url()).pathname.split('/').pop();
}

export async function parcours({ navigateur, equipe, accords, etape, tolerer }) {
  const design = await professionnel(equipe, 'design');
  const dentiste = await compte('batisseur');
  const meta = await dentiste.api('/api/pros/meta');
  await attendrePage(`${SITE}/design`, design.name);
  const page = await navigateur.page({ cookies: dentiste.api.cookies() });
  // Site et API à jour : la case du professionnel nommé est là, laissée vide ; l'accord est donné ensuite, dans l'espace. Sinon, l'accord
  // général d'avant.
  const nommes = accords.professionnels.api && accords.professionnels.site, projet = 'Deux fauteuils dans un plateau neuf. Projet fictif.';
  const reference = await demander(page, { rubrique: 'design', pro: design, meta, ...(nommes ? { refuse: true } : { coche: 'J’accepte' }), message: projet });
  const admin = await navigateur.page({ cookies: equipe.api.cookies() });
  await transmettre(admin, reference, design);
  etape('projet envoyé depuis la fiche du professionnel, transmis par l’équipe');

  const chezPro = await navigateur.page({ cookies: design.pro.api.cookies() });
  const forward = await ouvrir(chezPro, reference);
  const { id } = (await dentiste.api('/api/projects/mine')).items.find((p) => p.reference === reference);
  if (nommes) {
    const vu = JSON.stringify(await design.pro.api(`/api/pros/me/requests/${forward}`)) + (await chezPro.evaluate(() => document.body.innerText));
    // Pas de numéro : celui du compte du professionnel est le même (donnees.mjs)
    for (const secret of [...traces(vu, { prenom: 'Samir', email: dentiste.email }), ...(vu.includes(projet) ? [projet] : [])]) throw new Error(`Avant l'accord, le professionnel reçoit « ${secret} »`);
    etape('avant l’accord : le professionnel ne voit ni coordonnées ni message');
    await aller(page, `${SITE}/espace/projets/${id}`);
    await cocher(page, 'main', await attendreCase(page, 'main', design.name));
    await appuyer(page, 'Donner mon accord', { dans: ['li', design.name], envoie: 'POST /api/projects/mine/*/professionals/*/consent' });
    await attendreTexte(page, 'Accord donné le');
    await ouvrir(chezPro, reference);
  }
  const { contact } = await design.pro.api(`/api/pros/me/requests/${forward}`);
  const avecAccord = 'avec accord : coordonnées lues par le professionnel';
  if (contact) {
    await attendreTexte(chezPro, dentiste.email);
    etape(avecAccord);
  }
  // Accord par professionnel nommé (A06-1) : l'ancien formulaire donne un accord général, qui n'ouvre plus les coordonnées
  else tolerer(avecAccord, 'L’API ne rend pas les coordonnées au professionnel.');
  const devis = 'Conception complète en huit semaines. Devis fictif.';
  await saisir(chezPro, 'input[name="amountMad"]', '85000');
  await saisir(chezPro, 'textarea[name="message"]', devis);
  await joindre(chezPro, '#quote-file', await fichier('devis-fictif.pdf'));
  await appuyer(chezPro, 'Envoyer le devis', { envoie: 'POST /api/pros/me/requests/*/quote' });
  await attendreTexte(chezPro, 'Votre devis');
  await aller(page, `${SITE}/espace/projets/${id}`);
  await attendreTexte(page, devis);
  await attendreTexte(page, 'Ouvrir le devis PDF');
  etape('devis du professionnel lu par le praticien');

  const build = await professionnel(equipe, 'build');
  const visiteur = await navigateur.page(), email = adresse('travaux'), demandeur = `Nadia Exemple ${unique()}`, message = 'Électricité à refaire. Demande fictive.';
  const sans = await demander(visiteur, { rubrique: 'build', pro: build, meta, champs: { name: demandeur, phone: '0655443322', email }, coche: meta.buildTrades.electricity, message });
  await transmettre(admin, sans, build);
  const chezBuild = await navigateur.page({ cookies: build.pro.api.cookies() });
  const recue = await build.pro.api(`/api/pros/me/requests/${await ouvrir(chezBuild, sans)}`);
  const texte = JSON.stringify(recue) + (await chezBuild.evaluate(() => document.body.innerText));
  for (const secret of [...traces(texte, { prenom: 'Nadia', email, telephone: '0655443322' }), ...(texte.includes(message) ? [message] : [])]) throw new Error(`Sans accord, le professionnel reçoit « ${secret} »`);
  await attendreTexte(chezBuild, 'Casablanca');
  etape('travaux sans accord : le professionnel voit la ville, ni coordonnées ni message');
}
