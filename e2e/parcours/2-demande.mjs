// Parcours 2 : un visiteur sans compte lit une annonce et demande un contact. Avec son accord, l'équipe retrouve la demande dans
// le CRM et la note « transmise au partenaire ». Sans accord, la même demande arrive, mais la transmission est refusée.
// Accord nommé (API et site à jour) : une case décochée par partenaire, seul le partenaire coché reçoit. L'accord se retire
// par le lien reçu par e-mail (visiteur) ou dans l'espace (compte). Un texte changé entre la lecture et l'envoi n'est jamais accepté à l'insu de la personne.
import { ADMIN, apiClient, logMark, SITE } from '../e2e-env.mjs';
import { applicable } from './attendus.mjs';
import { traces } from './gestes.mjs';
import { adresse, annonceImmo, compte, lienRecu, partenaire, unique } from './donnees.mjs';
import { aller, appuyer, attendreCase, attendreChemin, attendreTexte, cases, cliquer, cocher, confirmer, erreurAttendue, estCochee, forcer, remplir, saisir, trouver, visible } from './navigateur.mjs';

export const nom = 'Demande : annonce, contact avec et sans accord, transmission dans le CRM';
const FORMULAIRE = 'form:has(input[name="website"])';
const TRANSMISE = 'Transmise au partenaire', AUCUN = 'Ce client n’a accepté aucun partenaire';
/** Champ du compte rendu dans la fiche du CRM. Depuis le 27/12/2026, le formulaire « Noter un échange » préfixe ses champs par son nom. */
const champ = (nom) => `:is(#${nom}, #echange_${nom})`;
const AJOUTER = `form:has(${champ('body')}) button[type="submit"]`, ACTIVITE = 'POST /api/admin/crm/leads/*/activities';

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

/** L'équipe demande à l'API, sans passer par l'écran, de transmettre à `partenaire` ; rend le code du refus, ou null. */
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

/** L'équipe crée un partenaire proposé en Immobilier, depuis CRM → Partenaires. */
async function creerDansAdmin(navigateur, equipe) {
  const name = `Partenaire Exemple ${unique()}`, dans = ['[role="dialog"]', 'Nouveau partenaire'];
  const page = await navigateur.page({ cookies: equipe.api.cookies() });
  await aller(page, `${ADMIN}/crm/partenaires`);
  await appuyer(page, 'Nouveau partenaire');
  await remplir(page, 'Nom lu par le client', name, { dans });
  await cliquer(page, '.ant-form-item:has(label[title="Rubriques où le proposer"]) .ant-select');
  await cliquer(page, '.ant-select-item-option[title="Immobilier"]');
  // La liste reste ouverte pour un second choix : un clic sur le titre la referme
  await cliquer(page, '[role="dialog"] .ant-modal-title');
  await appuyer(page, 'Enregistrer', { dans, envoie: 'POST /api/admin/partners' });
  await trouver(page, 'td', name, { debut: true, dans: ['tr', 'Immobilier'] });
  const { id } = (await equipe.api('/api/admin/partners')).items.find((p) => p.name === name);
  return { id, name };
}

/** Ouvre la fiche d'une demande (lien de la liste, ou identifiant) et prépare une transmission. Rend la page et l'identifiant. */
async function preparer(navigateur, equipe, { demandeur, email, id }) {
  const page = await navigateur.page({ cookies: equipe.api.cookies() });
  await aller(page, `${ADMIN}/crm/${id ?? 'liste'}`);
  if (!id) await cliquer(page, `a[href^="/crm/"] ::-p-text(${demandeur})`);
  await attendreChemin(page, /^\/crm\/[0-9a-f-]{36}$/); // la liste montre déjà le nom et l'e-mail
  await attendreTexte(page, 'Historique');
  await attendreTexte(page, email);
  await cliquer(page, `.ant-select:has(${champ('type')})`);
  await cliquer(page, '.ant-select-item-option[title="Transmis au partenaire"]');
  return { page, id: new URL(page.url()).pathname.split('/').pop() };
}
/** Personne n'est accepté : l'écran le dit, « Ajouter » reste bloqué même avec un compte rendu, et l'API refuse l'appel direct. */
async function exigerBlocage(navigateur, equipe, demande, partenaire, quand) {
  const { page, id } = await preparer(navigateur, equipe, demande);
  await attendreTexte(page, AUCUN);
  await saisir(page, champ('body'), 'Essai de transmission fictif.');
  if (!(await page.$eval(AJOUTER, (b) => b.disabled))) throw new Error(`${quand} : l'admin laisse ajouter une transmission`);
  await exigerRefus(equipe, id, partenaire, quand);
  return id;
}
/** Ouvre « Transmettre à » : `refuse` y est visible avec la raison `motif`, et un clic dessus ne le choisit pas. */
async function exigerNonChoisissable(page, refuse, motif) {
  const liste = `.ant-select:has(${champ('partnerId')})`, option = `.ant-select-item-option[title="${refuse.name} (${motif})"]`;
  await cliquer(page, liste);
  const bloque = await (await visible(page, option)).evaluate((o) => o.getAttribute('aria-disabled') === 'true');
  if (!bloque) throw new Error(`« ${refuse.name} » (${motif}) n'est pas bloqué dans la liste`);
  await forcer(page, option);
  if (await page.$eval(liste, (c, nom) => c.innerText.includes(nom), refuse.name)) throw new Error(`« ${refuse.name} » (${motif}) a pu être choisi`);
}

