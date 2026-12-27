// Parcours 11, Aménagement et Travaux : projet d'un praticien avec accord, transmis par l'équipe, devis du professionnel lu par le
// praticien ; proposition retenue sans accord, lue par l'équipe ; puis demande de travaux d'un visiteur sans accord, transmise sans ses coordonnées.
import { ADMIN, SITE } from '../e2e-env.mjs';
import { envoyerProjet } from './amenagement.mjs';
import { applicable } from './attendus.mjs';
import { adresse, compte, fichier, professionnel, unique } from './donnees.mjs';
import { traces } from './gestes.mjs';
import { aller, appuyer, attendreCase, attendreChemin, attendreEtat, attendrePage, attendreTexte, cliquer, cocher, confirmer, joindre, saisir, trouver } from './navigateur.mjs';

export const nom = 'Aménagement et Travaux : projet transmis, devis, demande sans accord';

/** Formulaire de projet, avec le professionnel choisi depuis sa fiche. Rend la référence. `reste` : voir `envoyerProjet`. */
async function demander(page, { rubrique, pro, meta, ...reste }) {
  await aller(page, `${SITE}/${rubrique}/pro/${pro.slug}`);
  await attendreTexte(page, pro.name);
  const projet = rubrique === 'design' ? '/design/projet' : '/build/devis';
  await cliquer(page, `a[href="${projet}?pro=${pro.slug}"]`);
  await attendreChemin(page, projet);
  await attendreTexte(page, 'Vous avez choisi');
  return envoyerProjet(page, meta, { ville: 'Casablanca', surface: '110', fauteuils: '2', ...reste });
}

/** L'équipe transmet la demande au professionnel choisi : dans la fiche du CRM, avec une confirmation ; avant le 27/12/2026, dans un panneau. */
async function transmettre(admin, reference, pro) {
  await aller(admin, `${ADMIN}/design-build`);
  await appuyer(admin, reference);
  await attendreEtat(admin, 'fiche du CRM ou panneau de la demande', () => /^\/crm\/[0-9a-f-]{36}$/.test(location.pathname) || !!document.querySelector('.ant-drawer'));
  const fiche = new URL(admin.url()).pathname.startsWith('/crm/');
  await attendreTexte(admin, pro.name);
  const bouton = 'Transmettre à 1 professionnel(s)', envoie = 'POST /api/admin/designbuild/projects/*/forward';
  if (fiche) {
    await appuyer(admin, bouton);
    await confirmer(admin, `${bouton} ?`, 'Transmettre', envoie);
  } else await appuyer(admin, bouton, { envoie });
  await attendreTexte(admin, 'Demande transmise à 1 professionnel(s)');
}

/** Détail de la demande chez le praticien, par l'adresse des anciens e-mails : le nouveau site renvoie vers `/espace/projets/demandes/<id>`. */
async function suivre(page, { id, reference }) {
  await aller(page, `${SITE}/espace/projets/${id}`);
  await attendreTexte(page, reference);
  await attendreChemin(page, new RegExp(`^/espace/projets/(demandes/)?${id}$`));
}

/** Le professionnel, sur la demande ouverte, envoie son devis avec un PDF. */
async function chiffrer(page, montant, message) {
  await saisir(page, 'input[name="amountMad"]', montant);
  await saisir(page, 'textarea[name="message"]', message);
  await joindre(page, '#quote-file', await fichier('devis-fictif.pdf'));
  await appuyer(page, 'Envoyer le devis', { envoie: 'POST /api/pros/me/requests/*/quote' });
  await attendreTexte(page, 'Votre devis');
}

