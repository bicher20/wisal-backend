// Parcours 2 : un visiteur sans compte lit une annonce et demande un contact en donnant son accord ; l'équipe retrouve la
// demande dans le CRM et la note « transmise au partenaire », ce que l'API refuse sans accord.
import { ADMIN, SITE } from '../e2e-env.mjs';
import { adresse, annonceImmo, partenaire, unique } from './donnees.mjs';
import { aller, attendreTexte, cases, cliquer, cocher, saisir } from './navigateur.mjs';

export const nom = 'Demande : annonce, contact avec accord, transmission dans le CRM';
const FORMULAIRE = 'form:has(input[name="website"])';

/** Accord : la case du partenaire nommé (A06-1), sinon la case unique d'avant. Rend « nommé », « global » ou « ancien site ». */
async function donnerAccord(page, nomme) {
  const libelles = await cases(page, FORMULAIRE);
  const i = nomme ? libelles.findIndex((l) => l.includes(nomme.name)) : -1;
  if (i >= 0) {
    await cocher(page, FORMULAIRE, i);
    return 'nommé';
  }
  if (libelles.length !== 1) throw new Error(`Case d’accord introuvable${nomme ? ` pour « ${nomme.name} »` : ''}. Cases : ${libelles.join(' | ') || 'aucune'}`);
  await cocher(page, FORMULAIRE, 0);
  return nomme ? 'ancien site' : 'global';
}

export async function parcours({ navigateur, equipe, etape, avertir }) {
  const nomme = await partenaire(equipe, 'immo');
  const annonce = await annonceImmo(equipe);
  etape(`annonce publiée par l'API${nomme ? ', partenaire nommé créé' : ''}`);

  const visiteur = await navigateur.page();
  await aller(visiteur, `${SITE}/immo/annonce/${annonce.slug}`);
  await attendreTexte(visiteur, annonce.title);
  const email = adresse('visiteur'), demandeur = `Nadia Exemple ${unique()}`;
  for (const [champ, valeur] of Object.entries({ name: demandeur, phone: '0655443322', email })) await saisir(visiteur, `${FORMULAIRE} input[name="${champ}"]`, valeur);
  const accord = await donnerAccord(visiteur, nomme);
  await cliquer(visiteur, `${FORMULAIRE} button[type="submit"]`);
  await attendreTexte(visiteur, 'Demande envoyée');
  etape(`demande envoyée (accord : ${accord})`);

  const crm = await navigateur.page({ cookies: equipe.api.cookies() });
  await aller(crm, `${ADMIN}/crm/liste`);
  await cliquer(crm, `a[href^="/crm/"] ::-p-text(${demandeur})`);
  await crm.waitForFunction(() => /^\/crm\/[0-9a-f-]{36}$/.test(location.pathname)); // la liste montre déjà le nom et l'e-mail
  await attendreTexte(crm, 'Historique');
  await attendreTexte(crm, email);
  etape('demande trouvée dans le CRM');

  const note = 'Dossier fictif transmis pendant le parcours.';
  await cliquer(crm, '.ant-select:has(#type)');
  await cliquer(crm, '.ant-select-item-option[title="Transmis au partenaire"]');
  await saisir(crm, '#body', note);
  const [reponse] = await Promise.all([
    crm.waitForResponse((r) => r.request().method() === 'POST' && /\/api\/admin\/crm\/leads\/[^/]+\/activities$/.test(r.url())),
    cliquer(crm, 'form:has(#body) button[type="submit"]'),
  ]);

  if (accord === 'ancien site') {
    // L'API veut un accord par partenaire et le site ne le propose pas encore : rien ne doit être transmis
    if (reponse.ok()) throw new Error('Transmission acceptée alors que le visiteur n’a accepté aucun partenaire nommé');
    avertir('le site ne propose pas encore les partenaires nommés ; l’API refuse bien la transmission. Transmission à vérifier après la mise à jour du site.');
    return;
  }
  if (!reponse.ok()) throw new Error(`Transmission refusée (${reponse.status()}) malgré l'accord du visiteur`);
  await attendreTexte(crm, 'Transmise au partenaire');
  await attendreTexte(crm, note);
  etape('demande transmise au partenaire');
}