/** Ancien admin : l'équipe note la transmission sans choisir de partenaire. Rend la réponse de l'API et la demande relue. */
async function transmettre(navigateur, equipe, demande, note) {
  const { page, id } = await preparer(navigateur, equipe, demande);
  erreurAttendue(page); // un refus est jugé par le parcours, pas une panne
  await saisir(page, champ('body'), note);
  const [reponse] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'POST' && /\/api\/admin\/crm\/leads\/[^/]+\/activities$/.test(r.url())),
    cliquer(page, AJOUTER, { envoie: ACTIVITE }),
  ]);
  const corps = await reponse.json();
  const lead = await equipe.api(`/api/admin/crm/leads/${id}`);
  return { page, id, statut: reponse.status(), corps, transmise: lead.events.some((e) => e.type === 'transferred_to_partner') };
}

function verifierRefus(r) {
  if (r.transmise || r.statut < 400) throw new Error('Demande transmise à un partenaire sans l’accord du visiteur');
  if (r.corps.code !== 'NO_PARTNER_CONSENT') throw new Error(`Transmission refusée pour une autre raison que l’accord : ${r.statut} ${r.corps.code}`);
}

export async function parcours({ navigateur, equipe, accords, etape, tolerer }) {
  // Admin à jour : partenaire choisi à l'écran. Celui d'avant n'envoie que la note, et l'API juge
  const choix = applicable('transmission', accords);
  let nomme = null;
  if (accords.partenaires.api) {
    const [choisi, autre] = await lireTextes(equipe, await (choix ? creerDansAdmin(navigateur, equipe) : partenaire(equipe, 'immo')), await partenaire(equipe, 'immo'));
    nomme = { choisi, autre };
  }
  if (choix) etape('partenaire créé par l’équipe dans l’admin');
  const annonce = await annonceImmo(equipe);
  etape('annonce publiée par l’API', nomme ? 'deux partenaires créés' : '');

  const sans = await demander(navigateur, annonce, null);
  if (choix) await exigerBlocage(navigateur, equipe, sans, nomme.choisi, 'Aucun accord');
  else {
    const refus = await transmettre(navigateur, equipe, sans, 'Essai de transmission sans accord.');
    verifierRefus(refus);
    await attendreTexte(refus.page, refus.corps.message);
  }
  etape('sans accord : demande reçue, transmission refusée et expliquée à l’équipe');

  const avec = await demander(navigateur, annonce, (page) => donnerAccord(page, nomme, accords.partenaires.site));
  etape('demande envoyée avec accord', avec.accord);
  const note = 'Dossier fictif transmis pendant le parcours.';
  if (avec.accord === 'ancien site') {
    // L'API veut un accord par partenaire et le site ne le propose pas encore : rien ne doit être transmis
    if (choix) await exigerBlocage(navigateur, equipe, avec, nomme.choisi, 'Accord général d’avant');
    else verifierRefus(await transmettre(navigateur, equipe, avec, note));
    tolerer('avec accord : demande transmise au partenaire', 'L’API refuse bien la transmission.');
    return;
  }
  let r;
  if (choix) {
    r = await preparer(navigateur, equipe, avec);
    await exigerNonChoisissable(r.page, nomme.autre, 'accord pas encore demandé');
    await cliquer(r.page, `.ant-select-item-option[title="${nomme.choisi.name}"]`);
    await saisir(r.page, champ('body'), note);
    await cliquer(r.page, AJOUTER, { envoie: ACTIVITE });
    await attendreTexte(r.page, `${TRANSMISE} : ${nomme.choisi.name}`);
  } else {
    r = await transmettre(navigateur, equipe, avec, note);
    if (r.statut !== 201 || !r.transmise) throw new Error(`Transmission refusée (${r.statut} ${r.corps.code ?? ''}) malgré l'accord du visiteur`);
  }
  await attendreTexte(r.page, TRANSMISE);
  await attendreTexte(r.page, note);
  etape('avec accord : demande transmise au partenaire');
  if (avec.accord !== 'nommé') return;

  if (choix) etape('dans l’admin, seul le partenaire accepté peut être choisi');

  // Un partenaire que le visiteur n'a pas coché : l'API refuse, même quand un autre est accepté
  await exigerRefus(equipe, r.id, nomme.autre, 'Partenaire non coché');
  etape('autre partenaire : transmission refusée');

  const lien = await lienRecu(avec.email, '/accords', { after: avec.repere });
  const chezVisiteur = await navigateur.page();
  await aller(chezVisiteur, lien);
  await trouver(chezVisiteur, 'li p', 'Accord donné le', { debut: true, dans: ['li', nomme.choisi.name] });
  if (new URL(chezVisiteur.url()).hash) throw new Error('Le jeton du lien reçu par e-mail reste dans l’adresse');
  // Le lien peut être transféré : il montre les accords, jamais la personne
  const vue = await apiClient()('/api/consents/link/view', { body: { token: new URL(lien).hash.slice(1) } });
  for (const [quoi, texte] of [['La page du lien', await chezVisiteur.evaluate(() => document.body.innerText)], ['L’API du lien', JSON.stringify(vue)]]) {
    const trouve = traces(texte, { prenom: 'Nadia', email: avec.email, telephone: '0655443322' });
    if (trouve.length) throw new Error(`${quoi} montre « ${trouve.join(' », « ')} »`);
  }
  await retirer(chezVisiteur, nomme.choisi, nomme.autre, 'POST /api/consents/link/withdraw');
  if (choix) await exigerBlocage(navigateur, equipe, { ...avec, id: r.id }, nomme.choisi, 'Accord retiré par le lien');
  else await exigerRefus(equipe, r.id, nomme.choisi, 'Accord retiré par le lien');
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
  if (choix) await exigerNonChoisissable((await preparer(navigateur, equipe, { email: client.email, id })).page, nomme.choisi, 'accord retiré');
  await exigerRefus(equipe, id, nomme.choisi, 'Accord retiré dans l’espace');
  etape('accord retiré dans l’espace : transmission refusée ensuite');
}
