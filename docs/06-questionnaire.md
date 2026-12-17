# Wisal — Questionnaire d’alignement (toutes phases)

Dec 17, 2026 @Marouane

## Mode d’emploi

Ce questionnaire contient 120 questions, classées par thème. Pour chacune, j’ai indiqué **ma recommandation**, tirée du benchmark des meilleures plateformes (`docs/05-benchmark-phase1.md` sur GitHub).

- **Si la recommandation te va :** laisse la colonne « Ta réponse » vide, ou écris « OK ». Une case vide vaut accord.
- **Sinon :** écris ta réponse dans la colonne, ou laisse un commentaire sur la ligne.
- Les sections A à K concernent la phase 1 et le socle ; la section L concerne les phases 2 et 3.

Une fois tes réponses données, je reporte les décisions dans le journal des décisions et sur GitHub.

## A. Comptes, rôles et inscription

| # | Question | Ma recommandation | Ta réponse |
| --- | --- | --- | --- |
| A1 | Quels types de comptes en phase 1 ? | Praticien / cabinet, agence immobilière, propriétaire, repreneur ; côté admin : équipe Wisal | si c’est que tu vois chez la concurrence go sinon ajoute d’autres types de user  et pour les autorisationsdis moi ce que t’en penses de : <https://openfga.dev/> |
| A2 | Peut-on consulter les annonces sans compte ? | Oui ; compte demandé seulement pour contacter, sauvegarder ou publier |  |
| A3 | Connexion par mot de passe, par code email, ou les deux ? | Email + mot de passe, avec code OTP par email à l’inscription et à chaque nouvel appareil |  |
| A4 | Connexion Google ? | Oui pour les praticiens (comme allmedicaldental), pas pour l’admin |  |
| A5 | Vérifie-t-on qu’un praticien est vraiment dentiste ? | Oui, badge « vérifié » après contrôle du numéro d’inscription à l’Ordre ou d’un justificatif, par l’équipe Wisal |  |
| A6 | Vérifie-t-on les agences immobilières ? | Oui : registre du commerce et contact vérifiés avant publication | regarde ce quie st pratiquer chez les leader pour ne pas bloquer on peut ajoter un partie verification avec l’equipe wissal avec 2 boutons aprouver ou decliner tu med iras ce que t’en penses&#32; |
| A7 | Un compte peut-il gérer plusieurs cabinets ? | Oui (groupes, centres dentaires) ; un cabinet peut avoir plusieurs membres |  |
| A8 | Quelles infos au profil cabinet, dès l’inscription ? | Minimum : nom, ville, téléphone, email ; le reste (fauteuils, spécialités, projets) demandé au fil des demandes |  |
| A9 | Numéro de téléphone obligatoire ? | Oui, au format marocain, vérifié plus tard par WhatsApp |  |
| A10 | Suppression de compte en libre-service ? | Oui, avec export des données, comme l’exige la protection des données |  |
| A11 | Combien de crédits offerts à l’inscription ? | À définir par le client ; je propose 3 | on peut aller sur 5&#32; |
| A12 | Combien de crédits par parrainage ? | 2 pour le parrain et 1 pour le filleul, à l’inscription vérifiée du filleul | on peut aller 3 : 2&#32; |

## B. Immo

