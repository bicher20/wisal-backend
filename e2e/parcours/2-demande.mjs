// Parcours 2 : un visiteur sans compte lit une annonce et demande un contact. Avec son accord, l'équipe retrouve la demande dans
// le CRM et la note « transmise au partenaire ». Sans accord, la même demande arrive, mais la transmission est refusée.
// Accord nommé (API et site à jour) : une case décochée par partenaire, seul le partenaire coché reçoit. L'accord se retire
// par le lien reçu par e-mail (visiteur) ou dans l'espace (compte). Un texte changé entre la lecture et l'envoi n'est jamais accepté à l'insu de la personne.
import { ADMIN, logMark, SITE } from '../e2e-env.mjs';
import { adresse, annonceImmo, compte, lienRecu, partenaire, unique } from './donnees.mjs';
import { aller, appuyer, attendreCase, attendreChemin, attendreTexte, cases, cliquer, cocher, confirmer, erreurAttendue, estCochee, saisir, trouver } from './navigateur.mjs';

export const nom = 'Demande : annonce, contact avec et sans accord, transmission dans le CRM';
const FORMULAIRE = 'form:has(input[name="website"])';
const TRANSMISE = 'Transmise au partenaire';

/** Texte d'accord de chaque partenaire, rendu par l'API : la preuve gardée est celle de cette phrase, le site doit la montrer telle quelle. */
async function lireTextes(equipe, ...partenaires) {
  const { partners } = await equipe.api('/api/consents/partners?rubric=immo');
  return partenaires.map(({ id }) => partners.find((p) => p.id === id));
}
/** Coche la case de `choisi`, et vérifie que celle de `autre` est proposée, puis reste décochée. */
async function cocherPartenaire(page, formulaire, { choisi, autre }) {
  const i = await attendreCase(page, formulaire, choisi.text), j = await attendreCase(page, formulaire, autre.text);
  if (i === j) throw new Error(`Une seule case pour « ${choisi.name} » et « ${autre.name} » : l'accord doit être donné partenaire par partenaire`);
  await cocher(page, formulaire, i);
  if (await estCochee(page, formulaire, j)) throw new Error(`« ${autre.name} » coché sans geste de la personne`);
}

/** L'équipe demande à l'API de transmettre à `partenaire` ; rend le code du refus, ou null. L'admin ne permet pas encore de choisir. */
const refusPour = (equipe, id, partenaire) =>
  equipe.api(`/api/admin/crm/leads/${id}/activities`, { body: { type: 'transferred_to_partner', body: 'Essai de transmission fictif.', partnerId: partenaire.id } }).then(
    () => null,
    (e) => / → 400 .*"code":"(\w+)"/s.exec(e.message)?.[1] ?? e.message,
  );
async function exigerRefus(equipe, id, partenaire, quand) {
  const code = await refusPour(equipe, id, partenaire);
  if (code !== 'NO_PARTNER_CONSENT') throw new Error(`${quand} : transmission à « ${partenaire.name} » ${code ? `refusée pour une autre raison (${code})` : 'acceptée'}`);
}

/** Retire l'accord donné à `partenaire`, dans l'espace ou par le lien reçu par e-mail : même écran. */
async function retirer(page, partenaire, autre, envoie) {
  const ligne = { dans: ['li', partenaire.name] };
  await trouver(page, 'button', 'Retirer mon accord', ligne);
  if (await page.evaluate((t) => document.querySelector('main').innerText.includes(t), autre.name)) throw new Error(`Accord affiché pour « ${autre.name} », jamais coché`);
  await appuyer(page, 'Retirer mon accord', ligne);
  await confirmer(page, 'Retirer votre accord ?', 'Retirer mon accord', envoie);
  await trouver(page, 'li p', 'Accord retiré le', { debut: true, ...ligne });
}

/** Accord : la case du partenaire nommé (A06-1), sinon la case unique d'avant. Rend « nommé », « général » ou « ancien site ». */
async function donnerAccord(page, nomme, siteAJour) {
  if (nomme && siteAJour) {
    await cocherPartenaire(page, FORMULAIRE, nomme);
    return 'nommé';
  }
  const libelles = await cases(page, FORMULAIRE);
  if (libelles.length !== 1) throw new Error(`Case d’accord introuvable. Cases : ${libelles.join(' | ') || 'aucune'}`);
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
  const donne = accord ? await accord(page) : 'aucun', repere = logMark();
  await cliquer(page, `${FORMULAIRE} button[type="submit"]`, { envoie: 'POST /api/immo/listings/*/contact' });
  await attendreTexte(page, 'Demande envoyée');
  return { email, demandeur, accord: donne, repere };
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
  const id = new URL(page.url()).pathname.split('/').pop();
  const lead = await equipe.api(`/api/admin/crm/leads/${id}`);
  return { page, id, statut: reponse.status(), corps, transmise: lead.events.some((e) => e.type === 'transferred_to_partner') };
}

