# Benchmark phase 1 — Immo, Transfer, Finance, Equip, CRM et alertes (17/12/2026)

Règle du projet : on s'inspire des meilleures plateformes avant de coder. Ce document résume ce qu'elles font et ce que Wisal en reprend. Les sources sont listées en fin de document. Aucune annonce, aucun texte ni aucune photo de ces sites n'est copié : on reprend des **mécanismes**, pas des contenus.

---

## 1. Immo — locaux professionnels et cabinets

### Références
| Plateforme | Ce qui compte pour nous |
|---|---|
| **Mubawab** (Maroc) | Leader marocain, ~100 000 annonces, FR/AR depuis 2012. Publie des **guides chiffrés** (prix au m² par ville, loyers moyens, immobilier d'entreprise) : excellent pour le SEO et le GEO. |
| **Sarouty** (Maroc) | **Annuaire des agences immobilières** : visibilité gratuite pour les agences, accompagnement pour les particuliers. |
| **Avito Immobilier** (Maroc) | Généraliste, plus de 240 000 annonces : volume énorme mais aucune spécialisation ni vérification. |
| **LoopNet** (international) | Leader mondial de l'immobilier commercial. Filtres **pensés pour le pro** : vente ou location, sous-type de bien (dont « médical »), surface, prix ; recherches sauvegardées, favoris, partage ; annonces mises en avant payantes. |

### Ce que Wisal reprend
- **Filtres métier** : vente / location / cession de droit au bail ; type (local nu, plateau médical, cabinet déjà équipé, local en centre médical) ; ville et quartier ; surface ; prix ou loyer ; étage et ascenseur (accessibilité patients) ; parking ; nombre de salles possibles ; conformité (eau, évacuations, électricité pour fauteuil et radiologie).
- **Carte + liste côte à côte**, recherche sauvegardée, alertes email (et notification dans l'application), favoris, partage.
- **Fiche annonce** : galerie, plan si disponible, caractéristiques métier, quartier (pharmacies, transports, concurrence dentaire à proximité si on dispose de la donnée), bouton « Demander une visite » et bouton « **Financer ce local** » (lien Finance).
- **Trois profils de publication** (décision du 17/12) : agence (profil vérifié + annuaire type Sarouty), praticien ou propriétaire, équipe Wisal. **Modération avant publication.**
- **Guides chiffrés** dans le CMS : prix moyen au m² des locaux pro par ville, loyers moyens, « s'installer à Casablanca/Rabat… » (modèle Mubawab) → SEO et GEO.
- **Mise en avant payante** des annonces (modèle LoopNet) : prévoir le champ, activé par l'admin au lancement.

---

## 2. Transfer — cession et reprise de cabinets

### Références
| Plateforme | Ce qui compte pour nous |
|---|---|
| **BizBuySell / BizQuest** (international) | Marketplace de cession d'entreprises. **Annonces masquées** : nom et lieu exacts cachés jusqu'à ce que l'acheteur manifeste son intérêt et signe un **NDA électronique**. Le vendeur approuve ou refuse chaque demande. Annuaire de courtiers et mise en relation vendeur ↔ courtier où l'identité du vendeur reste confidentielle. Revenus : packages d'annonces, pas de commission. |
| **Flippa** (international) | « Confidential listing » : visible dans toutes les recherches mais sans éléments identifiants ; le vendeur valide chaque NDA signé ; option choisie à la création, non modifiable ensuite. |
| **Caducée** (France, dentaire) | Annonces de cession et format **« collaborateur en vue de cession »** (reprise progressive, accompagnement du cédant pendant un an). |
| **Fiducial / experts-comptables** (France) | **Valorisation** du cabinet (critères financiers et qualitatifs), simulation financière de la reprise (matériel, salariés), choix de la structure juridique, actes. |
| **Transentreprise** (France, CCI/CMA) | Bourse d'opportunités en ligne + **réseau de conseillers humains** à chaque étape. |

### Ce que Wisal reprend (décision : mise en relation + accompagnement)
- **Annonce anonyme par défaut** : ville (pas l'adresse), fourchette de chiffre d'affaires, nombre de fauteuils, ancienneté, motif, type de cession (totale, progressive, collaboration en vue de cession), équipement inclus, équipe à reprendre.
- **NDA électronique** horodaté avant tout dossier détaillé ; **le cédant (ou Wisal) valide chaque repreneur**.
- **Qualification du repreneur** : diplôme, expérience, apport, besoin de financement → lead Finance automatique si besoin.
- **Accompagnement Wisal** (comme un courtier) : rendez-vous découverte, aide à la valorisation (questionnaire + grille indicative, validée par un expert), dossier de présentation, suivi des étapes (intérêt → NDA → dossier → visite → offre → accord → actes). Suivi visible dans le CRM.
- **Format « collaboration en vue de cession »** relié à Career (phase 2).
- **Contenus** : guides « comment valoriser son cabinet », « étapes d'une reprise au Maroc », FAQ (à faire valider par un professionnel du droit marocain).
- **Revenus possibles** (à trancher) : forfait d'accompagnement, commission au succès, mise en avant de l'annonce.

---

## 3. Finance — financement d'installation, de reprise et d'équipement

### Références
| Plateforme | Ce qui compte pour nous |
|---|---|
| **Pretto** (France) | Courtier avec **experts dédiés aux professionnels de santé** ; liste claire des pièces attendues (3 derniers bilans, etc.) ; accompagnement sur l'assurance emprunteur. |
| **CAFPI, Empruntis, Meilleurtaux** (France) | Parcours type : **simulation en ligne d'abord** (taux, durée, mensualité indicatifs), puis un courtier humain monte le dossier et négocie avec les banques. |
| **Simulateurs en ligne** | Mensualité, capacité d'emprunt, **tableau d'amortissement**. |
| **Henry Schein Financial Services** | Le distributeur d'équipement propose aussi le financement : le lien Equip ↔ Finance est naturel. |

### Ce que Wisal reprend (décision : partenaires existants, tout passe par l'équipe Wisal)
- **Simulateur en 3 étapes** : objet (local, reprise, équipement, travaux) → montant, apport, durée → résultat (mensualité indicative, coût total, tableau d'amortissement), mention « simulation indicative, non contractuelle ».
- **Pas de comparateur public des banques** au lancement : la demande va à l'**équipe Wisal**, qui joue le rôle de courtier et la transmet aux partenaires adaptés.
- **Dossier progressif** : statut (installé, en cours d'installation, repreneur), ancienneté, revenus, pièces à fournir (liste claire, téléversement sécurisé), consentement de partage par partenaire.
- **Points d'entrée partout** : « Financer ce local », « Financer cette reprise », « Financer cet équipement ».
- **Suivi** : étapes visibles pour le praticien (reçue, en étude, transmise, accord de principe, décision).
- **Contenus** : guides « financer son installation au Maroc », « leasing ou crédit pour un fauteuil » (sans conseil personnalisé, à faire valider).

---

## 4. Equip — équipement dentaire

### Références
| Plateforme | Ce qui compte pour nous |
|---|---|
| **Henry Schein** (international) | Trois boutons partout : **« Request a Quote », « Schedule a Demo », « Contact a Representative »**. Services autour : conception du cabinet, livraison, installation, maintenance préventive, réparation toutes marques, financement. |
| **MedicalSearch** (Australie) | **« Let us get you 3 quotes »** : on décrit son besoin, on reçoit 3 devis de fournisseurs vérifiés, on compare (prix, service, consommables, avis). |
| **Occasion certifiée** (Henry Schein Outlet, reLink) | Surstock, démonstration, reconditionné avec garantie : segment très recherché par les jeunes installés. |
| **All Medical Dental** (projet existant) | Catalogue, devis, comparaison ; paiement CMI déjà intégré. |

### Ce que Wisal reprend (décision : catalogue d'exemple, enrichi par l'équipe Wisal)
- **Catalogue par catégories** (fauteuils, radiologie, stérilisation, aspiration et compresseurs, CFAO/numérique, instruments rotatifs, mobilier) avec fiche produit riche : caractéristiques, documents techniques, garantie, délai, SAV.
- **Comparateur** de 2 à 4 produits (on l'avait maquetté dans DSPACE).
- **Trois actions** : « Demander un devis », « Réserver une démo / showroom », « Être rappelé ».
- **Demande de devis groupée** « recevez jusqu'à 3 devis » envoyée aux fournisseurs partenaires via l'équipe Wisal.
- **Rubrique occasion et reconditionné** (champ « état » : neuf, démonstration, reconditionné, occasion) — à confirmer.
- **Services associés** en option sur la demande : installation, maintenance, financement (lien Finance), aménagement (lien Design en phase 3).
- **Tout est modifiable par l'équipe Wisal** depuis l'admin : produits, catégories, marques, fournisseurs.

---

## 5. CRM, leads et alertes

### Références et bonnes pratiques
- **Vitesse de réponse** : les meilleures équipes visent un contact dans les **5 minutes** pour un lead « chaud » ; l'attribution doit être **automatique** (en secondes), pas manuelle.
- **Attribution** par règles : territoire (ville), expertise (rubrique), capacité ; avec règles de repli.
- **SLA mesurés** : délai d'attribution, délai de premier contact, délai de qualification ; tableau de bord de conformité ; **escalade** quand le délai est dépassé.
- **Relances** : la plupart des commerciaux abandonnent après ~1 tentative, les meilleurs en font 6 à 8 en 48 h → séquences de relance planifiées.
- **Qualité des données** : champs standardisés, dédoublonnage automatique, audits réguliers.
- Mesurer séparément le **temps de traitement** (routage) et le **temps de réponse humain**.

### Ce que Wisal reprend (décision : toutes les alertes)
- Lead créé → **attribué automatiquement** à un membre de l'équipe Wisal (règles par rubrique et ville, repli sur une file commune).
- **Alertes** : email immédiat, notification dans l'admin (cloche + compteur), **résumé quotidien** par email, WhatsApp plus tard.
- **SLA configurables** par rubrique (ex. premier contact < 1 h ouvrée pour Finance et Transfer) avec **escalade** au responsable si dépassé.
- **Tâches et relances** planifiées (séquence J0, J+1, J+3, J+7), historique complet sur la fiche lead.
- **Côté praticien** : accusé de réception immédiat, suivi de l'avancement de sa demande dans son espace.
- **Tableaux de bord** : leads par rubrique, par source, délai moyen de réponse, taux de conversion, SLA respectés.
- Dédoublonnage (même cabinet, même rubrique, même objet sur une période).

---

## Sources
- Mubawab : https://www.mubawab.ma/fr/study-guide ; https://apps.apple.com/app/id1036167735 ; https://www.rekrute.com/fr/mubawab.ma-emploi-recrutement-120717.html
- Sarouty (annuaire des agences) : https://ecoactu.ma/?p=65029
- Avito Immobilier : https://www.avito.ma/fr/maroc/immobilier
- LoopNet : https://www.loopnet.com/solutions/overview ; https://www.loopnet.com/cre-explained/investing/loopnets-international-presence ; https://fool.com/the-ascent/mortgages/loopnet-review/
- BizBuySell / BizQuest : https://www.bizbuysell.com/learning-center/article/selling-your-business-off-market-vs-listing/ ; https://www.bizbuysell.com/seller-leads-broker-faq ; https://www.bizbuysell.com/create-an-ad-FAQ/ ; https://businessbrokerfinder.us.com/?p=2832 ; https://investors.club/?p=58625
- Flippa : https://flippa.com/blog/confidential-listings-a-new-way-to-sell-quality-websites/
- Caducée : https://www.caducee.net/annonces-medicales/emploi-dentiste/cession
- Fiducial : https://www.fiducial.fr/Chirurgiens-dentistes/Reprise-d-un-cabinet-dentaire-ou-de-parts-de-societe
- Transentreprise : https://www.transentreprise.com/upload/File/TRANSENTREPRISE_facilite_la_cession_reprise_des_entreprises_2025.pdf
- Pretto : https://www.pretto.fr/pret-immobilier/sans-cdi/pret-immobilier-medecin ; CAFPI : https://www.cafpi.fr/credit-entreprise
- Henry Schein : https://www.henryschein.com/us-en/Dental/Equipment/Default.aspx ; https://www.henryschein.com/dental-equipment.aspx ; https://agd.org/constituent/news/2020/08/31/how-to-save-money-busying-used-equipment
- MedicalSearch : https://www.medicalsearch.com.au/dental-chair
- Lead management : https://resources.rework.com/libraries/lead-management/lead-response-time ; https://resources.rework.com/libraries/lead-management/lead-assignment-sla ; https://activeprospect.com/blog/lead-management-best-practices/ ; https://leandata.com/blog/speed-to-lead-speed-is-the-key-to-lead-conversion/