| # | Question | Ma recommandation | Ta réponse |
| --- | --- | --- | --- |
| B1 | Types de transaction ? | Location, vente, cession de droit au bail (« pas-de-porte ») | regarde les meilleures&#32; |
| B2 | Types de biens ? | Local nu, plateau médical, cabinet déjà équipé, local dans un centre médical, colocation de cabinet (fauteuil à partager) |  |
| B3 | Seulement des biens pour le dentaire, ou tout le médical ? | Dentaire d’abord, avec le champ « adapté à un cabinet dentaire » ; ouverture au médical plus tard |  |
| B4 | Villes couvertes au lancement ? | Tout le Maroc, avec mise en avant de Casablanca, Rabat, Marrakech, Tanger, Fès, Agadir |  |
| B5 | Champs métier obligatoires ? | Surface, étage, ascenseur, nombre de salles possibles, arrivées d’eau et évacuations, puissance électrique, parking | &#32;good tu peux regarde rles meilerus aussi&#32; |
| B6 | Annonces gratuites pour tous ? | Gratuites pour les praticiens et propriétaires ; agences gratuites au lancement, abonnement ensuite | &#32;tu peux ajouter  la main à l’aquipe wissal de garde gratuit ou de passer en payant&#32; |
| B7 | Nombre maximum de photos par annonce ? | 20 photos + 1 plan + 1 vidéo (lien) |  |
| B8 | Afficher l’adresse exacte ? | Non par défaut : quartier et zone sur la carte ; adresse révélée après prise de contact |  |
| B9 | Le contact passe-t-il par Wisal ou directement à l’annonceur ? | Toujours par un formulaire Wisal (lead tracé) ; le téléphone de l’annonceur visible après connexion | laisse ce choix à l’equipe wissal aussi sinon par defaut en contact avec wissal&#32; |
| B10 | Durée de vie d’une annonce ? | 60 jours, renouvelable en un clic ; relance par email avant expiration |  |
| B11 | Mise en avant payante (annonce « à la une ») ? | Prévue techniquement, activée par l’admin au lancement (sans paiement en ligne) | oui prévue techniquement avec la possibilité de choisir les comptes à passer en payaent et avec un paiement en ligne&#32; |
| B12 | Publier un baromètre des prix au m² par ville ? | Oui, dès qu’il y a assez d’annonces ; très fort pour le SEO et le GEO | &#32;tu peux reprendre aussi qlqs chose deja existante ensuite develloper le notre&#32; |

## C. Transfer

| # | Question | Ma recommandation | Ta réponse |
| --- | --- | --- | --- |
| C1 | Types de cession ? | Cession totale, cession progressive, collaboration en vue de cession, association (entrée au capital) |  |
| C2 | Annonce anonyme par défaut ? | Oui (modèle BizBuySell) : ville et fourchettes seulement, jamais le nom ni l’adresse |  |
| C3 | Qui valide chaque repreneur avant l’envoi du dossier ? | L’équipe Wisal pré-qualifie, puis le cédant valide |  |
| C4 | Accord de confidentialité (NDA) : texte fourni par qui ? | Rédigé et validé par un avocat marocain ; accepté en ligne, horodaté | tu peux le rédiger toi meme avec des skills sur github&#32; |
| C5 | Données demandées au cédant ? | Chiffre d’affaires (fourchette), bénéfice, nombre de fauteuils, équipement, équipe, ancienneté, bail ou murs, motif, calendrier |  |
| C6 | Proposer une estimation de valeur ? | Oui, une fourchette indicative via un questionnaire, avec la mention « à confirmer par un expert » |  |
| C7 | Modèle de rémunération de Wisal ? | Forfait d’accompagnement + commission au succès ; annonce simple gratuite | propose differetne formule et laisse à lequipe wissal la formule qui vont choisir et rend le systeme selnble au chnagemet pour qu’il s’applique automatisuement des q”un choix est fait&#32; |
| C8 | Partenaires d’accompagnement (experts-comptables, avocats, notaires) ? | Oui, annuaire de partenaires recommandés par l’équipe Wisal |  |
| C9 | Les repreneurs peuvent-ils publier une « recherche de cabinet » ? | Oui (annonce inversée : ville, budget, type) ; très utile pour les cédants |  |
| C10 | Étapes suivies dans l’espace cédant et repreneur ? | Intérêt, NDA, dossier, visite, offre, accord, actes, clôture |  |
| C11 | Partage de documents (bilans, inventaire) ? | Data room sécurisée : accès par repreneur validé, liens temporaires, journal des consultations | &#32;aussi  par email avec l’equipe wissal comme intermediaire ou ce lui qui lh’abilité&#32; |
| C12 | Lien automatique avec Finance ? | Oui : « Financer cette reprise » prérempli avec le prix et l’apport | &#32;yes directement vers l’equipe wissal&#32; |

## D. Finance