/** Rien de la personne, ni son message, dans ce que le professionnel lit (écran et API). */
async function exigerFerme(pro, page, forward, { message, ...personne }, quand) {
  const recue = await pro.api(`/api/pros/me/requests/${forward}`);
  const texte = JSON.stringify(recue) + (await page.evaluate(() => document.body.innerText));
  for (const secret of [...traces(texte, personne), ...(texte.includes(message) ? [message] : [])]) throw new Error(`${quand}, le professionnel reçoit « ${secret} »`);
  if (recue.contact) throw new Error(`${quand}, l'API rend des coordonnées au professionnel`);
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
  const reference = await demander(page, { rubrique: 'design', pro: design, meta, ...(nommes ? { refuse: design.name } : { coche: 'J’accepte' }), message: projet });
  const admin = await navigateur.page({ cookies: equipe.api.cookies() });
  await transmettre(admin, reference, design);
  etape('projet envoyé depuis la fiche du professionnel, transmis par l’équipe');

  const chezPro = await navigateur.page({ cookies: design.pro.api.cookies() });
  const forward = await ouvrir(chezPro, reference);
  const demande = async (r) => (await dentiste.api('/api/projects/mine')).items.find((p) => p.reference === r);
  const conception = await demande(reference);
  if (nommes) {
    // Pas de numéro : celui du compte du professionnel est le même (donnees.mjs)
    await exigerFerme(design.pro, chezPro, forward, { prenom: 'Samir', email: dentiste.email, message: projet }, 'Avant l’accord');
    etape('avant l’accord : le professionnel ne voit ni coordonnées ni message');
    await suivre(page, conception);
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
  await chiffrer(chezPro, '85000', devis);
  await suivre(page, conception);
  await attendreTexte(page, devis);
  await attendreTexte(page, 'Ouvrir le devis PDF');
  etape('devis du professionnel lu par le praticien');

  const build = await professionnel(equipe, 'build');
  const chezBuild = await navigateur.page({ cookies: build.pro.api.cookies() });
  if (applicable(['professionnels', 'choix', 'choixEquipe'], accords)) {
    const besoin = 'Cloisons et arrivées d’eau à créer. Projet fictif.', prix = 'Chantier complet en dix semaines. Devis fictif.';
    const chantier = await demande(await demander(page, { rubrique: 'build', pro: build, meta, coche: meta.buildTrades.electricity, refuse: build.name, message: besoin }));
    await transmettre(admin, chantier.reference, build);
    const recu = await ouvrir(chezBuild, chantier.reference);
    await chiffrer(chezBuild, '240000', prix);
    await suivre(page, chantier);
    for (const lu of ['240 000 MAD', prix]) await trouver(page, 'dd', lu, { dans: ['li', build.name] });
    await appuyer(page, 'Je retiens cette proposition', { dans: ['li', build.name] });
    await confirmer(page, `Retenir la proposition de ${build.name} ?`, 'Retenir', 'POST /api/projects/mine/*/choose');
    await trouver(page, 'span', 'Proposition retenue', { dans: ['li', build.name] });
    await attendreTexte(page, `${build.name} est prévenu, sans vos coordonnées`);
    // Retenir n'est pas un accord : rien ne s'ouvre chez le professionnel, et l'équipe le lit
    await ouvrir(chezBuild, chantier.reference);
    await exigerFerme(build.pro, chezBuild, recu, { prenom: 'Samir', email: dentiste.email, message: besoin }, 'Proposition retenue sans accord');
    const lead = (await dentiste.api('/api/leads/mine')).items.find((l) => l.reference === chantier.reference);
    await aller(admin, `${ADMIN}/crm/${lead.id}`);
    await trouver(admin, '.ant-tag', 'Retenue par le client', { dans: ['li', build.name] });
    await trouver(admin, 'span', 'Lit seulement la ville et le besoin', { debut: true, dans: ['li', build.name] });
    etape('proposition retenue par le praticien, lue par l’équipe, coordonnées toujours fermées');
  }

  const visiteur = await navigateur.page(), email = adresse('travaux'), demandeur = `Nadia Exemple ${unique()}`, message = 'Électricité à refaire. Demande fictive.';
  const sans = await demander(visiteur, { rubrique: 'build', pro: build, meta, contact: { name: demandeur, phone: '0655443322', email }, coche: meta.buildTrades.electricity, message });
  await transmettre(admin, sans, build);
  const recue = await ouvrir(chezBuild, sans);
  await exigerFerme(build.pro, chezBuild, recue, { prenom: 'Nadia', email, telephone: '0655443322', message }, 'Sans accord');
  await attendreTexte(chezBuild, 'Casablanca');
  etape('travaux sans accord : le professionnel voit la ville, ni coordonnées ni message');
}
