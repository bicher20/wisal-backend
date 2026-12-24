// Parcours 11, Aménagement et Travaux : projet d'un praticien avec accord, transmis par l'équipe, devis du professionnel lu par le
// praticien ; puis demande de travaux d'un visiteur sans accord, transmise sans ses coordonnées.
import { ADMIN, SITE } from '../e2e-env.mjs';
import { adresse, compte, fichier, professionnel, unique } from './donnees.mjs';
import { aller, appuyer, attendreChemin, attendrePage, attendreTexte, cases, choisir, cliquer, cocher, saisir } from './navigateur.mjs';

export const nom = 'Aménagement et Travaux : projet transmis, devis, demande sans accord';
const FORMULAIRE = 'form:has(input[name="surfaceM2"])';

/** Formulaire de projet, avec le professionnel choisi depuis sa fiche. Rend la référence. */
async function demander(page, { rubrique, pro, meta, champs = {}, coches, message }) {
  await aller(page, `${SITE}/${rubrique}/pro/${pro.slug}`);
  await attendreTexte(page, pro.name);
  await aller(page, `${SITE}${rubrique === 'design' ? '/design/projet' : '/build/devis'}?pro=${pro.slug}`);
  await attendreTexte(page, 'Vous avez choisi');
  await choisir(page, 'Ville', 'Casablanca');
  for (const [champ, valeur] of Object.entries({ surfaceM2: '110', chairs: '2', ...champs })) await saisir(page, `${FORMULAIRE} input[name="${champ}"]`, valeur);
  await choisir(page, 'Démarrage souhaité', meta.timelines.within_3_months);
  await choisir(page, 'Votre local', meta.premises.found_elsewhere);
  await saisir(page, `${FORMULAIRE} textarea[name="message"]`, message);
  for (const debut of coches) {
    const i = (await cases(page, FORMULAIRE)).findIndex((l) => l.startsWith(debut));
    if (i < 0) throw new Error(`Case « ${debut} » absente du formulaire`);
    await cocher(page, FORMULAIRE, i);
  }
  await cliquer(page, `${FORMULAIRE} button[type="submit"]`);
  await attendreTexte(page, 'L’équipe Wisal étudie votre projet');
  return /WSL-\d{4}-[A-Z0-9]{6}/.exec(await page.evaluate(() => document.body.innerText))[0];
}

/** L'équipe transmet la demande au professionnel choisi. */
async function transmettre(admin, reference, pro) {
  await aller(admin, `${ADMIN}/design-build`);
  await appuyer(admin, reference);
  await attendreTexte(admin, pro.name);
  await appuyer(admin, 'Transmettre à 1 professionnel(s)');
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

export async function parcours({ navigateur, equipe, etape, avertir }) {
  const design = await professionnel(equipe, 'design');
  const dentiste = await compte('batisseur');
  const meta = await dentiste.api('/api/pros/meta');
  await attendrePage(`${SITE}/design`, design.name);
  const page = await navigateur.page({ cookies: dentiste.api.cookies() });
  const reference = await demander(page, { rubrique: 'design', pro: design, meta, coches: ['J’accepte'], message: 'Deux fauteuils dans un plateau neuf. Projet fictif.' });
  const admin = await navigateur.page({ cookies: equipe.api.cookies() });
  await transmettre(admin, reference, design);
  etape('projet envoyé depuis la fiche du professionnel, transmis par l’équipe');

  const chezPro = await navigateur.page({ cookies: design.pro.api.cookies() });
  const forward = await ouvrir(chezPro, reference);
  const { contact } = await design.pro.api(`/api/pros/me/requests/${forward}`);
  if (contact) await attendreTexte(chezPro, dentiste.email);
  // Accord par professionnel nommé (A06-1) : l'ancien formulaire donne un accord général, qui n'ouvre plus les coordonnées
  else avertir('accord donné, mais coordonnées non transmises au professionnel : le site ne demande pas encore l’accord par professionnel nommé.');
  const devis = 'Conception complète en huit semaines. Devis fictif.';
  await saisir(chezPro, 'input[name="amountMad"]', '85000');
  await saisir(chezPro, 'textarea[name="message"]', devis);
  await (await chezPro.$('#quote-file')).uploadFile(await fichier('devis-fictif.pdf'));
  await appuyer(chezPro, 'Envoyer le devis');
  await attendreTexte(chezPro, 'Votre devis');
  const { id } = (await dentiste.api('/api/projects/mine')).items.find((p) => p.reference === reference);
  await aller(page, `${SITE}/espace/projets/${id}`);
  await attendreTexte(page, devis);
  await attendreTexte(page, 'Ouvrir le devis PDF');
  etape('devis du professionnel lu par le praticien');

  const build = await professionnel(equipe, 'build');
  const visiteur = await navigateur.page(), email = adresse('travaux'), demandeur = `Nadia Exemple ${unique()}`, message = 'Électricité à refaire. Demande fictive.';
  const sans = await demander(visiteur, { rubrique: 'build', pro: build, meta, champs: { name: demandeur, phone: '0655443322', email }, coches: [meta.buildTrades.electricity], message });
  await transmettre(admin, sans, build);
  const chezBuild = await navigateur.page({ cookies: build.pro.api.cookies() });
  const recue = await build.pro.api(`/api/pros/me/requests/${await ouvrir(chezBuild, sans)}`);
  const texte = JSON.stringify(recue) + (await chezBuild.evaluate(() => document.body.innerText));
  for (const secret of [email, demandeur, '655443322', message]) if (texte.includes(secret)) throw new Error(`Sans accord, le professionnel reçoit « ${secret} »`);
  await attendreTexte(chezBuild, 'Casablanca');
  etape('travaux sans accord : le professionnel voit la ville et le besoin, ni coordonnées ni message');
}