| # | Question | Ma recommandation | Ta réponse |
| --- | --- | --- | --- |
| D1 | Objets financés ? | Local (achat), reprise de cabinet, équipement, travaux, trésorerie d’installation |  |
| D2 | Types de financement ? | Crédit bancaire et leasing (crédit-bail) pour l’équipement |  |
| D3 | Afficher les noms des banques partenaires sur le site ? | Oui, en logos « ils nous font confiance » si elles l’acceptent ; pas de classement entre elles |  |
| D4 | Afficher des taux indicatifs ? | Une fourchette générique saisie dans l’admin, avec la mention « indicatif » ; jamais un taux présenté comme une offre |  |
| D5 | Simulateur : quelles sorties ? | Mensualité, coût total, tableau d’amortissement, capacité d’emprunt approximative |  |
| D6 | Pièces demandées en ligne ? | Liste claire selon le statut (bilans, relevés, devis, compromis) ; téléversement facultatif au premier contact |  |
| D7 | Délai de rappel promis au praticien ? | « Un conseiller vous rappelle sous 24 h ouvrées », suivi par un SLA dans le CRM |  |
| D8 | Wisal est-il rémunéré par les banques ? | À confirmer par le client (commission d’apport) ; impact sur les mentions légales | à ne pas communiquer laisse le soin à l’equipe de wissal de concevoir une offre car mon cleint est aussi vendru demateriel&#32; |
| D9 | Le cadre réglementaire (intermédiation, Bank Al-Maghrib) est-il vérifié ? | À faire vérifier par le client avant le lancement ; je prévois les mentions et le consentement | intermediaire uniquemtn saud pour l’acaht des equipeement le cleint peut vendre directement vu qu’il la deja le stock&#32; |
| D10 | Le praticien choisit-il les banques destinataires ? | Non au lancement : l’équipe Wisal choisit les partenaires adaptés ; consentement global au partage avec « nos partenaires financiers », listés |  |

## E. Equip

| # | Question | Ma recommandation | Ta réponse |
| --- | --- | --- | --- |
| E1 | Catégories au lancement ? | Fauteuils, radiologie, stérilisation, aspiration et compresseurs, numérique (CFAO, scanners), instruments rotatifs, mobilier | &#32;laiss ele choix aussi  à l’asuipe d’ajoter plus de catagorie set sosu categories |
| E2 | Afficher les prix ? | Au choix par produit : prix affiché, « à partir de », ou « sur devis » | avec la possibilité de rajouter des coefficient qui s’applique automatiquement la possibilité aussi d’avoir une template exel ou csv pour updater les prix pour ajouter des produits au lieu de le faire un par un&#32; |
| E3 | Produits d’occasion et reconditionnés ? | Oui, avec un champ état (neuf, démonstration, reconditionné, occasion) et la garantie associée |  |
| E4 | Un praticien peut-il revendre son matériel ? | Pas en phase 1 (risques de qualité) ; possible plus tard avec modération | &#32;si la qualita verifie par lequipe wisal oui on peut avec un tag vérifie ave l’quipe&#32; |
| E5 | Demande de devis « jusqu’à 3 fournisseurs » ? | Oui (modèle MedicalSearch), via l’équipe Wisal |  |
| E6 | Fournisseurs nommés sur les fiches produit ? | Non au lancement : la marque du produit oui, le fournisseur non ; l’équipe Wisal transmet |  |
| E7 | Actions sur une fiche produit ? | Demander un devis, réserver une démo ou une visite de showroom, être rappelé |  |
| E8 | Comparateur de produits ? | Oui, 2 à 4 produits de la même catégorie, avec option « afficher seulement les différences » |  |
| E9 | Services proposés avec l’équipement ? | Installation, formation, maintenance, extension de garantie, financement |  |
| E10 | Avis clients sur les produits ? | Plus tard, quand il y aura de vrais achats à vérifier ; pas de faux avis de démonstration |  |
| E11 | Import de catalogue en masse ? | Oui, import CSV/Excel dans l’admin, pour aller vite avec les fournisseurs |  |
| E12 | Lien avec le catalogue d’All Medical Dental ? | À trancher : si All Medical Dental est partenaire, import automatique possible plus tard | prevoit techniquement avec un bouton affichier ou non par default non saus undication contraire avec un bouton oui et dans ce cas là on doit faire le lien&#32; |

## F. CRM, leads et alertes

