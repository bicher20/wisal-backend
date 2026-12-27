// Ce que le job doit jouer : chaque parcours et ses étapes, dans l'ordre. Un parcours absent, en trop, vide ou arrêté trop tôt est un
// échec. Ajouter ou retirer un parcours ou une étape se décide donc ici aussi (tests/parcours-navigateur.test.ts compare avec les fichiers).
// `si` : étape, ou parcours entier, joué seulement quand l'API et le site ont tous les deux ce qu'il vérifie (accords.mjs) ; il est alors obligatoire.
// `tolerables` : étape remplacée par un avertissement tant que le site ne propose pas l'accord nommé indiqué (accords.mjs).
import { readdirSync } from 'node:fs';

export const ATTENDUS = {
  '1-compte.mjs': { etapes: ['inscription envoyée', 'code accepté, espace ouvert', 'déconnexion', 'connexion par mot de passe', 'seconde déconnexion'] },
  '2-demande.mjs': {
    etapes: [{ nom: 'partenaire créé par l’équipe dans l’admin', si: 'transmission' }, 'annonce publiée par l’API', 'sans accord : demande reçue, transmission refusée et expliquée à l’équipe', 'demande envoyée avec accord', 'avec accord : demande transmise au partenaire',
      { nom: 'dans l’admin, seul le partenaire accepté peut être choisi', si: ['partenaires', 'transmission'] },
      { nom: 'autre partenaire : transmission refusée', si: 'partenaires' },
      { nom: 'accord retiré par le lien reçu par e-mail : transmission refusée ensuite', si: 'partenaires' },
      { nom: 'texte changé pendant la lecture : rien n’est envoyé, la case est à relire et à recocher', si: 'partenaires' },
      { nom: 'accord retiré dans l’espace : transmission refusée ensuite', si: 'partenaires' }],
    tolerables: { 'avec accord : demande transmise au partenaire': 'partenaires' },
  },
  '3-immobilier.mjs': { etapes: ['brouillon enregistré', 'annonce envoyée avec sa photo', 'annonce approuvée dans l’admin', 'annonce en ligne : espace, recherche et fiche'] },
  '4-cession.mjs': {
    etapes: ['cession publiée par l’API, avec une pièce', 'demande envoyée, confidentialité acceptée', 'repreneur pré-qualifié dans l’admin', 'accord du cédant, pièce visible par le repreneur', 'accès fermé : plus aucune pièce'],
  },
  '5-fournitures.mjs': {
    etapes: ['produit ajouté au panier', 'numéro invalide refusé, la personne amenée au champ en erreur', 'commande passée, 80 MAD et 30 MAD de livraison', 'commande confirmée dans l’admin, 49 en stock à l’écran', 'commande annulée par le client', 'stock rendu, 50 à l’écran'],
  },
  '6-emploi.mjs': { etapes: ['sur téléphone : offre trouvée, candidature envoyée avec son CV', 'candidature lue et CV téléchargé par le recruteur', 'présélection vue par le candidat'] },
  '7-financement-equipement.mjs': {
    etapes: ['demande de financement envoyée avec une pièce', 'dossier et pièce visibles par l’équipe', 'matériel au catalogue, devis demandé sans compte', 'demande de devis dans le CRM'],
  },
  '8-laboratoire.mjs': { etapes: ['bon envoyé depuis la fiche du laboratoire, avec une pièce', 'bon lu et reçu par le laboratoire', 'étape suivie par le praticien', 'bon fermé à un autre praticien'] },
  '9-equipe-actualites.mjs': {
    etapes: ['équipe connectée avec le code de l’application, pas avant', 'article publié, visible dans Actualités', 'titre corrigé, visible sans le renouvellement normal du cache'],
  },
  '10-formation-campus.mjs': {
    etapes: ['inscription, après information sur les coordonnées', 'inscrit et coordonnées vus par l’organisme', 'inscription annulée : coordonnées retirées à l’organisme', 'sur téléphone : stage et événement ouverts depuis Campus'],
  },
  '11-amenagement-travaux.mjs': {
    etapes: ['projet envoyé depuis la fiche du professionnel, transmis par l’équipe', { nom: 'avant l’accord : le professionnel ne voit ni coordonnées ni message', si: 'professionnels' }, 'avec accord : coordonnées lues par le professionnel', 'devis du professionnel lu par le praticien',
      { nom: 'proposition retenue par le praticien, lue par l’équipe, coordonnées toujours fermées', si: ['professionnels', 'choix', 'choixEquipe'] }, 'travaux sans accord : le professionnel voit la ville, ni coordonnées ni message'],
    tolerables: { 'avec accord : coordonnées lues par le professionnel': 'professionnels' },
  },
  '12-structure.mjs': { si: 'invitations', etapes: ['invitation envoyée depuis l’espace, en attente', 'lien refusé à un autre compte', 'lien ouvert sans compte connecté, connexion, invitation acceptée', 'nouveau membre vu par le responsable, plus rien en attente'] },
  '13-projet-cabinet.mjs': {
    si: 'projets',
    etapes: ['sur téléphone : projet commencé sans compte', 'inscription sans nom de structure, saisie reprise, projet enregistré', 'annonce ajoutée au projet depuis sa fiche', 'demande d’aménagement préremplie et envoyée depuis le projet', 'étape « En cours », demande et historique dans le projet', 'étape marquée réglée, puis rouverte', { nom: 'étape bloquée avec sa raison, aide proposée, puis en cours', si: 'etats' }, 'projet introuvable pour un autre compte'],
  },
};

