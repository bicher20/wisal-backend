/**
 * Projets préliminaires des textes légaux de Wisal, en français.
 * Rédigés d'après le fonctionnement réel de la plateforme (code et décisions du projet) au 17/12/2026.
 * Ce ne sont PAS des documents juridiques validés : relecture obligatoire par le conseil du client avant toute publication.
 * Aucune information d'identification n'est inventée : chaque donnée manquante est un repère [À COMPLÉTER : …].
 */
import type { LegalDraft } from './types.js';

/**
 * Bandeau des textes PUBLIÉS en version provisoire (décision orchestrateur du 19/12/2026, constats parcours-04 / tech-03) :
 * l'inscription et le paiement renvoient vers ces pages, elles doivent donc exister dès J0, clairement marquées.
 * L'équipe retire le bandeau dans l'admin une fois le texte validé par le conseil juridique.
 */
export const PROVISIONAL_BANNER_FR =
  '<blockquote><p><strong>Version provisoire — en cours de validation juridique.</strong> Ce texte s’applique en attendant sa version définitive, actuellement relue par un conseil juridique ; il pourra être modifié. Toute modification importante vous sera signalée.</p></blockquote>';

export const BANNER_FR =
  '<blockquote><p><strong>Projet préliminaire — à faire valider par un conseil juridique avant publication.</strong> Ce texte est un premier jet rédigé à partir du fonctionnement de la plateforme ; il ne constitue pas un avis juridique et ne garantit pas la conformité à la réglementation.</p></blockquote>';

const EDITEUR = 'ALL MEDICAL SARL AU';

