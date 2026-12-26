/**
 * Textes légaux de Wisal.ma en français — version 1 définitive (21/12/2026).
 * Rédigés par l'assistant IA du projet d'après le fonctionnement réel de la plateforme et les pratiques des plateformes de
 * référence (Avito, Jumia, Doctolib, Leboncoin, Indeed), dans le cadre du droit marocain ; validés par le client
 * (Marouane, ALL MEDICAL) le 21/12/2026. Relecture par un avocat recommandée : docs/legal/NOTE-VALIDATION.md.
 *
 * Les informations de la société et du contact ne sont PAS écrites ici : jetons {{societe.*}} et {{contact.*}} remplacés à
 * l'affichage par les réglages « Paramètres › Société et contact » (un paragraphe ou une ligne dont le jeton est vide,
 * comme l'ICE ou l'IF non renseignés, n'est pas affiché). Une fois amorcés dans le CMS, les textes se modifient dans l'admin.
 */
import type { LegalDraft } from './types.js';

/**
 * Anciens bandeaux (projet préliminaire du 17/12, version provisoire du 19/12) : plus jamais publiés. Gardés pour que
 * `npm run seed:legal` reconnaisse une page encore marquée et la remplace par la version définitive.
 */
export const LEGACY_PROVISIONAL_BANNER_FR =
  '<blockquote><p><strong>Version provisoire — en cours de validation juridique.</strong> Ce texte s’applique en attendant sa version définitive, actuellement relue par un conseil juridique ; il pourra être modifié. Toute modification importante vous sera signalée.</p></blockquote>';
export const LEGACY_DRAFT_BANNER_FR =
  '<blockquote><p><strong>Projet préliminaire — à faire valider par un conseil juridique avant publication.</strong> Ce texte est un premier jet rédigé à partir du fonctionnement de la plateforme ; il ne constitue pas un avis juridique et ne garantit pas la conformité à la réglementation.</p></blockquote>';

/** Désignation de l'éditeur reprise dans chaque texte. */
const EDITEUR = '{{societe.nom}}, {{societe.forme}} au capital de {{societe.capital}} MAD, immatriculée au registre du commerce de {{societe.rc_ville}} sous le n° {{societe.rc}}, dont le siège est situé {{societe.siege}}';
const MAIL = '<a href="mailto:{{contact.email}}">{{contact.email}}</a>';
const MAIL_DONNEES = '<a href="mailto:{{contact.email_donnees}}">{{contact.email_donnees}}</a>';
const TEL = '<a href="{{contact.telephone_lien}}">{{contact.telephone}}</a>';