| # | Question | Ma recommandation | Ta réponse |
| --- | --- | --- | --- |
| F1 | Combien de personnes dans l’équipe Wisal au lancement ? | À préciser ; le CRM gère de 1 à plusieurs dizaines d’utilisateurs |  |
| F2 | Attribution des leads ? | Automatique par rubrique et par ville, avec répartition équitable (tour de rôle) et file commune en repli |  |
| F3 | Objectifs de délai (SLA) ? | Premier contact : 1 h ouvrée pour Finance et Transfer, 4 h pour Immo et Equip ; escalade au responsable si dépassé |  |
| F4 | Horaires ouvrés pour les SLA ? | Lundi-vendredi 9 h-18 h, samedi matin, heure du Maroc ; jours fériés marocains exclus |  |
| F5 | Étapes du pipeline ? | Nouveau, Contacté, Qualifié, Transmis au partenaire, Devis/Offre, Gagné, Perdu (avec motif obligatoire) |  |
| F6 | Motifs de perte à proposer ? | Injoignable, pas sérieux, budget, déjà traité ailleurs, hors zone, doublon, autre | laisse la main pour le reste aussi  à l’equipe de rajouter leur spropores statu mais ajote ce que tu recommane et done les la amin de defeinr l’impact de chaque qualificaiton&#32; |
| F7 | Séquence de relance par défaut ? | Appel J0, WhatsApp/email J+1, appel J+3, email J+7, clôture J+14 si aucune réponse |  |
| F8 | Accusé de réception automatique au praticien ? | Oui, email immédiat avec récapitulatif et délai de rappel promis |  |
| F9 | Le praticien suit-il l’avancement de sa demande ? | Oui, dans son espace : reçue, en cours, transmise, répondue |  |
| F10 | Comment transmet-on un lead à un partenaire ? | Email récapitulatif propre (PDF joint) envoyé depuis le CRM, avec suivi d’ouverture |  |
| F11 | Facturation des partenaires suivie dans le CRM ? | Oui, statut « facturé » et export mensuel par partenaire ; la facturation elle-même reste dans l’outil comptable du client | comme un vrai CRM sans erreur&#32; |
| F12 | Indicateurs prioritaires du tableau de bord ? | Leads par rubrique et par source, délai moyen de premier contact, taux de SLA respecté, conversion, leads par partenaire |  |

## G. Admin, CMS et contenus

| # | Question | Ma recommandation | Ta réponse |
| --- | --- | --- | --- |
| G1 | Que peut modifier le client dans le CMS ? | Tout : pages et sections de l’accueil, menus, blog, guides, FAQ, pages ville, textes légaux, emails automatiques, bandeaux |  |
| G2 | Construction de pages par blocs (« page builder ») ? | Oui, une bibliothèque de blocs prédéfinis (hero, chiffres, témoignages, FAQ, grille de cartes) que le client assemble ; pas de mise en page libre qui casse le design |  |
| G3 | Brouillon, aperçu et publication programmée ? | Oui pour toutes les pages et articles |  |
| G4 | Historique des modifications et retour arrière ? | Oui, versions des 30 dernières modifications par page |  |
| G5 | Champs SEO éditables par page ? | Titre, description, image de partage, URL, indexation oui/non |  |
| G6 | Combien de contenus rédigés par moi au lancement ? | 4 guides (un par rubrique), 1 baromètre, 1 FAQ par rubrique, 6 articles de blog |  |
| G7 | Rôles dans l’admin ? | Super-admin, responsable commercial, commercial, modérateur, rédacteur ; droits par page | check ca pour le sniveaux : <https://github.com/openfga/openfga> |
| G8 | Journal d’audit (qui a fait quoi) ? | Oui, pour toutes les actions sensibles (leads, modération, crédits, contenus) |  |

## H. Design et marque

| # | Question | Ma recommandation | Ta réponse |
| --- | --- | --- | --- |
| H1 | Nom définitif : Wisal ? | Oui ; vérifier le dépôt de marque (OMPIC) et les noms de domaine avant de finaliser le logo |  |
| H2 | Écriture du nom ? | « Wisal » en latin ; version arabe « وصال » prévue dans le logo pour plus tard |  |
| H3 | Ton des textes ? | Vouvoiement, professionnel et direct, phrases courtes, zéro jargon marketing |  |
| H4 | Couleurs à éviter ou à garder ? | Aucune contrainte connue ; les 2 à 3 pistes en proposeront |  |
| H5 | Typographie ? | Une police lisible qui gère aussi l’arabe pour plus tard (ex. famille IBM Plex Sans + Plex Arabic) |  |
| H6 | Mode sombre ? | Pas au lancement ; le design system le permettra plus tard | pas de mode sombre&#32; |
| H7 | Photos : que montrer ? | Vrais cabinets marocains, locaux réels, équipements en situation ; jamais de photos génériques de sourires blancs |  |
| H8 | Qui valide la piste graphique ? | Le client, sur présentation des 2 à 3 pistes appliquées à de vrais écrans |  |

