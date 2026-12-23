# Wisal Supply et paiements en ligne (CMI)

Décisions de Marouane (17/12/2026, voir aussi `/home/claude/swarm/DECISIONS.md`) :
- **Supply = boutique à un seul vendeur, comme allmedicaldental** (vendeur paramétrable : Wisal ou All Medical Dental, réglage `supply.seller`).
- **Paiement à la livraison ou carte bancaire via le CMI** ; module de paiement **commun** à toutes les rubriques payantes.

## Benchmark

- **allmedicaldental** (même auteur, code lu dans `FlintSolutions/allmedicaldental_backend`) : catalogue avec variantes et paliers de prix, panier, commande avec ou sans compte, paiement à la livraison ou CMI, frais par ville + seuil de livraison gratuite (900 MAD par défaut), codes promo, ventes flash, devis PDF, reçu, avis, liste d'envies. → Repris tel quel comme périmètre fonctionnel.
- Boutiques dentaires de référence consultées pour l'ergonomie : [Dentaltix](https://www.dentaltix.com/fr/qui-sommes-nous-0) (pages livraison, fiches produit avec références), [Henry Schein](https://www.henryschein.co.uk/blog/shop-with-henry-schein-for-variety-and-convenience) (commande simplifiée, recommande, prix web). Pratiques retenues : référence (SKU) visible et cherchable, prix dégressifs affichés sur la fiche, indication « plus que N en stock », recommande depuis l'historique (à venir).

## Ce qui a été corrigé par rapport à l'implémentation d'allmedicaldental

| Point | allmedicaldental | Wisal |
|---|---|---|
| Prix | le sous-total est calculé à partir du `finalPrice` envoyé par le navigateur | prix toujours recalculés côté serveur ; schémas Zod stricts (tout champ inconnu refusé) |
| Hash CMI | comparaison `===` | comparaison en temps constant (`timingSafeEqual`) |
| Options de test | `amountCur`, `symbolCur`, `badHash` acceptés depuis le corps de requête en mode test | aucune option modifiable par le client |
| Stock | décrémenté au paiement sans garde (peut devenir négatif) ; aucune réservation pendant le passage à la banque | réservé atomiquement à la commande (`stock >= qty`, contrainte `CHECK stock >= 0`), rendu à l'annulation / l'expiration |
| Rappel tardif | une commande peut être créée après nettoyage | paiement expiré → réponse `FAILURE` : la pré-autorisation n'est pas capturée, le client n'est pas débité |
| Statut | consultable avec la seule référence | titulaire connecté ou email du payeur ; commande : code + email, réponse 404 identique sinon |
| Codes promo | type de remise pouvant venir du client | règle lue en base ; plafond d'utilisations et « une fois par client » garantis par la base (mise à jour conditionnelle + clé primaire) |
| Code commande | `Math.random` | `crypto.randomInt`, 10 caractères sans ambiguïté |
| TVA | total multiplié par 1,2 en dur | aucun calcul de TVA en dur : prix TTC saisis par le vendeur ; mentions légales du vendeur dans les paramètres (question ouverte, voir plus bas) |

## Architecture

- **Module paiements** (`src/modules/payments`) : `payments` (référence aléatoire envoyée comme `oid`, montant en centimes, statut `created → paid | failed | expired | cancelled → refunded`), `payment_events` (tout ce que la banque envoie, sans hash ni secret), registre d'**objets payables** (`registerPayable`) avec `onPaid` (dans la transaction du rappel), `onFailed` (refus, expiration, montant incohérent), `onRefunded`, `afterPaid` (emails, lead, après validation), `describe` (page de retour).
- Objets payables branchés : **commande Supply** (`supply_order`), **pack de crédits** (`credit_pack`, `POST /api/payments/credit-packs`). Prêts dans l'énumération, à brancher par leurs rubriques : `promotion` (mise en avant), `academy_registration` — il suffit d'appeler `createPayment()` dans la transaction de l'objet et de `registerPayable()` son gestionnaire.
- Flux CMI : « 3D Pay Hosting », hash ver3 SHA-512, `trantype=PreAuth`, devise 504. Le rappel serveur `POST /api/payments/cmi/callback` (seule source de vérité) répond `ACTION=POSTAUTH` (capture) ou `FAILURE` ; `CMI_CALLBACK_RESPONSE=APPROVED` si le contrat CMI l'exige. Les retours navigateur `/ok` et `/fail` ne rendent jamais un paiement « payé » ; ils redirigent vers `/paiement/ok|echec?ref=…` et la page relit le statut auprès de l'API.
- Paiements abandonnés : tâche `payments-expire` toutes les 10 min (délai `payments.expiryMinutes`, 60 min par défaut) → commande annulée, stock et code promo rendus. Même effet pour une commande refusée par la banque puis laissée sans nouvel essai une fois ce délai passé.
- Un seul paiement ouvert par commande ; ordre des verrous : paiement → commande → variantes → code promo. Annuler ou remplacer un paiement : `cancelPendingPayments` avant de verrouiller la commande.
- Remboursement : fait dans l'espace marchand CMI, puis **constaté** dans l'admin par un super administrateur (`can_manage_payments`), journalisé dans l'audit. Commande carte payée puis annulée : le remboursement à examiner arrive au centre de notifications de l'équipe. Pack de crédits : les crédits non utilisés sont repris (`refundDetails`).
- Variables : `CMI_CLIENT_ID`, `CMI_STORE_KEY`, `CMI_GATEWAY_URL` (test par défaut : `https://testpayment.cmi.co.ma/fim/est3Dgate`), `CMI_TEST_MODE`, `CMI_CALLBACK_RESPONSE`, `API_PUBLIC_URL` (obligatoire). Sans identifiants, le paiement par carte est simplement masqué (`/api/supply/meta` → `paymentMethods.cmi = false`).