/** Fichiers de parcours présents ; refuse tout écart avec la liste. */
export function fichiersAttendus(dossier, attendus = ATTENDUS) {
  const presents = readdirSync(dossier).filter((f) => /^\d+.*\.mjs$/.test(f));
  const absents = Object.keys(attendus).filter((f) => !presents.includes(f));
  const enTrop = presents.filter((f) => !(f in attendus));
  if (absents.length || enTrop.length) throw new Error(`Parcours différents de attendus.mjs. Absents : ${absents.join(', ') || 'aucun'}. Non déclarés : ${enTrop.join(', ') || 'aucun'}`);
  return Object.keys(attendus);
}

/** L'API et l'écran ont-ils tous les deux `quoi`, ou chacune des fonctions d'une liste ? Toujours vrai sans condition. */
export const applicable = (quoi, accords) => [quoi ?? []].flat().every((q) => accords?.[q]?.api && accords[q].site);

/** À partir de ce jour, une fonction présente partout mais pas encore exigée fait échouer « contrat ». Avant : avertissement. */
export const ECHEANCE = '2027-01-04';
/**
 * Conditions des parcours devenues vraies (A1) : la fonction est là des deux côtés, elle doit être exigée (`exige`, accords.mjs). Sinon, une
 * réécriture du site qui ne contiendrait plus la trace cherchée la remettrait « en attente » sans bruit.
 * `bloquant` : seulement quand plus aucune fonction n'est attendue et que l'échéance est passée. Entre la fusion du site et celle de
 * l'admin, ou le temps de poser le retrait, les PR de l'API restent possibles.
 */
export function conditionsDevenues(accords, { attendus = ATTENDUS, jour = new Date().toISOString().slice(0, 10), echeance = ECHEANCE } = {}) {
  const citees = [...new Set(Object.values(attendus).flatMap(({ si, etapes = [], tolerables = {} }) => [si, ...etapes.map((e) => e.si), ...Object.values(tolerables)]).flat())].filter((q) => q && !accords[q]?.exige);
  const vraies = citees.filter((q) => applicable(q, accords));
  return { vraies, attendues: citees.filter((q) => !vraies.includes(q)), bloquant: vraies.length > 0 && vraies.length === citees.length && jour >= echeance };
}

/** Suit les étapes d'un parcours : chacune à sa place, et toutes faites à la fin. */
export function suivreEtapes({ etapes: toutes, tolerables = {} }, { accords, dire, avertir, verifier = () => undefined }) {
  const etapes = toutes.filter((e) => applicable(e.si, accords)).map((e) => e.nom ?? e);
  const attente = toutes.filter((e) => !applicable(e.si, accords)).map((e) => e.nom);
  if (attente.length) dire(`  … en attente de l'API et du site : ${attente.join(' ; ')}`);
  let faites = 0;
  const avancer = (nom) => {
    if (etapes[faites] !== nom) throw new Error(`Étape inattendue : « ${nom} » au lieu de « ${etapes[faites] ?? 'la fin'} » (attendus.mjs)`);
    faites += 1;
  };
  return {
    etape(nom, detail) {
      // Une écriture refusée ou envoyée deux fois l'emporte sur ce que l'écran annonce
      verifier();
      avancer(nom);
      dire(`  ✔ ${nom}${detail ? ` (${detail})` : ''}`);
    },
    /** Étape impossible parce que le site ne propose pas encore l'accord nommé que l'API exige. Tout autre cas est un échec. */
    tolerer(nom, motif) {
      const accord = accords?.[tolerables[nom]];
      if (!accord?.api || accord.site) throw new Error(`« ${nom} » : échec non toléré, ${motif}`);
      avancer(nom);
      avertir(`${nom} : non vérifié, le site ne propose pas encore les ${tolerables[nom]} nommés. ${motif}`);
    },
    /** Rend le nombre d'étapes. */
    terminer() {
      if (!etapes.length || faites < etapes.length) throw new Error(`Parcours arrêté trop tôt : ${faites} étape(s) sur ${etapes.length}, « ${etapes[faites] ?? 'aucune étape attendue'} » jamais atteinte`);
      return faites;
    },
  };
}