## I. SEO, GEO et acquisition

| # | Question | Ma recommandation | Ta réponse |
| --- | --- | --- | --- |
| I1 | Structure des URL ? | Courtes, en français, sans accents : /immo/casablanca/local-cabinet-dentaire, /transfer/rabat, /guides/… |  |
| I2 | Seuil pour publier une page ville + rubrique ? | 5 annonces actives minimum ; sinon page non indexée (noindex) mais visible |  |
| I3 | Fiche Google Business Profile pour Wisal ? | Oui, dès qu’une adresse officielle existe |  |
| I4 | Outil de mesure d’audience ? | Plausible ou Umami (sans cookies, pas de bandeau intrusif) ; Google Search Console obligatoire |  |
| I5 | Publicité payante au lancement (Google, Meta, LinkedIn) ? | Petit budget test Google + Meta ciblé dentistes ; pixels installés seulement avec consentement | oui prepare tout pour ca&#32; |
| I6 | Réseaux sociaux prioritaires ? | Instagram et LinkedIn ; Facebook pour les groupes de dentistes marocains |  |
| I7 | Newsletter ? | Oui, mensuelle : nouvelles annonces, baromètre, guides ; inscription double opt-in |  |
| I8 | Partenariats d’audience (Ordre, associations, facultés de médecine dentaire) ? | À activer par le client ; je prévois des pages partenaires et des liens de suivi (UTM) |  |
| I9 | Suivi de la source de chaque lead ? | Oui : UTM, page d’arrivée et référent enregistrés sur chaque lead |  |
| I10 | Contenu pour les IA (GEO) : FAQ structurées et chiffres sourcés ? | Oui : chaque guide a une FAQ en JSON-LD, des chiffres datés et une page « À propos » claire |  |

## J. Juridique, sécurité et conformité

| # | Question | Ma recommandation | Ta réponse |
| --- | --- | --- | --- |
| J1 | Raison sociale et adresse pour les mentions légales ? | À fournir par le client (société éditrice, RC, ICE, siège) |  |
| J2 | Déclaration à la CNDP (loi 09-08) ? | Obligatoire avant le lancement ; je prépare le registre des traitements, le client dépose | deja fait&#32; |
| J3 | Hébergement des données : Maroc ou étranger ? | VPS en Europe (latence et prix) avec mention du transfert, ou au Maroc si la CNDP l’exige ; à valider par le client | peu importe  on va passer par OVh ou un hebregur que tu recommandes&#32; |
| J4 | CGU, CGV et politique de confidentialité ? | Je rédige une première version ; relecture par un avocat marocain obligatoire |  |
| J5 | Durée de conservation des leads et comptes inactifs ? | Leads : 3 ans après le dernier contact ; comptes inactifs : relance à 2 ans puis anonymisation |  |
| J6 | Double authentification pour l’admin ? | Obligatoire (application TOTP) pour tous les comptes admin |  |
| J7 | Sauvegardes ? | Base quotidienne chiffrée, conservée 30 jours, copie hors du VPS ; test de restauration mensuel |  |
| J8 | Signalement d’annonce frauduleuse ? | Bouton « Signaler » sur chaque annonce, file de modération dans l’admin |  |
| J9 | Le badge « vérifié » engage-t-il Wisal ? | Mention claire de ce qui a été vérifié et à quelle date ; pas de garantie sur la transaction |  |
| J10 | Test d’intrusion avant le lancement ? | Audit automatisé (OWASP ZAP) + revue manuelle par moi ; test externe recommandé si budget |  |

## K. Technique et exploitation

