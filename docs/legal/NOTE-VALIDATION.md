# Textes juridiques de Wisal.ma — note de validation (21/12/2026)

## Statut

- **Rédaction** : les cinq textes (mentions légales, conditions générales d'utilisation, conditions générales de vente,
  politique de confidentialité, politique cookies), en **français et en arabe**, ont été rédigés par l'assistant IA du
  projet à partir du fonctionnement réel de la plateforme (code, réglages, décisions) et des pratiques des plateformes
  de référence (Avito, Jumia, Doctolib, Leboncoin, Indeed), dans le cadre du droit marocain.
- **Validation** : textes **validés par le client** (Marouane, pour ALL MEDICAL) le 21/12/2026 : « validé une fois pour
  toutes », avec la consigne de protéger au maximum les intérêts de l'entreprise dans la limite de la loi. Version
  « v1 » des CGU réglée (Paramètres › Annonces et sécurité) : chaque client accepte la v1 à sa prochaine visite.
- **Ce n'est pas un avis d'avocat.** Une IA peut se tromper sur un article de loi ou une jurisprudence récente.
  **Recommandation forte : faire relire les textes par un avocat inscrit au barreau (idéalement Meknès ou Casablanca,
  spécialisé en droit du numérique et de la consommation), en français et en arabe.** Les points à lui soumettre en
  priorité figurent plus bas. Une relecture coûte peu au regard du risque (clauses abusives réputées non écrites,
  sanctions CNDP).
- Source des textes : `src/modules/cms/legal/fr.ts` et `ar.ts`, chargés dans le CMS par `npm run seed:legal`. Ensuite,
  **les textes se modifient dans l'admin** (Contenus › Pages, type « Texte légal ») ; l'historique des versions permet de
  revenir en arrière. L'identité de la société et le contact ne sont pas écrits dans les textes : jetons
  `{{societe.*}}` / `{{contact.*}}` remplacés par Paramètres › Société et contact (voir `docs/rubriques/juridique-contact.md`).

## Lois prises en compte