function verifierRefus(r) {
  if (r.transmise || r.statut < 400) throw new Error('Demande transmise à un partenaire sans l’accord du visiteur');
  if (r.corps.code !== 'NO_PARTNER_CONSENT') throw new Error(`Transmission refusée pour une autre raison que l’accord : ${r.statut} ${r.corps.code}`);
}

export async function parcours({ navigateur, equipe, accords, etape, tolerer }) {
  let nomme = null;
  if (accords.partenaires.api) {
    const [choisi, autre] = await lireTextes(equipe, await partenaire(equipe, 'immo'), await partenaire(equipe, 'immo'));
    nomme = { choisi, autre };
  }
  const annonce = await annonceImmo(equipe);
  etape('annonce publiée par l’API', nomme ? 'deux partenaires créés' : '');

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
  if (avec.accord !== 'nommé') return;

  // Un partenaire que le visiteur n'a pas coché : l'API refuse, même quand un autre est accepté
  await exigerRefus(equipe, r.id, nomme.autre, 'Partenaire non coché');
  etape('autre partenaire : transmission refusée');

  const lien = await lienRecu(avec.email, '/accords', { after: avec.repere });
  const chezVisiteur = await navigateur.page();
  await aller(chezVisiteur, lien);
  await trouver(chezVisiteur, 'li p', 'Accord donné le', { debut: true, dans: ['li', nomme.choisi.name] });
  if (new URL(chezVisiteur.url()).hash) throw new Error('Le jeton du lien reçu par e-mail reste dans l’adresse');
  // Le lien peut être transféré : il montre les accords, jamais la personne
  const montre = await chezVisiteur.evaluate(() => document.body.innerText);
  for (const secret of [avec.demandeur, avec.email, '655443322']) if (montre.includes(secret)) throw new Error(`La page du lien montre « ${secret} »`);
  await retirer(chezVisiteur, nomme.choisi, nomme.autre, 'POST /api/consents/link/withdraw');
  await exigerRefus(equipe, r.id, nomme.choisi, 'Accord retiré par le lien');
  etape('accord retiré par le lien reçu par e-mail : transmission refusée ensuite');

  // L'équipe renomme un partenaire pendant que la personne lit : la phrase qu'elle a cochée n'est plus celle qui serait gardée
  const [ancien] = await lireTextes(equipe, await partenaire(equipe, 'immo'));
  const client = await compte('demandeur');
  const page = await navigateur.page({ cookies: client.api.cookies() });
  await aller(page, `${SITE}/immo/annonce/${annonce.slug}`);
  await cocherPartenaire(page, 'main', nomme);
  await cocher(page, 'main', await attendreCase(page, 'main', ancien.text));
  await equipe.api(`/api/admin/partners/${ancien.id}`, { method: 'PATCH', body: { name: `Partenaire Renommé ${unique()}` } });
  const [nouveau] = await lireTextes(equipe, ancien);
  erreurAttendue(page);
  const envoi = { envoie: 'POST /api/immo/listings/*/contact' };
  await appuyer(page, 'Envoyer ma demande', envoi);
  await attendreTexte(page, 'Votre demande n’est pas encore envoyée');
  const relue = await attendreCase(page, 'main', nouveau.text);
  if ((await cases(page, 'main')).some((l) => l.includes(ancien.name))) throw new Error('L’ancien texte de l’accord est encore proposé');
  if (await estCochee(page, 'main', relue)) throw new Error('Texte changé : la case reste cochée, la personne accepterait sans avoir lu');
  if (!(await estCochee(page, 'main', await attendreCase(page, 'main', nomme.choisi.text)))) throw new Error('Un accord dont le texte n’a pas changé a été décoché');
  const { items: avant } = await client.api('/api/leads/mine');
  if (avant.length) throw new Error('Demande enregistrée malgré le texte changé');
  await cocher(page, 'main', relue);
  erreurAttendue(page, false);
  await appuyer(page, 'Envoyer ma demande', envoi);
  await attendreTexte(page, 'Demande envoyée');
  const { id } = (await client.api('/api/leads/mine')).items[0];
  const gardes = (await client.api(`/api/leads/mine/${id}`)).consents.map((c) => c.partnerName).sort();
  if (gardes.join() !== [nomme.choisi.name, nouveau.name].sort().join()) throw new Error(`Accords gardés : ${gardes.join(', ') || 'aucun'}`);
  etape('texte changé pendant la lecture : rien n’est envoyé, la case est à relire et à recocher');

  await aller(page, `${SITE}/espace/demandes/${id}`);
  await retirer(page, nomme.choisi, nomme.autre, 'DELETE /api/leads/mine/*/consents/*');
  // Retirer un accord ne touche pas aux autres
  await trouver(page, 'li p', 'Accord donné le', { debut: true, dans: ['li', nouveau.name] });
  await exigerRefus(equipe, id, nomme.choisi, 'Accord retiré dans l’espace');
  etape('accord retiré dans l’espace : transmission refusée ensuite');
}