export const LEGAL_FR: LegalDraft[] = [
  // ==================================================================================================== Mentions légales
  {
    slug: 'mentions-legales',
    title: 'Mentions légales',
    excerpt: 'Éditeur, directeur de la publication, hébergeur, propriété intellectuelle et contact de la plateforme Wisal.ma.',
    html: `
<h2>1. Éditeur de la plateforme</h2>
<p>La plateforme Wisal.ma — « L’écosystème dentaire au Maroc », accessible à l’adresse wisal.ma et sur ses sous-domaines ainsi que par tout service associé (ci-après « la Plateforme » ou « Wisal »), est éditée par :</p>
<ul>
<li>Raison sociale : {{societe.nom}}</li>
<li>Forme juridique : {{societe.forme}}</li>
<li>Capital social : {{societe.capital}} MAD</li>
<li>Registre du commerce : {{societe.rc_ville}}, n° {{societe.rc}} ({{societe.tribunal}})</li>
<li>Identifiant commun de l’entreprise (ICE) : {{societe.ice}}</li>
<li>Identifiant fiscal (IF) : {{societe.if}}</li>
<li>Siège social : {{societe.siege}}</li>
<li>Téléphone et WhatsApp : ${TEL} ({{contact.horaires}})</li>
<li>E-mail : ${MAIL}</li>
</ul>

<h2>2. Directeur de la publication</h2>
<p>{{societe.directeur}}.</p>

<h2>3. Hébergement</h2>
<ul>
<li>Hébergeur : netcup GmbH, société de droit allemand immatriculée au registre du commerce de Mannheim sous le n° HRB 705547</li>
<li>Adresse : Emmy-Noether-Straße 10, 76131 Karlsruhe, Allemagne</li>
<li>Localisation des serveurs : centre de données situé en Allemagne (Union européenne)</li>
</ul>
<p>Les cartes et la recherche d’adresses utilisent Google Maps Platform (Google) ; en secours, elles sont servies par le serveur de la Plateforme à partir des données OpenStreetMap (© les contributeurs OpenStreetMap, licence ODbL).</p>

<h2>4. Objet de la Plateforme et rôle de Wisal</h2>
<p>Wisal est une plateforme numérique dédiée aux professionnels du secteur dentaire au Maroc : annonces de locaux et de cabinets, cession de cabinets, mise en relation avec des partenaires de financement, équipement et consommables, emploi, formation, aménagement et travaux, laboratoires de prothèse, actualités. Pour les annonces et les contenus publiés par les utilisateurs, Wisal agit en qualité d’intermédiaire et d’hébergeur de contenus : il n’est pas partie aux contrats conclus entre utilisateurs ou avec des partenaires, sauf lorsqu’il vend lui-même un produit ou un service (rubrique Fournitures, services payants), auquel cas les Conditions générales de vente s’appliquent.</p>

<h2>5. Propriété intellectuelle</h2>
<p>La marque et le nom Wisal.ma, le logo, la charte graphique, les textes, bases de données, logiciels, sélections et la structure de la Plateforme sont la propriété exclusive de {{societe.nom}} ou de ses concédants et sont protégés notamment par la loi n° 2-00 relative aux droits d’auteur et droits voisins et la loi n° 17-97 relative à la protection de la propriété industrielle. Toute reproduction, représentation, extraction ou réutilisation, totale ou partielle, par quelque procédé que ce soit (y compris l’aspiration automatisée de données), sans autorisation écrite préalable, est interdite et constitue une contrefaçon. Les contenus publiés par les utilisateurs restent leur propriété dans les conditions prévues par les Conditions générales d’utilisation.</p>

<h2>6. Signalement d’un contenu illicite</h2>
<p>Toute personne peut signaler une annonce ou un contenu qu’elle estime illicite, trompeur ou contraire aux règles de la Plateforme grâce au bouton « Signaler » présent sur les annonces, ou en écrivant à ${MAIL} en indiquant l’adresse de la page, le contenu visé et les motifs du signalement. Wisal examine chaque signalement dans les meilleurs délais et retire promptement tout contenu manifestement illicite. Un signalement abusif ou de mauvaise foi peut engager la responsabilité de son auteur.</p>

<h2>7. Données personnelles et cookies</h2>
<p>Les traitements de données personnelles sont décrits dans la <a href="/confidentialite">Politique de confidentialité</a> et l’usage des cookies dans la <a href="/cookies">Politique cookies</a>, conformément à la loi n° 09-08 relative à la protection des personnes physiques à l’égard du traitement des données à caractère personnel. Pour toute question relative à vos données : ${MAIL_DONNEES}.</p>

<h2>8. Droit applicable</h2>
<p>Les présentes mentions sont régies par le droit marocain. Les litiges sont traités conformément aux Conditions générales d’utilisation (article « Litiges »).</p>
`,
  },

  // ==================================================================================================== Confidentialité
  {
    slug: 'confidentialite',
    title: 'Politique de confidentialité',
    excerpt: 'Quelles données Wisal collecte, pourquoi, avec qui elles sont partagées, combien de temps elles sont conservées et comment exercer vos droits (loi n° 09-08).',
    html: `
<p>La présente politique explique comment ${EDITEUR} (« Wisal », « nous »), traite les données à caractère personnel des utilisateurs de la Plateforme, conformément à la loi n° 09-08 relative à la protection des personnes physiques à l’égard du traitement des données à caractère personnel, à son décret d’application n° 2-09-165 et aux délibérations de la Commission nationale de contrôle de la protection des données à caractère personnel (CNDP).</p>

<h2>1. Responsable du traitement et contact</h2>
<p>Le responsable du traitement est {{societe.nom}}, {{societe.siege}}. Pour toute question ou demande relative à vos données : ${MAIL_DONNEES} (ou par courrier au siège). Les traitements mis en œuvre par la Plateforme font l’objet des formalités requises auprès de la CNDP.</p>

<h2>2. Données que nous collectons</h2>
<h3>2.1 Compte</h3>
<ul>
<li>Identité et contact : prénom, nom, adresse e-mail, numéro de téléphone.</li>
<li>Profil : type de compte (praticien, étudiant, assistant(e), propriétaire, agence, fournisseur, laboratoire, organisme de formation, architecte ou entreprise de travaux, candidat, repreneur…), structure, ville, spécialités, photo ou logo le cas échéant.</li>
<li>Mot de passe : jamais conservé en clair, uniquement sous forme d’empreinte irréversible. Connexion avec Google (facultative) : identifiant Google, e-mail, prénom et nom transmis par Google.</li>
<li>Vérification professionnelle : numéro d’inscription professionnel et statut de vérification. Nous ne demandons ni ne conservons votre numéro de carte d’identité nationale ni votre date de naissance.</li>
</ul>
<h3>2.2 Sécurité et journaux</h3>
<ul>
<li>Sessions : adresse IP, navigateur et système, dates de connexion et d’activité ; appareils de confiance ; codes de vérification à usage unique (conservés sous forme d’empreinte).</li>
<li>Journal des actions sensibles (connexion, modification de compte, modération, paiements, accès aux documents) et journal des e-mails envoyés (destinataire, objet, statut).</li>
</ul>
<h3>2.3 Annonces, profils et contenus</h3>
<p>Annonces (description, prix, photos, ville et quartier ; l’adresse précise reste privée), profils professionnels, offres d’emploi, formations, avis, favoris, recherches et alertes, signalements. Les métadonnées des photos (dont la position GPS) sont supprimées automatiquement.</p>
<h3>2.4 Demandes, échanges et candidatures</h3>
<ul>
<li>Demandes de contact, de devis, de financement, d’accès à un dossier de cession ou de travaux, y compris sans compte : nom, e-mail, téléphone, message, page d’origine et paramètres de campagne.</li>
<li>Messages échangés avec l’équipe Wisal et, le cas échéant, avec l’annonceur.</li>
<li>Candidatures : CV, lettre, parcours, disponibilités, et suivi de la candidature par le recruteur.</li>
<li>Financement : nature et montant du projet, situation professionnelle et financière déclarée, justificatifs téléversés (analysés par un antivirus et stockés dans un espace privé).</li>
<li>Cession de cabinets : préqualification du repreneur, acceptation de l’engagement de confidentialité (version et date), accès et consultations des documents de la salle de données.</li>
<li>Laboratoires : bons de travail, où le patient n’est désigné que par une référence pseudonyme. Il est interdit d’y saisir le nom ou toute donnée de santé identifiante d’un patient.</li>
</ul>
<h3>2.5 Commandes et paiements</h3>
<p>Commandes, adresse de livraison, devis, factures, historique des crédits et des achats. Les paiements par carte sont traités sur la page sécurisée du Centre monétique interbancaire (CMI) : Wisal ne reçoit ni ne conserve jamais le numéro de votre carte ; nous recevons seulement le résultat de l’opération et sa référence.</p>
<h3>2.6 Mesure d’audience et communications</h3>
<p>Statistiques de fréquentation et d’usage de la Plateforme (pages vues, événements tels que l’envoi d’une demande), établies de manière agrégée ; affichages et clics des emplacements publicitaires ; inscription à la newsletter (après double confirmation), préférences de notification. Le détail des traceurs figure dans la <a href="/cookies">Politique cookies</a>.</p>
<p><strong>Outil de mesure.</strong> Wisal utilise Umami, un outil de mesure d’audience libre <strong>hébergé sur ses propres serveurs</strong> (Union européenne), qui fonctionne <strong>sans cookie</strong> et sans identifiant enregistré sur votre appareil. Sont collectés : les pages consultées, le site ou la campagne de provenance, le type d’appareil, le navigateur, la langue, le pays et la ville déduits de l’adresse IP, les actions effectuées sur la Plateforme (recherches, consultation d’annonces, demandes envoyées, commandes) et des mesures de rapidité d’affichage. Votre adresse IP n’est pas conservée : elle sert uniquement, au moment de la visite, à calculer un identifiant de visite chiffré renouvelé chaque mois. Ces données ne permettent pas de vous identifier ; elles ne sont ni vendues, ni transmises à des tiers, ni utilisées pour de la publicité ou du profilage, et sont conservées 25 mois au plus. Le signal « Do Not Track » ou « Global Privacy Control » de votre navigateur est respecté. Vous pouvez vous opposer à tout moment à cette mesure : <a href="/confidentialite?mesure=off">ne pas mesurer mes visites</a> (votre choix est gardé dans votre navigateur).</p>
<p>Wisal utilise également Google Search Console, qui lui fournit des statistiques agrégées sur les recherches Google menant à la Plateforme ; aucune donnée concernant les visiteurs de la Plateforme n’est transmise à Google par ce service.</p>

<h2>3. Finalités et bases légales</h2>
<table>
<thead><tr><th>Finalité</th><th>Base légale (loi n° 09-08)</th></tr></thead>
<tbody>
<tr><td>Créer et gérer votre compte, vous authentifier, assurer le support</td><td>Exécution des conditions d’utilisation que vous avez acceptées</td></tr>
<tr><td>Publier, modérer et mettre en avant les annonces et contenus</td><td>Exécution des conditions d’utilisation</td></tr>
<tr><td>Traiter vos demandes (contact, devis, financement, cession, travaux, candidature) et vous rappeler</td><td>Mesures précontractuelles prises à votre demande</td></tr>
<tr><td>Transmettre votre demande à un partenaire (banque, société de leasing, fournisseur, professionnel, annonceur, recruteur)</td><td>Votre consentement exprès, recueilli au moment de la demande, pour le partenaire concerné</td></tr>
<tr><td>Vendre et livrer les produits et services payants, facturer, gérer les réclamations</td><td>Exécution du contrat ; obligations légales (comptables et fiscales)</td></tr>
<tr><td>Alertes de recherche, notifications et newsletter</td><td>Votre consentement (révocable à tout moment)</td></tr>
<tr><td>Informer nos clients professionnels de services analogues</td><td>Intérêt légitime, avec possibilité d’opposition à chaque envoi</td></tr>
<tr><td>Sécurité, prévention de la fraude, journaux, mesure d’audience agrégée, amélioration de la Plateforme</td><td>Intérêt légitime de Wisal</td></tr>
<tr><td>Répondre aux autorités et conserver les preuves</td><td>Obligation légale ; défense de nos droits</td></tr>
</tbody>
</table>

<h2>4. Destinataires</h2>
<ul>
<li>Le personnel habilité de Wisal, selon ses fonctions (modération, conseil, support, comptabilité), tenu à la confidentialité.</li>
<li>L’annonceur, le recruteur, l’organisateur ou le professionnel concerné, lorsque vous le contactez ou lui adressez une demande ou une candidature.</li>
<li>Les partenaires (banques, sociétés de leasing, fournisseurs, prestataires), uniquement avec votre accord et pour la demande concernée ; chaque partenaire devient alors responsable de son propre traitement.</li>
<li>Nos sous-traitants, liés par des engagements de confidentialité et de sécurité : netcup GmbH (hébergement et sauvegardes chiffrées, Allemagne) ; Resend (envoi des e-mails) ; Google (connexion avec Google si vous la choisissez, cartes et suggestions d’adresses) ; Centre monétique interbancaire (paiement par carte) ; prestataires de livraison pour les commandes.</li>
<li>Les autorités administratives ou judiciaires, sur réquisition légale.</li>
</ul>
<p>Wisal ne vend ni ne loue vos données personnelles.</p>

<h2>5. Transferts hors du Maroc</h2>
<p>Le serveur de la Plateforme et ses sauvegardes sont situés en Allemagne (Union européenne) ; certains sous-traitants (Resend, Google) peuvent traiter des données hors du Maroc, notamment aux États-Unis. Ces transferts sont effectués dans les conditions prévues par les articles 43 et 44 de la loi n° 09-08 (déclaration ou autorisation de la CNDP, garanties contractuelles avec chaque sous-traitant).</p>

<h2>6. Durées de conservation</h2>
<table>
<thead><tr><th>Données</th><th>Durée</th></tr></thead>
<tbody>
<tr><td>Compte</td><td>Tant que le compte est actif. Sans connexion pendant 24 mois, vous êtes prévenu(e) par e-mail ; sans reconnexion dans les 30 jours, les données d’identification du compte sont anonymisées</td></tr>
<tr><td>Compte supprimé à votre demande</td><td>Données d’identification effacées immédiatement ; annonces archivées sans coordonnées, leurs photos effacées ; seules restent les pièces que la loi impose de garder (factures, preuves de paiement)</td></tr>
<tr><td>Candidatures et CV</td><td>24 mois après la dernière évolution de la candidature, puis effacement</td></tr>
<tr><td>Annonces</td><td>60 jours de publication, renouvelables ; une annonce retirée ou supprimée passe 30 jours en corbeille avant effacement définitif</td></tr>
<tr><td>Demandes, messages et dossiers (financement, cession, travaux)</td><td>Durée du traitement de la demande, puis 3 ans à compter du dernier échange, sauf relation contractuelle en cours</td></tr>
<tr><td>Commandes, factures et preuves de paiement</td><td>10 ans (obligations comptables)</td></tr>
<tr><td>Journal des actions sensibles</td><td>5 ans</td></tr>
<tr><td>Journal des e-mails envoyés</td><td>12 mois</td></tr>
<tr><td>Sessions et appareils de confiance</td><td>Session : 30 jours sans activité ; appareil de confiance : 180 jours ; codes de vérification : 10 minutes</td></tr>
<tr><td>Newsletter et alertes</td><td>Jusqu’à votre désinscription (lien dans chaque e-mail) ou la suppression de l’alerte</td></tr>
<tr><td>Sauvegardes chiffrées</td><td>6 mois au plus, par rotation</td></tr>
</tbody>
</table>

<h2>7. Sécurité</h2>
<p>Nous appliquons des mesures techniques et organisationnelles adaptées aux risques : connexion chiffrée (HTTPS), mots de passe et codes stockés sous forme d’empreinte, cookies de session protégés, vérification des nouveaux appareils, double authentification obligatoire pour l’équipe Wisal, contrôle des droits d’accès à chaque ressource, analyse antivirus des documents, stockage privé avec liens de téléchargement temporaires, journalisation des accès sensibles et sauvegardes chiffrées hors du serveur. Aucun système n’étant infaillible, nous vous invitons à choisir un mot de passe robuste et à ne jamais le communiquer. En cas de violation de données susceptible de présenter un risque pour vos droits, nous vous en informerons ainsi que la CNDP dans les conditions prévues par la réglementation.</p>

<h2>8. Vos droits</h2>
<p>Conformément aux articles 7 à 9 de la loi n° 09-08, vous disposez d’un droit d’information, d’accès, de rectification, de suppression et d’opposition pour motifs légitimes, ainsi que du droit de vous opposer sans frais à la prospection. Depuis votre espace, vous pouvez à tout moment modifier votre profil, télécharger une copie de vos données, régler vos notifications et supprimer votre compte. Pour toute autre demande, écrivez à ${MAIL_DONNEES} ; nous pourrons vous demander de justifier de votre identité. Nous répondons dans les délais légaux. Vous pouvez également adresser une réclamation à la CNDP (www.cndp.ma).</p>

<h2>9. Mineurs</h2>
<p>La Plateforme est réservée aux personnes majeures (18 ans révolus). Nous ne collectons pas sciemment de données concernant des mineurs ; un compte ouvert par un mineur sera supprimé.</p>

<h2>10. Modifications</h2>
<p>Cette politique peut évoluer, notamment pour suivre la réglementation ou les services de la Plateforme. La date de mise à jour et le numéro de version figurent en haut de la page. En cas de modification importante, les utilisateurs inscrits sont informés et invités à prendre connaissance de la nouvelle version, dont l’acceptation peut être demandée avant de poursuivre l’utilisation de leur espace.</p>
`,
  },

  // ==================================================================================================== CGU
  {
    slug: 'conditions',
    title: "Conditions générales d'utilisation",
    excerpt: 'Règles d’accès et d’utilisation de la plateforme Wisal.ma : compte, annonces, demandes, modération, responsabilités, litiges.',
    html: `
<p>Les présentes conditions générales d’utilisation (« CGU ») régissent l’accès et l’utilisation de la plateforme Wisal.ma (« la Plateforme ») éditée par ${EDITEUR} (« Wisal »). Version en vigueur : {{cgu.version}}.</p>

<h2>1. Acceptation et preuve</h2>
<p>La création d’un compte, la connexion à un compte créé par l’équipe Wisal, l’envoi d’une demande ou la publication d’un contenu emportent l’acceptation pleine et entière des CGU et de la Politique de confidentialité, matérialisée par l’action de l’utilisateur (bouton de création de compte ou d’acceptation). Conformément à la loi n° 53-05 relative à l’échange électronique de données juridiques et à la loi n° 43-20 relative aux services de confiance pour les transactions électroniques, l’acceptation électronique a la même valeur qu’une signature manuscrite entre les parties ; la date d’acceptation et la version acceptée sont enregistrées et font foi, ainsi que les journaux de la Plateforme, sauf preuve contraire. Les CGU applicables sont celles en vigueur à la date d’utilisation.</p>

<h2>2. Services</h2>
<p>La Plateforme propose notamment : des annonces de locaux, cabinets et plateaux médicaux (Immobilier) ; la cession confidentielle de cabinets (Cession) ; la transmission de demandes de financement à des partenaires (Financement) ; un catalogue d’équipements, la revente d’équipements d’occasion et des demandes de devis (Équipement) ; une boutique de consommables vendus par {{societe.nom}} (Fournitures) ; l’emploi et les candidatures (Emploi, Campus) ; les formations d’organismes partenaires (Formation) ; la mise en relation avec des architectes et entreprises de travaux (Aménagement, Travaux) ; l’annuaire et les bons de travail des laboratoires de prothèse (Laboratoires) ; des actualités et guides (Actualités) ; un espace personnel (demandes, messages, favoris, alertes, crédits). L’accès de base est gratuit ; certains services sont payants et régis par les <a href="/cgv">Conditions générales de vente</a>. Wisal peut faire évoluer, suspendre ou arrêter tout ou partie des services, notamment pour maintenance, sécurité ou évolution de l’offre.</p>

<h2>3. Rôle de Wisal : intermédiaire et hébergeur</h2>
<p>Pour les annonces, profils, offres, formations, avis et autres contenus fournis par les utilisateurs (« Contenus »), Wisal agit en qualité d’intermédiaire technique et d’hébergeur : il met à disposition un espace de publication et de mise en relation, n’est pas l’auteur des Contenus et n’est partie à aucun contrat (location, vente, cession, crédit, recrutement, formation, travaux, prothèse) conclu entre utilisateurs ou avec des partenaires. La modération réalisée par Wisal vise le respect des présentes règles ; elle ne constitue ni une vérification de l’exactitude, de la licéité ou de la qualité des Contenus, des biens ou des prestations, ni une garantie de la solvabilité ou de l’identité des utilisateurs. Il appartient à chacun de vérifier les informations et de prendre les précautions d’usage avant de s’engager.</p>

<h2>4. Compte</h2>
<ul>
<li>La Plateforme est réservée aux personnes majeures et aux personnes morales représentées par une personne habilitée. L’utilisateur fournit des informations exactes, complètes et à jour ; l’adresse e-mail est vérifiée par code.</li>
<li>Le compte est personnel. L’utilisateur est responsable de la confidentialité de ses identifiants et de toute action réalisée depuis son compte ; il signale sans délai toute utilisation non autorisée.</li>
<li>Wisal peut demander des justificatifs (inscription à l’Ordre, registre du commerce, mandat) et réserver certaines fonctions aux comptes vérifiés. Une vérification n’est pas une garantie donnée aux autres utilisateurs.</li>
<li>L’utilisateur peut supprimer son compte à tout moment depuis son espace. La suppression est immédiate et définitive, sous réserve des données que la loi impose de conserver.</li>
</ul>

<h2>5. Contenus publiés par les utilisateurs</h2>
<ul>
<li>L’utilisateur garantit être l’auteur de ses Contenus ou détenir les droits nécessaires, être autorisé à proposer le bien, le poste ou la prestation, et que les informations sont exactes, loyales, à jour et conformes aux lois en vigueur, notamment en matière de concurrence, de consommation, de publicité, de santé et de non-discrimination à l’embauche.</li>
<li>Il concède à Wisal une licence d’utilisation gratuite et non exclusive, pour le monde entier et pour la durée de publication augmentée de 12 mois, comprenant le droit de reproduire, représenter, adapter (format, recadrage, traduction, anonymisation) et diffuser ses Contenus sur la Plateforme, dans les e-mails, alertes, réseaux sociaux et supports de promotion de Wisal. Les données agrégées et anonymisées issues de la Plateforme appartiennent à Wisal.</li>
<li>Une annonce est publiée pour 60 jours, renouvelable. Wisal peut fixer des règles de format, de catégorie et de nombre d’annonces, et mettre en avant certains Contenus ; les Contenus mis en avant contre rémunération sont signalés comme tels (« Sponsorisé », « À la une »).</li>
<li>Les avis doivent refléter une expérience réelle ; ils peuvent être réservés aux clients ou participants vérifiés et sont modérés selon les mêmes règles.</li>
</ul>

<h2>6. Contenus et comportements interdits</h2>
<p>Sont notamment interdits : les Contenus faux, trompeurs, fictifs ou en double ; les Contenus illicites, diffamatoires, injurieux, discriminatoires ou contraires aux règles déontologiques des professions de santé ; la publicité pour des produits de santé non autorisés ; la diffusion de données de patients ; les coordonnées insérées dans les textes ou les photos pour contourner la Plateforme ; la reprise de Contenus de tiers sans autorisation ; l’usurpation d’identité ; la collecte des données d’autres utilisateurs ou leur utilisation à d’autres fins que la demande concernée, notamment pour de la prospection non sollicitée ; l’extraction automatisée (robots, aspiration), la revente ou la réutilisation des Contenus et des bases de données de la Plateforme ; le contournement des mesures de sécurité, l’introduction de code malveillant et toute atteinte aux systèmes (articles 607-3 et suivants du Code pénal) ; le contournement des services payants.</p>

<h2>7. Modération, retrait et sanctions</h2>
<ul>
<li>Wisal peut, à tout moment et sans indemnité, refuser, suspendre, modifier pour les rendre conformes (catégorie, mise en forme, retrait de coordonnées) ou retirer un Contenu qui ne respecte pas les CGU, la loi ou les droits de tiers, ou qui fait l’objet d’un signalement fondé. Le motif est indiqué à l’utilisateur, sauf obligation légale ou risque pour la sécurité.</li>
<li>En cas de manquement, Wisal peut adresser un avertissement, limiter certaines fonctions, suspendre le compte ou le fermer définitivement. En cas de manquement grave (fraude, usurpation, contenu manifestement illicite, atteinte à la sécurité, impayé, violation de la confidentialité d’un dossier de cession), la suspension ou la fermeture peut être immédiate et sans préavis. Les sommes versées pour des services dont l’utilisateur a été privé du fait de son manquement restent acquises à Wisal, sans préjudice de dommages et intérêts.</li>
<li>L’utilisateur peut contester une décision en écrivant à ${MAIL} ; sa demande est réexaminée par une autre personne de l’équipe.</li>
</ul>

<h2>8. Demandes, mises en relation et partenaires</h2>
<p>Selon le service, une demande est traitée par un conseiller Wisal, qui vous rappelle ({{contact.horaires}}), ou transmise directement à l’annonceur, au recruteur, à l’organisateur ou au professionnel concerné. Une transmission à un partenaire n’intervient qu’avec votre accord exprès. Les partenaires restent seuls responsables de leurs offres, décisions, prix et prestations.</p>

<h2>9. Cession de cabinets</h2>
<p>L’accès au dossier complet d’un cabinet est subordonné à l’acceptation d’un engagement de confidentialité, dont la version acceptée est enregistrée. Les informations reçues ne peuvent être utilisées que pour étudier la reprise. Toute violation entraîne la fermeture du compte et engage la responsabilité de son auteur. L’accompagnement d’une cession par Wisal fait l’objet d’un contrat distinct.</p>

<h2>10. Financement</h2>
<p>Les simulations sont indicatives et ne constituent ni une offre, ni un accord de crédit. Wisal n’est pas un établissement de crédit et n’accorde aucun financement : avec votre accord, il présente votre demande à des établissements partenaires, qui l’étudient et décident seuls, selon leurs propres conditions. Wisal ne perçoit aucune rémunération du demandeur pour cette transmission et ne garantit pas l’obtention d’un financement.</p>

<h2>11. Emploi, formation, travaux et laboratoires</h2>
<p>Les recruteurs, organismes de formation, architectes, entreprises de travaux et laboratoires sont seuls responsables de leurs offres, de leurs prestations, du respect du Code du travail, des règles professionnelles et des obligations qui s’y attachent ; les CV et coordonnées reçus ne peuvent servir qu’au recrutement ou à la demande concernée. Les praticiens restent seuls responsables des actes et prescriptions adressés aux laboratoires, et ne désignent le patient que par une référence pseudonyme.</p>

<h2>12. Crédits</h2>
<p>Les crédits permettent d’accéder à certaines fonctions (par exemple débloquer un CV). Ils sont attribués à l’inscription, par parrainage, par geste commercial ou achetés en packs (voir les CGV). Ils sont personnels, non cessibles, non convertibles en argent et ne constituent pas un moyen de paiement. Les crédits offerts peuvent être retirés en cas d’abus (comptes multiples, parrainages fictifs). Les crédits disponibles sont perdus en cas de suppression, d’anonymisation ou de fermeture du compte pour manquement.</p>

<h2>13. Disponibilité et responsabilité</h2>
<ul>
<li>Wisal met en œuvre des moyens raisonnables pour assurer l’accès et le bon fonctionnement de la Plateforme, sans obligation de résultat. L’accès peut être interrompu pour maintenance, mise à jour, sécurité ou cas de force majeure, sans indemnité.</li>
<li>Wisal n’est pas responsable : des Contenus publiés par les utilisateurs et des informations fournies par les partenaires ; des transactions, contrats, prestations, offres d’emploi ou décisions de financement conclus ou prises entre utilisateurs ou avec des partenaires ; de l’usage fait par un utilisateur des informations obtenues ; des dommages indirects (perte de chiffre d’affaires, de clientèle, de chance ou de données) ; des liens vers des sites tiers.</li>
<li>À l’égard des utilisateurs agissant à titre professionnel, la responsabilité totale de Wisal, toutes causes confondues, est limitée aux sommes versées par l’utilisateur à Wisal au cours des 12 mois précédant le fait générateur, ou à 1 000 MAD s’il n’a rien versé.</li>
<li>Ces limitations ne s’appliquent pas en cas de faute lourde ou de dol, ni aux droits que les consommateurs tiennent de la loi n° 31-08 édictant des mesures de protection du consommateur, qui ne peuvent être écartés.</li>
<li>L’utilisateur garantit Wisal contre toute réclamation, action ou condamnation de tiers résultant de ses Contenus, de ses transactions ou de la violation des CGU, et l’indemnise des frais raisonnables de défense exposés.</li>
</ul>

<h2>14. Données personnelles</h2>
<p>Les traitements de données sont décrits dans la <a href="/confidentialite">Politique de confidentialité</a>. Chaque utilisateur qui reçoit des données d’un autre utilisateur (candidat, demandeur, repreneur) en devient responsable et s’engage à les traiter conformément à la loi n° 09-08.</p>

<h2>15. Modification des CGU</h2>
<p>Wisal peut modifier les CGU pour tenir compte de l’évolution des services, de la réglementation ou de la jurisprudence. La version en vigueur, sa date et son numéro figurent sur cette page. Toute modification importante est notifiée aux utilisateurs inscrits et son acceptation est demandée à la prochaine connexion à l’espace personnel ; à défaut d’acceptation, l’utilisateur peut supprimer son compte. Une correction de forme ne demande pas de nouvelle acceptation.</p>

<h2>16. Dispositions générales</h2>
<p>Si une clause est déclarée nulle, les autres demeurent applicables. Le fait pour Wisal de ne pas se prévaloir d’un manquement ne vaut pas renonciation. Wisal peut céder le contrat à toute société qui reprendrait l’exploitation de la Plateforme, en informant les utilisateurs. En cas de différence entre la version française et la version arabe des présentes, la version française prévaut.</p>

<h2>17. Droit applicable et litiges</h2>
<p>Les CGU sont régies par le droit marocain. Avant toute action, l’utilisateur adresse une réclamation écrite à ${MAIL} ; Wisal y répond dans un délai de 15 jours. À défaut de solution amiable dans les 30 jours suivant la réclamation, les parties peuvent recourir à une médiation conventionnelle conformément à la loi n° 95-17 relative à l’arbitrage et à la médiation conventionnelle. À défaut d’accord, tout litige avec un utilisateur agissant à titre professionnel est soumis à la compétence exclusive des tribunaux de Meknès, y compris en cas de pluralité de défendeurs ou d’appel en garantie. Le consommateur conserve le droit de saisir la juridiction compétente selon la loi n° 31-08, notamment celle de son domicile ; la médiation est pour lui facultative.</p>
`,
  },

  // ==================================================================================================== Cookies
  {
    slug: 'cookies',
    title: 'Politique cookies',
    excerpt: 'Les cookies et traceurs utilisés par Wisal.ma, leur rôle, leur durée et vos choix.',
    html: `
<h2>1. Qu’est-ce qu’un cookie ?</h2>
<p>Un cookie (ou traceur) est un petit fichier ou une information déposée ou lue sur votre appareil lors de la consultation d’un site, par exemple pour rester connecté ou sécuriser un formulaire. Le stockage local du navigateur fonctionne de façon comparable.</p>

<h2>2. Cookies strictement nécessaires</h2>
<p>Ces cookies, déposés par Wisal uniquement, sont indispensables au fonctionnement et à la sécurité de la Plateforme. Ils ne servent ni au suivi publicitaire ni au profilage et ne requièrent pas votre consentement.</p>
<table>
<thead><tr><th>Nom</th><th>Rôle</th><th>Durée</th></tr></thead>
<tbody>
<tr><td>wisal_at</td><td>Garder votre session ouverte (jeton d’accès)</td><td>15 minutes</td></tr>
<tr><td>wisal_rt</td><td>Renouveler votre session sans redemander votre mot de passe</td><td>30 jours</td></tr>
<tr><td>wisal_csrf</td><td>Protéger les formulaires contre les requêtes frauduleuses</td><td>30 jours</td></tr>
<tr><td>wisal_dev</td><td>Reconnaître un appareil de confiance pour éviter un code à chaque connexion</td><td>180 jours</td></tr>
<tr><td>wisal_lc</td><td>Mémoriser l’étape de connexion en cours (saisie du code)</td><td>10 minutes</td></tr>
</tbody>
</table>
<p>Le stockage local du navigateur conserve aussi, sans donnée personnelle sensible, votre panier de fournitures, le comparateur d’équipements, un brouillon d’annonce en cours et un indicateur de session. Vous pouvez les effacer à tout moment depuis les réglages de votre navigateur.</p>

<h2>3. Mesure d’audience</h2>
<p>Wisal mesure la fréquentation et l’usage de la Plateforme (pages consultées, demandes envoyées) pour l’améliorer. Cette mesure est réalisée sous forme de statistiques agrégées, sans publicité ciblée ni croisement avec d’autres traitements. Lorsqu’elle ne dépose aucun cookie et n’utilise pas d’identifiant persistant, elle ne requiert pas de consentement. Si un outil de mesure ou un pixel publicitaire déposant des traceurs soumis à consentement est ajouté, il ne sera activé qu’après votre accord, recueilli par un bandeau vous permettant d’accepter ou de refuser aussi simplement, et de revenir sur votre choix à tout moment.</p>
<p>La fréquentation de la Plateforme est mesurée par un outil hébergé par Wisal, <strong>sans aucun cookie</strong> (voir la <a href="/confidentialite">Politique de confidentialité</a>, « Mesure d’audience »). Si vous refusez cette mesure, ce choix est gardé dans le stockage local de votre navigateur (« wisal-stats-off ») ; il ne sert qu’à respecter votre refus.</p>

<h2>4. Services tiers</h2>
<ul>
<li><strong>Connexion avec Google</strong> : si vous utilisez « Continuer avec Google », Google peut déposer ses propres cookies sur son domaine, selon sa politique de confidentialité.</li>
<li><strong>Cartes</strong> : les cartes Google Maps sont chargées depuis les serveurs de Google, qui reçoit votre adresse IP et peut utiliser ses propres traceurs ; la carte de secours est servie par le serveur de la Plateforme, sans cookie.</li>
<li><strong>Paiement</strong> : la page de paiement du Centre monétique interbancaire (CMI) peut déposer des cookies nécessaires à la sécurité de la transaction.</li>
<li><strong>Vidéos</strong> : les vidéos intégrées depuis YouTube le sont en mode « confidentialité renforcée » (youtube-nocookie.com) ou depuis Vimeo ; ces services peuvent déposer des traceurs lorsque vous lancez la lecture.</li>
<li><strong>WhatsApp</strong> : le bouton WhatsApp est un simple lien ; aucun script ni cookie de WhatsApp n’est chargé tant que vous ne cliquez pas.</li>
</ul>

<h2>5. Gérer vos choix</h2>
<p>Vous pouvez supprimer ou bloquer les cookies depuis les réglages de votre navigateur. Le blocage des cookies strictement nécessaires empêche la connexion à votre compte et certaines fonctions. Pour toute question : <a href="mailto:{{contact.email_donnees}}">{{contact.email_donnees}}</a>.</p>
`,
  },

  // ==================================================================================================== CGV
  {
    slug: 'cgv',
    title: 'Conditions générales de vente',
    excerpt: 'Conditions des produits et services payants de Wisal.ma : commande, prix, paiement, livraison, rétractation, remboursement, réclamations.',
    html: `
<p>Les présentes conditions générales de vente (« CGV ») s’appliquent à toute commande de produits ou services payants passée sur la plateforme Wisal.ma auprès de ${EDITEUR} (« le Vendeur »), par un client professionnel ou consommateur (« le Client »). Elles complètent les <a href="/conditions">Conditions générales d’utilisation</a>. Passer commande vaut acceptation des CGV en vigueur à la date de la commande.</p>

<h2>1. Produits et services</h2>
<ul>
<li><strong>Fournitures</strong> : consommables et petits équipements dentaires vendus et livrés par le Vendeur. Les produits sont destinés à un usage professionnel ; certains dispositifs médicaux ne peuvent être utilisés que par un professionnel de santé, ce que le Client garantit être lorsque c’est requis.</li>
<li><strong>Packs de crédits</strong> : crédits utilisables sur la Plateforme (par exemple pour débloquer des CV).</li>
<li><strong>Mise en avant « À la une »</strong> : affichage prioritaire d’une annonce en ligne pendant la durée choisie, signalée comme sponsorisée.</li>
<li><strong>Formations</strong> : inscription payante aux formations publiées par des organismes partenaires ; l’organisme est seul responsable du contenu pédagogique et de la tenue de la formation.</li>
<li><strong>Publicité et accompagnement</strong> (emplacements publicitaires, accompagnement de cession) : sur devis et contrat particulier, qui prévaut sur les CGV.</li>
</ul>
<p>Les caractéristiques essentielles figurent sur chaque fiche. Les photos sont illustratives ; seules les caractéristiques écrites engagent le Vendeur.</p>

<h2>2. Commande</h2>
<p>La commande est passée en ligne (panier, choix d’un pack, d’une formule ou d’une session), ou auprès de l’équipe Wisal par téléphone, WhatsApp ou e-mail. Avant de valider, le Client vérifie le détail de sa commande et son prix total, et peut corriger ses erreurs. La validation de la commande puis la confirmation affichée et envoyée par e-mail forment le contrat, conformément à la loi n° 53-05. Le Vendeur peut refuser ou annuler une commande en cas de litige antérieur, de demande anormale, de suspicion de fraude ou d’indisponibilité ; dans ce dernier cas, toute somme versée est remboursée.</p>

<h2>3. Prix</h2>
<p>Les prix sont indiqués en dirhams marocains (MAD), toutes taxes comprises (TVA au taux en vigueur, détaillée sur les devis et reçus), hors frais de livraison qui sont indiqués avant la validation de la commande. Le prix applicable est celui affiché au moment de la commande. Le Vendeur peut modifier ses prix à tout moment pour l’avenir. En cas d’erreur matérielle manifeste de prix, le Vendeur peut annuler la commande et rembourser le Client.</p>

<h2>4. Paiement</h2>
<ul>
<li><strong>Carte bancaire</strong> : sur la page sécurisée du Centre monétique interbancaire (CMI). Le Vendeur n’a jamais accès aux données de la carte. Le service commence ou la commande est préparée après l’accord de la banque.</li>
<li><strong>Paiement à la livraison</strong> (Fournitures, selon la ville) : en espèces ou par chèque, à la remise du colis.</li>
<li><strong>Virement bancaire</strong> : les coordonnées bancaires du Vendeur sont communiquées <strong>uniquement sur demande</strong>, par e-mail à ${MAIL} ou par téléphone / WhatsApp au ${TEL}. Le service est fourni ou les crédits ajoutés dès réception des fonds. Wisal ne vous demandera jamais de virer de l’argent sur un compte au nom d’une autre personne que {{societe.nom}} : en cas de doute, appelez-nous avant tout paiement.</li>
</ul>
<p>Une facture ou un reçu est disponible pour chaque paiement. Tout retard de paiement d’un Client professionnel entraîne de plein droit la suspension des services concernés et, après mise en demeure, des pénalités de retard au taux prévu par la réglementation en vigueur (loi n° 69-21 relative aux délais de paiement).</p>

<h2>5. Livraison (Fournitures)</h2>
<ul>
<li>Livraison au Maroc, dans les villes proposées lors de la commande, à l’adresse indiquée par le Client. Les délais annoncés sont indicatifs ; un retard ne peut donner lieu à annulation qu’au-delà de 15 jours après la date annoncée, sans indemnité supplémentaire.</li>
<li>Le Client vérifie l’état du colis en présence du livreur. Toute anomalie (colis endommagé, produit manquant ou non conforme) est signalée par écrit dans les 48 heures suivant la réception, avec photos, à ${MAIL}. Passé ce délai, les produits sont réputés conformes en apparence.</li>
<li>Les risques sont transférés au Client à la remise du colis. Le Vendeur reste propriétaire des produits jusqu’au paiement complet du prix. Un colis refusé ou non retiré sans motif légitime peut entraîner la suspension du paiement à la livraison pour les commandes suivantes et la facturation des frais de retour.</li>
</ul>

<h2>6. Exécution des services numériques</h2>
<ul>
<li>Les crédits sont disponibles dès leur attribution et visibles, avec leur historique, dans l’espace « Crédits ». Chaque utilisation débite le nombre indiqué ; un même CV n’est débité qu’une fois.</li>
<li>La mise en avant « À la une » démarre à l’accord de la banque ou à la fin d’une période déjà achetée pour la même annonce. Elle s’arrête si l’annonce est retirée, expirée ou suspendue pour manquement, sans remboursement de la période restante dans ce dernier cas.</li>
<li>Formations : la place est réservée pendant le paiement et confirmée à l’accord de la banque.</li>
</ul>

<h2>7. Droit de rétractation (consommateurs)</h2>
<p>Le Client consommateur dispose d’un délai de 7 jours francs, à compter de la réception des produits ou de la conclusion du contrat de service, pour exercer son droit de rétractation conformément à la loi n° 31-08, sans avoir à justifier de motif, en écrivant à ${MAIL}. Les produits sont retournés complets, dans leur emballage d’origine intact, aux frais du Client ; le remboursement intervient dans un délai de 15 jours suivant l’exercice du droit (et, pour les produits, leur retour). Conformément à la loi, le droit de rétractation ne peut pas être exercé pour :</p>
<ul>
<li>les services dont l’exécution a commencé, avec l’accord du Client, avant la fin du délai de rétractation : en achetant des crédits, une mise en avant ou une inscription à une formation commençant pendant ce délai, le Client demande l’exécution immédiate et reconnaît perdre son droit de rétractation pour la partie exécutée (crédits utilisés, jours de mise en avant écoulés) ;</li>
<li>les produits descellés après livraison qui ne peuvent être renvoyés pour des raisons d’hygiène ou de protection de la santé (produits stériles, à usage unique, d’hygiène) ;</li>
<li>les produits périssables ou susceptibles de se détériorer rapidement, et les produits confectionnés selon les spécifications du Client.</li>
</ul>
<p>Le droit de rétractation ne s’applique pas aux Clients agissant à titre professionnel.</p>

<h2>8. Annulation et remboursement</h2>
<ul>
<li><strong>Fournitures</strong> : le Client peut annuler une commande tant qu’elle n’est pas expédiée, depuis son suivi de commande ; toute somme versée est remboursée.</li>
<li><strong>Crédits</strong> : les crédits achetés et non utilisés sont remboursables pendant 14 jours après l’achat sur simple demande ; ensuite, ils ne sont ni repris ni remboursés, sauf manquement du Vendeur.</li>
<li><strong>Formations</strong> : annulation par le participant au moins 7 jours avant le début de la session : remboursement intégral ; ensuite, aucun remboursement, mais le participant peut se faire remplacer par une autre personne en prévenant l’équipe. Session annulée ou reportée par l’organisateur : remboursement intégral, ou report si le participant l’accepte.</li>
<li>Les remboursements sont effectués par le même moyen de paiement (recrédit de la carte) ou par virement, dans un délai de 15 jours.</li>
</ul>

<h2>9. Garanties</h2>
<p>Les produits bénéficient de la garantie légale des défauts de la chose vendue (articles 549 et suivants du Dahir des obligations et contrats) et, le cas échéant, de la garantie commerciale du fabricant, dont les conditions figurent sur la fiche ou la notice. Sont exclus les défauts résultant d’une mauvaise utilisation, d’un stockage inadapté ou du non-respect de la notice. Vis-à-vis d’un Client professionnel, la responsabilité du Vendeur est limitée au remplacement ou au remboursement du produit défectueux.</p>

<h2>10. Réclamations et service client</h2>
<p>Le service client répond {{contact.horaires}} au ${TEL} (téléphone et WhatsApp) et par e-mail à ${MAIL}. Toute réclamation reçoit une réponse dans un délai de 7 jours ouvrables.</p>

<h2>11. Force majeure</h2>
<p>Le Vendeur n’est pas responsable de l’inexécution due à un cas de force majeure au sens de l’article 269 du Dahir des obligations et contrats (notamment intempéries, grève des transporteurs, panne générale des réseaux, décision administrative).</p>

<h2>12. Données personnelles</h2>
<p>Les données nécessaires à la commande sont traitées conformément à la <a href="/confidentialite">Politique de confidentialité</a>.</p>

<h2>13. Droit applicable et litiges</h2>
<p>Les CGV sont régies par le droit marocain. Les réclamations, la médiation et la juridiction compétente suivent l’article « Droit applicable et litiges » des CGU : réclamation écrite préalable, médiation conventionnelle possible (loi n° 95-17), compétence exclusive des tribunaux de Meknès pour les Clients professionnels ; le consommateur peut saisir la juridiction compétente selon la loi n° 31-08, notamment celle de son domicile. En cas de différence entre la version française et la version arabe, la version française prévaut.</p>
`,
  },
];