## Contrat d'API Supply (`/api/supply`)

- `GET /meta` : catégories, marques, vendeur, tarifs de livraison, moyens de paiement disponibles.
- `GET /products?q&categorie&marque&prixMin&prixMax&enStock&promo&tri&page`, `GET /products/:slug` (variantes avec prix, paliers, stock faible, avis, `wished`, `canReview`).
- Panier : `GET /cart`, `POST /cart/items {variantId, qty}` (0 = retirer ; visiteur : jeton `cartToken` renvoyé la première fois, à renvoyer dans l'en-tête `X-Cart-Token`), `POST /cart/merge {token}` (après connexion).
- `POST /checkout/totals {city, promoCode?}` ; `POST /checkout {firstName, lastName, email, phone, address, city, postalCode?, paymentMethod: cod|cmi, promoCode?, note?, acceptTerms: true}` → `{ order, payment: null | { reference, form: { action, method, fields } } }` (le site soumet `form` vers la banque).
- Commandes : `GET /orders` (compte), `GET /orders/:code?email=`, `POST /orders/:code/cancel {email?}`, `POST /orders/:code/pay {email?}` (nouveau paiement carte), `GET /orders/:code/recu.pdf?email=`.
- `GET|POST|DELETE /wishlist[/:productId]`, `POST /products/:slug/reviews` (client livré uniquement), `GET|POST /quotes`, `GET /quotes/:id/pdf`.
- Paiements : `GET /api/payments/status/:reference?email=`.
- Admin (`/api/admin/supply`, catalogue : `can_manage_catalog` = éditeur ou commercial ; commandes : `can_manage_orders` = commercial) : catégories, produits, variantes (+ paliers), images, codes promo, ventes flash, villes de livraison, avis, commandes (`POST /orders/:code/status` : pending → confirmed → shipped → delivered, ou cancelled). Admin paiements : `GET /api/admin/payments`, `GET /:id/events`, `POST /:id/refund` (super administrateur).

## Site (wisal-front)

- `/supply` : catalogue rendu côté serveur (cache 1 min, repli vide si l'API ne répond pas), puces de catégories, filtres dans l'URL (recherche, catégorie, marque, prix max, en stock, en promotion), tri, pagination.
- `/supply/[slug]` : galerie, déclinaisons, tableau des prix dégressifs (palier en cours surligné), stock bas, ajout au panier, liste d'envies, avis (formulaire seulement pour un acheteur livré), JSON-LD `Product` + `AggregateOffer`.
- Panier en tiroir latéral, partagé par toute la rubrique ; jeton visiteur dans `localStorage`, envoyé en en-tête `X-Cart-Token` (jamais dans l'URL), fusionné à la connexion.
- `/supply/panier` : panier + commande sur une seule page (benchmark Dentaltix / Henry Schein), totaux toujours recalculés par l'API, ville → frais, code promo, paiement à la livraison ou carte, CGV obligatoires, devis PDF pour un client connecté.
- Carte : le formulaire signé renvoyé par l'API est posté vers la page du CMI ; `/paiement/ok` et `/paiement/echec` lisent le statut dans `GET /api/payments/status/:ref` (avec interrogation courte tant que le rappel serveur n'est pas arrivé) ; l'adresse de retour ne prouve rien.
- `/supply/commande/[code]` (titulaire ou email de la commande), `/supply/suivi`, `/espace/commandes` (commandes, liste d'envies, devis).

## Tests de bout en bout

- `/home/claude/tools/fake-cmi.mjs` : fausse passerelle 3D Pay Hosting qui vérifie la signature du formulaire, poste un rappel signé (hash ver3) puis renvoie le navigateur vers okUrl / failUrl.
- `/home/claude/tools/e2e-supply.mjs` : catalogue → fiche → panier → commande sans compte (COD, promo, livraison) → suivi par code + email (mauvais email refusé) → carte acceptée → carte refusée puis nouvel essai → panier visiteur fusionné à la connexion → espace Commandes. Passe en 390 et 1440 px.

## Choix structurants à valider

- **pdfkit** pour les reçus et devis (JavaScript pur, sans navigateur sans tête, maintenu, 0 vulnérabilité) plutôt que Puppeteer (lourd en mémoire sur le VPS) ou @react-pdf (plus lent, dépendances React côté API).
- **Montants en centimes entiers** dans toute la base.
- **Réservation du stock à la commande** (y compris carte) plutôt qu'au paiement.
- Nouvelles relations OpenFGA : `can_manage_orders` (commercial), `can_manage_payments` (super administrateur).

## Questions ouvertes (client / conseil)

1. Vendeur au lancement : Wisal ou All Medical Dental ? (raison sociale, ICE, RC, adresse pour les reçus — placeholders en attendant).
2. Prix affichés TTC : confirmer, et le traitement de la TVA sur les reçus (le reçu n'est pas une facture fiscale).
3. Contrat CMI du client : identifiants de test puis de production, et réponse attendue au rappel (`POSTAUTH` ou `APPROVED`).
4. Seuil de livraison gratuite (900 MAD repris d'allmedicaldental) et liste des villes/tarifs.
