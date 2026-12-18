# Textes légaux — informations manquantes et questions pour le client et son conseil

> Les cinq textes (mentions légales, confidentialité, conditions d'utilisation, cookies, CGV) existent en **projet préliminaire**, en français et en arabe, dans le CMS, au statut **brouillon**. Ils ne sont pas des documents juridiques validés. **Rien n'est publié tant que le client ne l'a pas approuvé explicitement.**
> Contenu source : `src/modules/cms/legal/fr.ts` et `ar.ts` ; amorçage : `npm run seed:legal` (crée seulement les pages absentes, ne modifie jamais une page existante).

## A. Informations d'identification à fournir (aucune n'a été inventée)

- [ ] Raison sociale, forme juridique et capital de la société éditrice
- [ ] Adresse complète du siège social
- [ ] Ville et numéro du registre du commerce (RC)
- [ ] ICE et identifiant fiscal (IF)
- [ ] Téléphone et email de contact ; email dédié aux données personnelles (ex. donnees@wisal.ma) ; email de signalement ; adresse du service client (CGV)
- [ ] Directeur de la publication (nom et qualité)
- [x] Hébergeur : netcup GmbH, Emmy-Noether-Straße 10, 76131 Karlsruhe (Allemagne), HRB 705547 Amtsgericht Mannheim (mentions légales netcup, consultées le 17/12/2026)
- [ ] Centre de données choisi à la commande (prévu : Nuremberg) — à confirmer après la commande
- [ ] Numéro de dépôt de la marque Wisal à l'OMPIC (si existant)
- [ ] Numéros de récépissé / autorisation CNDP : déclaration du traitement **et** transfert de données vers l'étranger
- [ ] Juridiction compétente (mentions, CGU, CGV)

## B. Questions pour le conseil juridique

1. **CNDP et transferts** : le serveur est dans l'Union européenne ; Resend (emails) et Google (connexion) peuvent traiter des données hors du Maroc ; les cartes et la recherche d'adresses sont auto-hébergées sur le serveur (OpenStreetMap / Photon), sans tiers. Quelle formalité exacte (déclaration, autorisation de transfert) et quelles garanties contractuelles avec chaque sous-traitant ?
2. **Bases légales** (art. 4 loi 09-08) proposées dans le tableau de la politique de confidentialité : à valider, notamment l'intérêt légitime pour la sécurité et le consentement pour la transmission aux partenaires.
3. **Durées de conservation à définir** (aucune purge automatique n'existe encore ; le développement suivra la décision) :
   - demandes (leads) et messages avec l'équipe ;
   - documents Finance et Transfer (salle de données) ;
   - demandes faites sans compte ;
   - journal des actions sensibles et sessions expirées.
4. **Cookies** : la plateforme n'utilise que des cookies strictement nécessaires (wisal_at 15 min, wisal_rt 30 j, wisal_csrf 30 j, wisal_dev 180 j, wisal_lc 10 min). Confirmer qu'aucun bandeau de consentement n'est requis dans ce cas. Un bandeau sera indispensable si des outils de mesure d'audience ou pixels publicitaires sont ajoutés (prévu : « pixels sous consentement »).
5. **Wisal Finance** : l'équipe transmet des demandes de financement à des banques et sociétés de leasing. Ce rôle d'intermédiation relève-t-il d'un statut réglementé (loi bancaire, intermédiaires en opérations bancaires) ? Rédaction de la clause « Wisal n'est pas un établissement de crédit ».
6. **Responsabilité** : limites de responsabilité de l'intermédiaire, opposabilité aux consommateurs (loi n° 31-08).
7. **Licence sur les contenus publiés** (annonces, photos) : périmètre et durée.
8. **CGV** :
   - liste des services payants réellement vendus au lancement (packs de crédits ; mise en avant « À la une » ; publicité sur devis) ;
   - prix TTC et taux de TVA ;
   - paiement par virement au lancement ; paiement en ligne CMI prévu (si applicable) ;
   - droit de rétractation (loi n° 31-08) pour les clients non professionnels ;
   - remboursement des crédits non utilisés, durée de validité des crédits ;
   - délai de réponse aux réclamations ; mentions de facturation.
9. **Âge minimum** des utilisateurs.
10. **Sauvegardes hors serveur** (proposition : netcup Storage Space, Allemagne) : chiffrement et lieu de stockage à confirmer ; à indiquer dans la section sécurité.
11. **Traduction arabe** : relecture par un juriste arabophone ; en cas de divergence entre versions, laquelle prévaut ? (clause à ajouter si besoin).

## C. Avant publication

- [ ] Tous les repères `[À COMPLÉTER …]`, `[À VALIDER …]`, `[SI APPLICABLE]` (et `[يُستكمل …]`, `[يصادق …]`, `[عند الاقتضاء]` en arabe) remplacés ou supprimés
- [ ] Sections « si applicable » des CGV gardées ou supprimées selon l'offre réelle
- [ ] Bandeau « Projet préliminaire » retiré (premier bloc de chaque page)
- [ ] Versions française et arabe concordantes
- [ ] Approbation écrite du client (date, nom), puis publication depuis l'admin page par page
- [ ] Vérifier sur le site : /mentions-legales, /confidentialite, /conditions, /cookies, /cgv et leurs équivalents /ar/…

## Mise à jour du 17/12/2026 (soir)
- Hébergement retenu (17/12/2026) : VPS netcup GmbH, Allemagne (Union européenne) → la déclaration CNDP doit mentionner le transfert vers l'UE (procédure « demande de transfert à l'étranger » sur cndp.ma). À confirmer par le conseil : formalité exacte et garanties contractuelles avec netcup (contrat de sous-traitance / DPA).
- Cartes et adresses : Google Maps Platform (Google) en premier, secours hébergé sur le serveur → transfert de données (IP, saisie d'adresse) vers Google à déclarer et éventuel consentement avant affichage d'une carte Google : à valider par le conseil.
- Cartes : auto-hébergées (fichier PMTiles OpenStreetMap servi par le serveur Wisal) — plus de Cloudflare R2. Recherche d'adresses : Photon auto-hébergé (OpenStreetMap). Obligation : afficher l'attribution « © les contributeurs OpenStreetMap » (licence ODbL).
- [ ] Traduction arabe du slogan « L’écosystème dentaire au Maroc » à valider par le client (proposition utilisée : « المنظومة المتكاملة لطب الأسنان بالمغرب »).

## Société éditrice (complété le 17/12/2026 d'après l'extrait du registre du commerce du 11/03/2026 fourni par Marouane)
- [x] Raison sociale : ALL MEDICAL — SARL à associé unique, capital 100 000 MAD
- [x] RC : Meknès n° 39985 (Tribunal de première instance de Meknès), immatriculée le 14/10/2015
- [x] Siège : Rue 13 n° C4, Hay Moulay Ismail RCD, Meknès
- [x] Gérant : M. Mouhsine Chbiki (directeur de la publication proposé — à confirmer ; orthographe arabe du nom à confirmer)
- [ ] ICE : champ vide sur l'extrait fourni → à demander au client
- [ ] IF, téléphone et email de contact, email dédié aux données personnelles
- [ ] Confirmer que la plateforme Wisal.ma est bien éditée par ALL MEDICAL (et non par une autre entité)
- Note : l'extrait contient le numéro de CIN et la date de naissance du gérant : ces informations ne doivent figurer dans aucune page publique ni dans le code.

## Mise à jour du 18/12/2026 — inscription sans case à cocher
- [ ] **Faire valider par le conseil (loi 09-08) la mention sous le bouton d'inscription** qui remplace la case « J'accepte les CGU » : « En créant votre compte, vous acceptez les conditions générales et la politique de confidentialité » (liens vers /conditions et /confidentialite). Points à confirmer : (1) cette acceptation par l'action (« browsewrap renforcé », pratique d'Airbnb et Doctolib) suffit-elle pour les CGU et pour l'information prévue à l'art. 5 de la loi 09-08 ; (2) la preuve conservée — date de création du compte (`users.terms_accepted_at`) et versions des textes en vigueur (`users.terms_version`) — est-elle suffisante ; (3) aucun consentement séparé n'est demandé à l'inscription : les transmissions aux partenaires gardent leur consentement explicite et horodaté au moment de chaque demande. Si le conseil exige une case, la remettre est un changement d'interface seulement (l'API accepte toujours `acceptTerms`).