export const LEGAL_FR: LegalDraft[] = [
  {
    slug: 'mentions-legales',
    title: 'Mentions légales',
    excerpt: 'Éditeur, hébergeur et informations légales de la plateforme Wisal.',
    html: `
<h2>1. Éditeur de la plateforme</h2>
<p>La plateforme Wisal.ma — « L’écosystème dentaire au Maroc », accessible à l'adresse wisal.ma et sur ses sous-domaines (ci-après « la Plateforme »), est éditée par :</p>
<ul>
<li>Raison sociale : ${EDITEUR}</li>
<li>Forme juridique et capital social : société à responsabilité limitée à associé unique (SARL AU) au capital de 100 000 MAD</li>
<li>Siège social : Rue 13 n° C4, Hay Moulay Ismail RCD, Meknès, Maroc</li>
<li>Registre du commerce : Meknès, n° 39985 (Tribunal de première instance de Meknès)</li>
<li>Identifiant commun de l'entreprise (ICE) : [À COMPLÉTER]</li>
<li>Identifiant fiscal (IF) : [À COMPLÉTER]</li>
<li>Téléphone : [À COMPLÉTER] — Email : [À COMPLÉTER : adresse de contact, par exemple contact@wisal.ma]</li>
<li>Directeur de la publication : M. Mouhsine Chbiki, gérant [À COMPLÉTER : à confirmer par le client]</li>
</ul>

<h2>2. Hébergement</h2>
<p>La Plateforme est hébergée sur un serveur privé virtuel fourni par netcup GmbH, dans un centre de données situé dans l'Union européenne.</p>
<ul>
<li>Hébergeur : netcup GmbH (société à responsabilité limitée de droit allemand), immatriculée au registre du commerce de Mannheim sous le n° HRB 705547</li>
<li>Adresse : Emmy-Noether-Straße 10, 76131 Karlsruhe, Allemagne</li>
<li>Localisation des serveurs : [À COMPLÉTER : centre de données choisi à la commande, prévu à Nuremberg (Allemagne)]</li>
</ul>
<p>L'affichage des cartes et la recherche d'adresses utilisent Google Maps Platform (Google). Lorsque le quota gratuit de Google est atteint, la Plateforme bascule sur des cartes et une recherche d'adresses hébergées sur son propre serveur (données OpenStreetMap, © les contributeurs OpenStreetMap, licence ODbL ; recherche d'adresses Photon).</p>

<h2>3. Objet de la Plateforme</h2>
<p>Wisal est une plateforme numérique dédiée au secteur dentaire au Maroc. Elle met en relation des praticiens, étudiants, propriétaires, agences immobilières, fournisseurs et partenaires, notamment pour la recherche de locaux, la cession de cabinets, le financement et l'équipement. L'éditeur agit comme intermédiaire : il n'est pas partie aux contrats conclus entre les utilisateurs ou avec ses partenaires, sauf mention contraire.</p>

<h2>4. Propriété intellectuelle</h2>
<p>La marque Wisal.ma, le logo, la charte graphique, les textes, la structure et les logiciels de la Plateforme sont la propriété de l'éditeur ou de ses concédants. Toute reproduction ou réutilisation, totale ou partielle, sans autorisation écrite est interdite. Les contenus publiés par les utilisateurs (annonces, photos, messages) restent leur propriété dans les conditions prévues par les Conditions d'utilisation. [À COMPLÉTER : numéro de dépôt de la marque auprès de l'OMPIC, s'il existe]</p>

<h2>5. Signalement d'un contenu</h2>
<p>Toute personne peut signaler une annonce ou un contenu qu'elle estime illicite, trompeur ou contraire aux règles de la Plateforme grâce au bouton « Signaler » présent sur chaque annonce, ou en écrivant à [À COMPLÉTER : adresse email de signalement]. Les signalements sont examinés par l'équipe de modération de Wisal.</p>

<h2>6. Données personnelles et cookies</h2>
<p>Le traitement des données personnelles est décrit dans la Politique de confidentialité et l'usage des cookies dans la Politique cookies. Déclaration ou autorisation auprès de la Commission nationale de contrôle de la protection des données à caractère personnel (CNDP) : [À COMPLÉTER : numéro de récépissé ou d'autorisation CNDP].</p>

<h2>7. Droit applicable</h2>
<p>Les présentes mentions sont régies par le droit marocain. [À COMPLÉTER : juridiction compétente, à valider par le conseil]</p>
`,
  },
  {
    slug: 'confidentialite',
    title: 'Politique de confidentialité',
    excerpt: 'Quelles données Wisal collecte, pourquoi, avec qui elles sont partagées, combien de temps elles sont conservées et comment exercer vos droits.',
    html: `
<p>Cette politique explique comment ${EDITEUR} (« Wisal », « nous ») traite les données personnelles des utilisateurs de la Plateforme, conformément à la loi n° 09-08 relative à la protection des personnes physiques à l'égard du traitement des données à caractère personnel et à ses textes d'application.</p>

<h2>1. Responsable du traitement</h2>
<p>Le responsable du traitement est ${EDITEUR}, [À COMPLÉTER : adresse du siège]. Contact pour toute question relative à vos données : [À COMPLÉTER : adresse email dédiée, par exemple donnees@wisal.ma]. Formalités CNDP : [À COMPLÉTER : numéro(s) de récépissé de déclaration et d'autorisation, y compris pour les transferts à l'étranger].</p>

<h2>2. Données que nous collectons</h2>
<h3>2.1 Compte utilisateur</h3>
<ul>
<li>Identité et contact : prénom, nom, adresse email, numéro de téléphone.</li>
<li>Profil : type de compte (praticien, étudiant, propriétaire, agence, fournisseur, laboratoire, organisme de formation, annonceur, candidat, repreneur), nom et ville de la structure le cas échéant, code de parrainage.</li>
<li>Mot de passe : jamais conservé en clair, uniquement sous forme d'empreinte chiffrée irréversible.</li>
<li>Connexion avec Google (facultative) : identifiant de compte Google, adresse email, prénom et nom transmis par Google.</li>
<li>Vérification professionnelle (praticiens) : numéro professionnel et statut de vérification.</li>
</ul>
<h3>2.2 Sécurité et journaux</h3>
<ul>
<li>Sessions de connexion : adresse IP, navigateur et système (« user agent »), dates de connexion et de dernière activité.</li>
<li>Appareils de confiance, codes de vérification à usage unique envoyés par email (conservés uniquement sous forme d'empreinte).</li>
<li>Journal des actions sensibles (connexion, modification de compte, modération, accès aux documents) avec adresse IP.</li>
</ul>
<h3>2.3 Annonces et contenus</h3>
<ul>
<li>Annonces publiées (Immo, Transfer, Equip) : description, prix, surface, photos, ville et quartier. L'adresse précise reste privée ; seule une position approximative est affichée. Les métadonnées des photos (dont la position GPS) sont supprimées automatiquement.</li>
<li>Favoris, recherches enregistrées et alertes, signalements.</li>
</ul>
<h3>2.4 Demandes et échanges</h3>
<ul>
<li>Demandes de contact sur une annonce, y compris sans compte : nom, email, téléphone, message.</li>
<li>Provenance de la demande : page d'arrivée et paramètres de campagne (UTM).</li>
<li>Consentement éventuel à être recontacté par des partenaires de Wisal.</li>
<li>Messages échangés avec l'équipe Wisal dans votre espace.</li>
</ul>
<h3>2.5 Finance</h3>
<p>Pour une demande de financement : nature et montant du projet, situation professionnelle et financière déclarée, et documents justificatifs que vous téléversez. Ces documents sont analysés par un antivirus et stockés dans un espace privé.</p>
<h3>2.6 Transfer (cession de cabinets)</h3>
<p>Informations de préqualification du repreneur, acceptation de l'engagement de confidentialité (version et date), demandes d'accès au dossier et journal des consultations des documents de la salle de données.</p>
<h3>2.7 Crédits, newsletter et notifications</h3>
<p>Historique des crédits (attribution, utilisation), inscription à la newsletter (après confirmation par email), notifications.</p>
<h3>2.8 Statistiques publicitaires</h3>
<p>Les emplacements publicitaires gérés par Wisal comptent des affichages et des clics de manière agrégée, sans profil individuel. [À COMPLÉTER si des outils de mesure d'audience ou pixels publicitaires sont ajoutés]</p>

<h2>3. Finalités et bases légales</h2>
<table>
<thead><tr><th>Finalité</th><th>Base légale</th></tr></thead>
<tbody>
<tr><td>Créer et gérer votre compte, vous authentifier, sécuriser la Plateforme</td><td>Exécution des conditions d'utilisation ; intérêt légitime (sécurité)</td></tr>
<tr><td>Publier et modérer les annonces</td><td>Exécution des conditions d'utilisation</td></tr>
<tr><td>Traiter vos demandes (contact, financement, accès à un dossier de cession, devis) et vous rappeler</td><td>Exécution de mesures précontractuelles à votre demande</td></tr>
<tr><td>Transmettre votre demande à un partenaire (banque, société de leasing, fournisseur, annonceur)</td><td>Votre consentement exprès, recueilli au moment de la demande</td></tr>
<tr><td>Envoyer les alertes de recherche et la newsletter</td><td>Votre consentement (double confirmation pour la newsletter)</td></tr>
<tr><td>Tenir les journaux de sécurité et répondre aux obligations légales</td><td>Obligation légale ; intérêt légitime</td></tr>
</tbody>
</table>
<p>[À COMPLÉTER : bases légales à valider par le conseil au regard de l'article 4 de la loi n° 09-08]</p>

<h2>4. Destinataires</h2>
<ul>
<li>L'équipe Wisal habilitée, selon ses fonctions (modération, conseil commercial, support).</li>
<li>L'annonceur concerné, lorsque vous le contactez au sujet d'une annonce.</li>
<li>Les partenaires financiers, fournisseurs ou prestataires, uniquement avec votre accord et pour la demande concernée.</li>
<li>Nos sous-traitants techniques, tenus à la confidentialité :
<ul>
<li>netcup GmbH — hébergement du serveur (Allemagne, Union européenne) ;</li>
<li>Resend — envoi des emails transactionnels [À COMPLÉTER : localisation du traitement, à vérifier] ;</li>
<li>Google — connexion avec un compte Google, si vous choisissez cette option ;</li>
<li>Google — affichage des cartes et suggestions d'adresses (Google Maps Platform) : votre navigateur échange directement avec Google (adresse IP, texte saisi dans la recherche d'adresse) [À COMPLÉTER : conditions de transfert et garanties, à valider par le conseil] ; en secours, cartes et recherche d'adresses hébergées sur le serveur de la Plateforme (données OpenStreetMap), sans transmission à un tiers.</li>
</ul></li>
<li>Les autorités, sur réquisition légale.</li>
</ul>
<p>Wisal ne vend ni ne loue vos données personnelles.</p>

<h2>5. Transferts hors du Maroc</h2>
<p>Le serveur de la Plateforme est situé dans l'Union européenne, et certains sous-traitants (Resend, Google) peuvent traiter des données en dehors du Maroc. Ces transferts sont encadrés conformément aux articles 43 et 44 de la loi n° 09-08. [À COMPLÉTER : références de la déclaration ou de l'autorisation de transfert délivrée par la CNDP, et garanties retenues avec chaque sous-traitant]</p>

<h2>6. Durées de conservation</h2>
<table>
<thead><tr><th>Données</th><th>Durée</th></tr></thead>
<tbody>
<tr><td>Codes de vérification envoyés par email</td><td>10 minutes</td></tr>
<tr><td>Jeton d'accès de session</td><td>15 minutes, renouvelé automatiquement</td></tr>
<tr><td>Session de connexion</td><td>30 jours sans activité</td></tr>
<tr><td>Appareil de confiance (évite un code à chaque connexion)</td><td>180 jours</td></tr>
<tr><td>Lien de téléchargement d'un document privé</td><td>5 minutes</td></tr>
<tr><td>Annonce publiée</td><td>60 jours, renouvelable ; elle est ensuite retirée du site</td></tr>
<tr><td>Compte supprimé</td><td>Données d'identification effacées immédiatement (email, nom, téléphone, double authentification), favoris et notifications supprimés, annonces archivées sans adresse</td></tr>
<tr><td>Sauvegardes techniques</td><td>14 jours</td></tr>
<tr><td>Newsletter</td><td>Jusqu'à la désinscription (lien dans chaque email)</td></tr>
<tr><td>Demandes (leads), messages, documents Finance et Transfer</td><td>[À COMPLÉTER : durée à définir ; aucune suppression automatique n'est encore en place]</td></tr>
<tr><td>Journal des actions sensibles et sessions expirées</td><td>[À COMPLÉTER : durée à définir ; aucune purge automatique n'est encore en place]</td></tr>
<tr><td>Données des demandes faites sans compte</td><td>[À COMPLÉTER : durée à définir] ; elles sont rattachées au compte créé ensuite avec le même email</td></tr>
</tbody>
</table>

<h2>7. Sécurité</h2>
<p>Nous appliquons des mesures techniques et organisationnelles adaptées : connexion chiffrée (HTTPS), mots de passe et codes stockés sous forme d'empreinte, cookies de session protégés, vérification par code des nouveaux appareils, double authentification obligatoire pour l'équipe Wisal, contrôle des droits d'accès à chaque ressource, analyse antivirus des documents, stockage privé des documents avec liens de téléchargement temporaires, journalisation des accès sensibles et sauvegardes chiffrées [À COMPLÉTER : préciser si les sauvegardes hors serveur sont chiffrées].</p>

<h2>8. Vos droits</h2>
<p>Conformément aux articles 7 à 9 de la loi n° 09-08, vous disposez d'un droit d'information, d'accès, de rectification et d'opposition (y compris à la prospection). Depuis votre espace, vous pouvez à tout moment modifier votre profil, télécharger une copie de vos données et supprimer votre compte. Pour toute autre demande, écrivez à [À COMPLÉTER : adresse email dédiée] en précisant votre identité. Vous pouvez également saisir la CNDP (www.cndp.ma).</p>

<h2>9. Mineurs</h2>
<p>La Plateforme s'adresse aux professionnels et aux étudiants majeurs. [À COMPLÉTER : âge minimum à confirmer par le conseil]</p>

<h2>10. Modifications</h2>
<p>Cette politique peut évoluer. La date de mise à jour et le numéro de version figurent en haut de la page ; en cas de changement important, les utilisateurs inscrits sont informés par email ou dans leur espace.</p>
`,
  },
  {
    slug: 'conditions',
    title: "Conditions générales d'utilisation",
    excerpt: "Règles d'accès et d'utilisation de la plateforme Wisal.",
    html: `
<h2>1. Objet et acceptation</h2>
<p>Les présentes conditions générales d'utilisation (« CGU ») encadrent l'accès et l'utilisation de la plateforme Wisal éditée par ${EDITEUR}. La création d'un compte, l'envoi d'une demande ou la publication d'un contenu valent acceptation des CGU.</p>

<h2>2. Services proposés</h2>
<ul>
<li><strong>Immobilier</strong> : annonces de locaux, plateaux médicaux et cabinets à louer ou à vendre.</li>
<li><strong>Cession de cabinets</strong> : mise en relation confidentielle entre cédants et repreneurs de cabinets, avec engagement de confidentialité et salle de données.</li>
<li><strong>Financement</strong> : simulateurs et transmission de demandes de financement à des partenaires.</li>
<li><strong>Équipement</strong> : catalogue d'équipements, comparateur et demandes de devis.</li>
<li>Autres rubriques (emploi, formation, conception, travaux, consommables, étudiants, laboratoires, actualités) au fur et à mesure de leur ouverture.</li>
<li>Espace personnel : demandes, messages avec l'équipe Wisal, favoris, alertes, crédits.</li>
</ul>
<p>Wisal agit comme intermédiaire et n'est partie à aucune transaction (location, vente, cession, crédit, achat) conclue entre utilisateurs ou avec des partenaires.</p>

<h2>3. Compte</h2>
<ul>
<li>L'inscription exige des informations exactes et une adresse email vérifiée par code. Un compte est personnel ; vous êtes responsable de la confidentialité de votre mot de passe et des actions réalisées depuis votre compte.</li>
<li>Les agences et structures professionnelles peuvent être soumises à vérification par l'équipe Wisal.</li>
<li>Vous pouvez supprimer votre compte à tout moment depuis votre espace ; la suppression est immédiate et définitive.</li>
</ul>

<h2>4. Annonces</h2>
<ul>
<li>Peuvent publier : agences immobilières, praticiens, propriétaires et l'équipe Wisal. Les annonces sont modérées avant publication ; les annonces des agences vérifiées peuvent être publiées directement puis contrôlées.</li>
<li>L'annonceur garantit être autorisé à proposer le bien, que les informations sont exactes et à jour, et qu'il détient les droits sur les photos publiées.</li>
<li>Sont interdits : les contenus trompeurs, illicites, discriminatoires, les doublons, les biens fictifs, les coordonnées dans le texte ou les photos, et toute reprise de contenus de tiers sans autorisation.</li>
<li>Une annonce est publiée pour 60 jours, renouvelable. Wisal peut refuser, suspendre ou retirer une annonce, en indiquant le motif.</li>
<li>En publiant, vous accordez à Wisal une licence non exclusive, gratuite, pour la durée de publication, d'afficher et d'adapter (format, recadrage) votre contenu sur la Plateforme et ses supports de promotion. [À COMPLÉTER : périmètre de la licence à valider par le conseil]</li>
</ul>

<h2>5. Prises de contact</h2>
<p>Selon l'annonce, les demandes sont traitées par l'équipe Wisal, qui vous rappelle, ou transmises directement à l'annonceur. Il est interdit d'utiliser les coordonnées obtenues à d'autres fins que la demande concernée, notamment pour de la prospection non sollicitée.</p>

<h2>6. Cession de cabinets : confidentialité</h2>
<p>L'accès au dossier complet d'un cabinet est subordonné à l'acceptation d'un engagement de confidentialité. Les informations reçues ne peuvent être utilisées que pour étudier la reprise. Toute violation peut entraîner la fermeture du compte, sans préjudice de poursuites.</p>

<h2>7. Financement</h2>
<p>Les simulations sont indicatives et ne constituent pas une offre de crédit. Wisal n'est pas un établissement de crédit : avec votre accord, l'équipe Wisal transmet votre demande à des partenaires financiers qui restent seuls décisionnaires. [À COMPLÉTER : statut réglementaire de l'activité d'intermédiation, à vérifier par le conseil au regard de la loi bancaire]</p>

<h2>8. Crédits</h2>
<p>Les crédits permettent de consulter des CV dans la rubrique emploi. Ils sont attribués à l'inscription, par parrainage ou par l'équipe Wisal (packs). Ils sont personnels, non cessibles et ne sont pas convertibles en argent. [À COMPLÉTER : durée de validité et remboursement éventuel des crédits non utilisés]</p>

<h2>9. Messagerie avec l'équipe Wisal</h2>
<p>La messagerie sert à échanger avec l'équipe Wisal ; elle n'est pas destinée à des échanges entre utilisateurs. Les propos injurieux ou les envois abusifs peuvent entraîner une restriction du service.</p>

<h2>10. Comportements interdits et sanctions</h2>
<p>Sont notamment interdits : l'usurpation d'identité, l'extraction automatisée de contenus, le contournement des mesures de sécurité, l'envoi de contenus malveillants et toute utilisation contraire à la loi. Wisal peut suspendre ou supprimer un compte en cas de manquement, après avertissement sauf urgence.</p>

<h2>11. Responsabilité</h2>
<p>Wisal s'efforce d'assurer la disponibilité et l'exactitude de la Plateforme sans pouvoir la garantir. Les annonceurs sont seuls responsables de leurs contenus. Wisal ne saurait être tenue responsable des transactions conclues entre utilisateurs ou avec des partenaires. [À COMPLÉTER : clauses de limitation de responsabilité à valider par le conseil, notamment au regard de la loi n° 31-08 pour les consommateurs]</p>

<h2>12. Données personnelles</h2>
<p>Les traitements de données sont décrits dans la Politique de confidentialité.</p>

<h2>13. Modification des CGU</h2>
<p>Wisal peut modifier les CGU ; la version en vigueur, sa date et son numéro figurent sur cette page. Les utilisateurs inscrits sont informés des changements importants.</p>

<h2>14. Droit applicable et litiges</h2>
<p>Les CGU sont régies par le droit marocain. En cas de litige, une solution amiable est recherchée en priorité. [À COMPLÉTER : tribunal compétent]</p>
`,
  },
  {
    slug: 'cookies',
    title: 'Politique cookies',
    excerpt: 'Les cookies utilisés par Wisal et leur rôle.',
    html: `
<h2>1. Qu'est-ce qu'un cookie ?</h2>
<p>Un cookie est un petit fichier déposé par un site dans votre navigateur. Il permet par exemple de rester connecté ou de sécuriser un formulaire.</p>

<h2>2. Cookies utilisés par Wisal</h2>
<p>À ce jour, Wisal n'utilise <strong>que des cookies strictement nécessaires</strong> au fonctionnement et à la sécurité de la Plateforme. Aucun cookie de mesure d'audience, de publicité ciblée ou de réseau social n'est déposé.</p>
<table>
<thead><tr><th>Nom</th><th>Rôle</th><th>Durée</th></tr></thead>
<tbody>
<tr><td>wisal_at</td><td>Garder votre session ouverte (jeton d'accès)</td><td>15 minutes</td></tr>
<tr><td>wisal_rt</td><td>Renouveler votre session sans vous redemander votre mot de passe</td><td>30 jours</td></tr>
<tr><td>wisal_csrf</td><td>Protéger les formulaires contre les requêtes frauduleuses</td><td>30 jours</td></tr>
<tr><td>wisal_dev</td><td>Reconnaître un appareil de confiance pour éviter un code à chaque connexion</td><td>180 jours</td></tr>
<tr><td>wisal_lc</td><td>Mémoriser l'étape de connexion en cours (saisie du code)</td><td>10 minutes</td></tr>
</tbody>
</table>
<p>Ces cookies sont déposés par Wisal uniquement ; ils ne servent ni au suivi ni à la publicité.</p>

<h2>3. Services tiers</h2>
<ul>
<li><strong>Connexion avec Google</strong> : si vous utilisez le bouton « Continuer avec Google », Google peut déposer ses propres cookies sur son domaine, selon sa politique de confidentialité.</li>
<li><strong>Cartes</strong> : les cartes Google Maps sont chargées depuis les serveurs de Google, qui peut utiliser ses propres traceurs selon ses règles [À COMPLÉTER : à vérifier par le conseil — consentement éventuel avant l'affichage d'une carte Google] ; la carte de secours est servie par le serveur de la Plateforme (données OpenStreetMap), sans aucun cookie.</li>
</ul>

<h2>4. Consentement</h2>
<p>Les cookies strictement nécessaires ne requièrent pas de consentement préalable selon les pratiques courantes ; c'est pourquoi aucun bandeau de consentement n'est affiché pour l'instant. [À VALIDER PAR LE CONSEIL : application de ce principe au regard de la loi n° 09-08 et des recommandations de la CNDP] Si des cookies de mesure d'audience ou publicitaires sont ajoutés, ils ne seront déposés qu'après votre accord, via un bandeau permettant d'accepter ou de refuser aussi facilement.</p>

<h2>5. Gérer les cookies</h2>
<p>Vous pouvez supprimer ou bloquer les cookies dans les réglages de votre navigateur. Le blocage des cookies strictement nécessaires empêche la connexion à votre compte.</p>
`,
  },
  {
    slug: 'cgv',
    title: 'Conditions générales de vente',
    excerpt: 'Conditions applicables aux services payants de Wisal (si applicable).',
    html: `
<p><strong>[SI APPLICABLE]</strong> Les présentes conditions générales de vente (« CGV ») s'appliquent aux services payants proposés par ${EDITEUR} sur la plateforme Wisal. Elles complètent les Conditions générales d'utilisation. [À COMPLÉTER : confirmer avec le client la liste des services payants effectivement commercialisés au lancement]</p>

<h2>1. Services payants</h2>
<ul>
<li><strong>Packs de crédits</strong> (rubrique emploi, consultation de CV) : Découverte, Pro, Cabinet. [À COMPLÉTER : prix TTC de chaque pack]</li>
<li><strong>Mise en avant d'annonces « À la une »</strong> (si applicable) : comptes éligibles choisis par l'équipe Wisal. [À COMPLÉTER : durées et prix]</li>
<li><strong>Publicité</strong> : emplacements gérés par l'équipe Wisal, sur devis et contrat séparé.</li>
</ul>

<h2>2. Commande</h2>
<p>La commande d'un pack de crédits se fait par une demande depuis l'espace personnel ou auprès de l'équipe Wisal (téléphone, email, messagerie). Un conseiller confirme la commande et transmet les modalités de règlement. [À COMPLÉTER : processus de confirmation écrite de la commande]</p>

<h2>3. Prix et paiement</h2>
<p>Les prix sont indiqués en dirhams marocains (MAD), toutes taxes comprises. [À COMPLÉTER : taux de TVA applicable] Au lancement, le règlement s'effectue par virement bancaire ; les crédits sont ajoutés au compte par l'équipe Wisal dès réception du paiement. [SI APPLICABLE : paiement en ligne par carte via le Centre monétique interbancaire (CMI), à compléter le cas échéant]</p>

<h2>4. Facturation</h2>
<p>Une facture est émise pour chaque paiement. [À COMPLÉTER : mentions de facturation, ICE du client professionnel]</p>

<h2>5. Exécution</h2>
<p>Les crédits sont disponibles dès leur attribution et visibles dans l'espace « Crédits » avec leur historique. Chaque consultation de CV débite le nombre de crédits indiqué ; un même CV n'est débité qu'une fois.</p>

<h2>6. Droit de rétractation</h2>
<p>[À VALIDER PAR LE CONSEIL : applicabilité du droit de rétractation prévu par la loi n° 31-08 aux clients non professionnels, et sort des crédits déjà utilisés. Les services sont principalement destinés à des professionnels.]</p>

<h2>7. Remboursement</h2>
<p>[À COMPLÉTER : politique de remboursement des crédits non utilisés et des mises en avant interrompues]</p>

<h2>8. Réclamations</h2>
<p>Toute réclamation peut être adressée à [À COMPLÉTER : adresse email ou postale du service client]. Une réponse est apportée dans un délai de [À COMPLÉTER] jours.</p>

<h2>9. Droit applicable</h2>
<p>Les CGV sont régies par le droit marocain. [À COMPLÉTER : juridiction compétente]</p>
`,
  },
];
