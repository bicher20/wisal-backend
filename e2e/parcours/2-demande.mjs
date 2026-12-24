// Parcours 2 : un visiteur sans compte lit une annonce et demande un contact. Avec son accord, l'équipe retrouve la demande dans
// le CRM et la note « transmise au partenaire ». Sans accord, la même demande arrive, mais la transmission est refusée.
import { ADMIN, SITE } from '../e2e-env.mjs';
import { adresse, annonceImmo, partenaire, unique } from './donnees.mjs';
import { aller, attendreChemin, attendreTexte, cases, cliquer, cocher, erreurAttendue, saisir } from './navigateur.mjs';

export const nom = 'Demande : annonce, contact avec et sans accord, transmission dans le CRM';
const FORMULAIRE = 'form:has(input[name="website"])';
const TRANSMISE = 'Transmise au partenaire';

/** Accord : la case du partenaire nommé (A06-1), sinon la case unique d'avant. Rend « nommé », « général » ou « ancien site ». */
async function donnerAccord(page, nomme, siteAJour) {
  const libelles = await cases(page, FORMULAIRE);
  const i = nomme ? libelles.findIndex((l) => l.includes(nomme.name)) : -1;
  if (i >= 0) {
    await cocher(page, FORMULAIRE, i);
    return 'nommé';
  }
  // Le site propose les partenaires : l'absence de celui-ci est une panne, même s'il reste une autre case
  if ((nomme && siteAJour) || libelles.length !== 1) throw new Error(`Case d’accord introuvable${nomme ? ` pour « ${nomme.name} »` : ''}. Cases : ${libelles.join(' | ') || 'aucune'}`);
  await cocher(page, FORMULAIRE, 0);
  return nomme ? 'ancien site' : 'général';
}

/** Un visiteur neuf remplit le formulaire de l'annonce ; `accord` : coche-t-il la case ? */
async function demander(navigateur, annonce, accord) {
  const page = await navigateur.page();
  await aller(page, `${SITE}/immo/annonce/${annonce.slug}`);
  await attendreTexte(page, annonce.title);
  const email = adresse('visiteur'), demandeur = `Nadia Exemple ${unique()}`;
  for (const [champ, valeur] of Object.entries({ name: demandeur, phone: '0655443322', email })) await saisir(page, `${FORMULAIRE} input[name="${champ}"]`, valeur);
  const donne = accord ? await accord(page) : 'aucun';
  await cliquer(page, `${FORMULAIRE} button[type="submit"]`, { envoie: 'POST /api/immo/listings/*/contact' });
  await attendreTexte(page, 'Demande envoyée');
  return { email, demandeur, accord: donne };
}

/** L'équipe ouvre la demande depuis la liste du CRM et note sa transmission. Rend la réponse de l'API et la demande relue. */
async function transmettre(navigateur, equipe, { demandeur, email }, note) {
  const page = await navigateur.page({ cookies: equipe.api.cookies() });
  erreurAttendue(page); // un refus est jugé par le parcours, pas une panne
  await aller(page, `${ADMIN}/crm/liste`);
  await cliquer(page, `a[href^="/crm/"] ::-p-text(${demandeur})`);
  await attendreChemin(page, /^\/crm\/[0-9a-f-]{36}$/); // la liste montre déjà le nom et l'e-mail
  await attendreTexte(page, 'Historique');
  await attendreTexte(page, email);
  await cliquer(page, '.ant-select:has(#type)');
  await cliquer(page, '.ant-select-item-option[title="Transmis au partenaire"]');
  await saisir(page, '#body', note);
  const [reponse] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'POST' && /\/api\/admin\/crm\/leads\/[^/]+\/activities$/.test(r.url())),
    cliquer(page, 'form:has(#body) button[type="submit"]', { envoie: 'POST /api/admin/crm/leads/*/activities' }),
  ]);
  const corps = await reponse.json();
  const lead = await equipe.api(`/api/admin/crm/leads/${new URL(page.url()).pathname.split('/').pop()}`);
  return { page, statut: reponse.status(), corps, transmise: lead.events.some((e) => e.type === 'transferred_to_partner') };
}

function verifierRefus(r) {
  if (r.transmise || r.statut < 400) throw new Error('Demande transmise à un partenaire sans l’accord du visiteur');
  if (r.corps.code !== 'NO_PARTNER_CONSENT') throw new Error(`Transmission refusée pour une autre raison que l’accord : ${r.statut} ${r.corps.code}`);
}

export async function parcours({ navigateur, equipe, accords, etape, tolerer }) {
  const nomme = accords.partenaires.api ? await partenaire(equipe, 'immo') : null;
  const annonce = await annonceImmo(equipe);
  etape('annonce publiée par l’API', nomme ? 'partenaire nommé créé' : '');

  const sans = await demander(navigateur, annonce, null);
  const refus = await transmettre(navigateur, equipe, sans, 'Essai de transmission sans accord.');
  verifierRefus(refus);
  await attendreTexte(refus.page, refus.corps.message);
  etape('sans accord : demande reçue, transmission refusée et expliquée à l’équipe');

  const avec = await demander(navigateur, annonce, (page) => donnerAccord(page, nomme, accords.partenaires.site));
  etape('demande envoyée avec accord', avec.accord);
  const note = 'Dossier fictif transmis pendant le parcours.';
  const r = await transmettre(navigateur, equipe, avec, note);
  if (avec.accord === 'ancien site') {
    // L'API veut un accord par partenaire et le site ne le propose pas encore : rien ne doit être transmis
    verifierRefus(r);
    tolerer('avec accord : demande transmise au partenaire', 'L’API refuse bien la transmission.');
    return;
  }
  if (r.statut !== 201 || !r.transmise) throw new Error(`Transmission refusée (${r.statut} ${r.corps.code ?? ''}) malgré l'accord du visiteur`);
  await attendreTexte(r.page, TRANSMISE);
  await attendreTexte(r.page, note);
  etape('avec accord : demande transmise au partenaire');
}