| # | Question | Ma recommandation | Ta réponse |
| --- | --- | --- | --- |
| K1 | Taille du VPS au lancement ? | 4 vCPU, 8 Go RAM, 160 Go SSD (Hetzner ou OVH) ; évolutif |  |
| K2 | Environnement de recette (staging) séparé ? | Oui, sur le même VPS avec une base séparée, protégé par mot de passe |  |
| K3 | Stockage des photos et documents ? | Stockage objet compatible S3 (Cloudflare R2 ou équivalent), images redimensionnées en WebP/AVIF | regarde ce que fait les applications ucpe et allmedical dental |
| K4 | DNS et protection ? | Cloudflare (DNS, CDN, anti-DDoS), comme pour allmedicaldental |  |
| K5 | Supervision ? | Uptime Kuma pour la disponibilité, Sentry pour les erreurs, alertes par email |  |
| K6 | Qui reçoit les alertes techniques ? | Toi au lancement ; à transférer au prestataire de maintenance ensuite | l’admin wissal |
| K7 | Fréquence des mises en production ? | Quand une fonctionnalité est testée ; jamais le vendredi soir ; retour arrière en une commande |  |
| K8 | Tests automatiques exigés ? | Tests unitaires et d’intégration sur le backend, tests de parcours (Playwright) sur les 10 parcours clés ; CI GitHub Actions bloquante |  |
| K9 | Domaine email d’envoi ? | Un sous-domaine dédié (ex. mail.wisal.ma) avec SPF, DKIM et DMARC |  |
| K10 | Maintenance après livraison ? | Contrat séparé à prévoir (correctifs, mises à jour de sécurité, sauvegardes) |  |

## L. Phases 2 et 3

| # | Question | Ma recommandation | Ta réponse |
| --- | --- | --- | --- |
| L1 | Career : qui publie les offres ? | Cabinets, cliniques, centres et fournisseurs ; candidats gratuits | l’equipe wissal aussi , ‘aqupe wissal aà accés partour dans l’aplicaiton&#32; |
| L2 | Career : métiers couverts ? | Dentistes, assistantes, secrétaires, prothésistes, commerciaux dentaires, remplaçants |  |
| L3 | Career : remplacements de courte durée ? | Oui, calendrier de disponibilités pour les remplaçants ; très demandé |  |
| L4 | Career : offres payantes pour les recruteurs ? | Gratuit au lancement, puis packs de crédits (modèle Rekrute / Indeed) |  |
| L5 | Academy : formations propres ou de partenaires ? | Partenaires (organismes, fournisseurs) listés et modérés ; inscriptions comme leads |  |
| L6 | Academy : vidéos hébergées et paiement en ligne ? | Pas au début : catalogue + inscription ; e-learning et CMI plus tard |  |
| L7 | Academy : attestations de formation continue ? | Plus tard, si un partenaire agréé les délivre |  |
| L8 | Design et Build : architectes et entreprises de travaux partenaires ? | Oui, réseau validé par Wisal, demandes de devis comme Equip |  |
| L9 | Supply : vente de consommables en ligne ? | Seulement si un partenaire logistique et le paiement CMI sont prêts ; sinon catalogue + devis | totu est deja branché sur all medical dental&#32; |
| L10 | Campus : public visé ? | Étudiants des facultés de médecine dentaire : stages, logement, matériel, première installation |  |
| L11 | Lab : laboratoires de prothèse listés, commandes en ligne ? | Annuaire et demandes de devis d’abord ; suivi des commandes plus tard |  |
| L12 | Media : qui produit les contenus (podcast, vidéos, actualités) ? | L’équipe Wisal avec moi pour les textes ; espace annonceurs pour les fournisseurs plus tard | prevoit un espace annonceurs dés maintnat et dédié un partie su rde pages pour l'es annaonces et un parcours etc une formule pour plusieurs annceurs l’aintervention dispo que pour l’equipe wissal |
| L13 | Application mobile native ? | Pas avant la phase 3 : site responsive installable (PWA) d’abord |  |
| L14 | Version arabe et darija ? | Après la phase 1, quand le français est stable ; architecture prête dès maintenant | francais uniquement&#32; |
| L15 | Ouverture à d’autres pays (Afrique de l’Ouest, Tunisie) ? | Plus tard ; prévoir devise et pays dans le modèle de données dès la phase 1 | non |