| Texte | Où il intervient |
|---|---|
| Loi n° 09-08 (données personnelles) et décret n° 2-09-165 | Confidentialité (bases légales, droits art. 7 à 9, transferts art. 43-44), cookies, durées |
| Loi n° 31-08 (protection du consommateur) | CGV : information, rétractation 7 jours et exceptions, remboursement 15 jours ; limites de responsabilité non opposables aux consommateurs ; tribunal du domicile du consommateur |
| Loi n° 53-05 (échange électronique de données juridiques) | Conclusion du contrat en ligne, preuve de l'acceptation (CGU, CGV) |
| Loi n° 43-20 (services de confiance) | Valeur de l'acceptation électronique |
| Loi n° 95-17 (arbitrage et médiation conventionnelle) | Médiation préalable (facultative pour le consommateur) |
| Dahir des obligations et contrats (art. 269 force majeure, art. 549 s. garantie des défauts) | CGV |
| Loi n° 2-00 (droits d'auteur), loi n° 17-97 (propriété industrielle) | Mentions légales, licence sur les contenus |
| Code pénal, art. 607-3 s. (loi n° 07-03, atteintes aux systèmes) | CGU, comportements interdits |
| Loi n° 69-21 (délais de paiement) | CGV, pénalités entre professionnels |

## Choix protecteurs de l'entreprise (benchmark)

- **Statut d'intermédiaire et d'hébergeur** pour les annonces et contenus des utilisateurs (Avito, Leboncoin) ; la
  modération n'est pas une garantie d'exactitude.
- **Licence d'utilisation** gratuite, non exclusive, mondiale, durée de publication + 12 mois, adaptations comprises
  (Leboncoin, Indeed) ; données agrégées et anonymisées à Wisal.
- **Modération, retrait, suspension** sans indemnité, immédiate en cas de manquement grave, sommes acquises ; recours
  interne (Doctolib, Jumia).
- **Limitation de responsabilité** : professionnels plafonnés aux sommes versées sur 12 mois (1 000 MAD minimum) ;
  exclusions (contenus de tiers, transactions, dommages indirects) ; jamais en cas de faute lourde ou de dol, ni contre
  les droits des consommateurs (clause qui serait sinon abusive, loi 31-08).
- **Garantie** de l'utilisateur envers Wisal pour ses contenus et transactions.
- **Litiges** : réclamation écrite, médiation (loi 95-17), compétence exclusive des tribunaux de Meknès pour les
  professionnels ; le consommateur garde son tribunal (obligatoire).
- **Rétractation** : 7 jours francs pour les consommateurs ; exclue pour les services numériques exécutés avec accord
  (crédits utilisés, jours de mise en avant), produits descellés d'hygiène ou stériles, périssables, sur mesure ;
  aucune rétractation pour les professionnels.
- **Paiement** : coordonnées bancaires **uniquement sur demande** (e-mail ou téléphone), clause anti-fraude (« jamais
  de virement vers un autre compte que celui d'ALL MEDICAL »).
- **Version française prévaut** sur l'arabe en cas de différence.
- **CGU versionnées** (v1) : modification importante = nouvelle version + nouvelle acceptation à la connexion.

## Engagements pris dans les textes : à tenir par l'équipe

- Réponse aux réclamations : 15 jours (CGU), 7 jours ouvrables (CGV) ; signalements traités « dans les meilleurs délais ».
- Crédits achetés non utilisés remboursables 14 jours après l'achat ; formations : remboursement intégral jusqu'à 7 jours
  avant la session ; remboursements sous 15 jours. **Remboursements faits à la main** (espace marchand CMI ou virement),
  puis constatés dans l'admin.
- Durées de conservation **automatiques** (activées le 21/12/2026) : comptes inactifs 24 mois + 30 jours de préavis
  (automatisation « Comptes inactifs »), candidatures et CV 24 mois, journal des e-mails 12 mois, journal d'audit 5 ans,
  corbeille 30 jours, sauvegardes 6 mois. **Durées annoncées mais pas encore automatiques** : demandes, messages et
  dossiers (3 ans après le dernier échange) et factures (10 ans) — à appliquer manuellement en attendant une
  automatisation (point listé dans le rapport).

## Déclarations CNDP à déposer par ALL MEDICAL (obligatoire avant la mise en ligne)

Formulaires de la CNDP (procédure de notification des traitements, version du 24/07/2025, www.cndp.ma, contact@cndp.ma) :

| Traitement | Formulaire |
|---|---|
| Gestion des clients et prospects (comptes, demandes, leads, CRM) | **F-214** déclaration normale conformément à une décision (gestion clientèle) |
| Vente en ligne (Fournitures, crédits, mises en avant, formations) | **F-214** (vente en ligne) |
| Recrutement pour le compte des cabinets (Emploi : CV, candidatures) | **F-211** déclaration normale |
| Mise en relation financement (transmission à des banques, avec consentement) | **F-211** déclaration normale |
| Gestion des fournisseurs, de la messagerie | **F-113** autorisation conformément à une décision |
| **Transfert de données à l'étranger** : hébergement netcup (Allemagne, UE), Resend (e-mails), Google (connexion, cartes) | **F-118** formulaire de transfert des données à l'étranger (délibération 236-2015 ; art. 43-44 loi 09-08) |

Après réception des récépissés, ajouter leurs numéros dans la politique de confidentialité (admin, page
« confidentialite », section 1) — simple correction de forme, sans nouvelle version des CGU.

## Points à soumettre en priorité à l'avocat

1. Financement : la transmission de demandes à des banques relève-t-elle du statut d'intermédiaire en opérations
   bancaires (loi n° 103-12) ? La clause « Wisal n'est pas un établissement de crédit, aucune rémunération du
   demandeur » est prudente mais ne règle pas la question de la rémunération éventuelle par la banque.
2. Inscription sans case à cocher (mention sous le bouton) : suffisante pour la loi 09-08 (art. 5) et la preuve ?
3. Opposabilité aux consommateurs des clauses de compétence, de médiation et de limitation de responsabilité (loi 31-08, clauses abusives).
4. Exceptions au droit de rétractation pour les crédits, la mise en avant et les formations (art. 38 loi 31-08).
5. Concordance de la traduction arabe ; orthographe arabe du nom du gérant (réglage modifiable).
6. Mesure d'audience : si l'outil retenu dépose des cookies ou un identifiant persistant, ajouter un bandeau de consentement.
