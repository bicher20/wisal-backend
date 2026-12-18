# Backlog final (18/12/2026) — paiements CMI, TVA Supply, listes de l'équipe

Items de `BACKLOG-API.md` traités : #16/#23 (CMI Academy et « À la une »), #22 (packs de crédits par carte, côté site), #24/#28 (TVA Supply, devis admin), #25 (bons Lab pour l'équipe, filtre `type` des organisations), #26 (Career admin), #27 (sessions Academy admin), #29 (paiements : total et pagination). Migration unique `0029_backlog_final`.

## Paiement des formations Academy (#16)

- Réglage `academy.payments` : `{ online: true, waitlistPayHours: 48 }`. Paiement en ligne actif si `online` ET passerelle CMI configurée ; sinon comportement précédent (règlement direct à l'organisateur).
- Session (ou e-learning) payante : inscription au statut **`pending_payment`** — la place est réservée — et formulaire CMI renvoyé (`payment: { reference, form }`). Seul le rappel signé confirme (`confirmed`, `paidOnline = true`), puis lead CRM, emails participant/organisateur (mention « payé sur Wisal.ma »).
- Refus de la carte : la place reste réservée jusqu'à `paymentDueAt` ; nouveau paiement par `POST /api/academy/registrations/:id/pay` (un seul paiement en cours : l'ancien est annulé).
- Abandon : la tâche `payments-expire` expire les paiements puis appelle `expireUnpaidRegistrations` : inscription annulée, place rendue, liste d'attente promue.
- Liste d'attente d'une session payante : la personne promue passe en `pending_payment` avec un délai de 48 h (jamais après le début de la session) et un email « place réservée jusqu'au… ».
- Organisateur : peut confirmer une inscription en attente (règlement reçu hors ligne) — le paiement en cours est annulé. Annulation de session : inscriptions en attente annulées, paiements en cours annulés ; les inscriptions déjà payées sont **remboursées à la main** (admin Paiements, filtre « Inscription Academy »).
- Sécurité : nouveau crochet `canCapture` du module de paiement — une inscription annulée ou déjà réglée n'est **jamais capturée** (réponse `FAILURE`, pas de double débit).
- Remboursement constaté par le super administrateur → inscription annulée, place rendue.

## « À la une » acheté par l'annonceur (#23)

- Réglage `promotions.offers` : `[{ key, label, days, priceMad, priority }]`. Prix 0 = non vendu en ligne (défaut, comme les packs de crédits) ; l'équipe fixe les prix dans l'admin (Paramètres).
- `GET /api/promotions/offers` → `{ cardPayment, offers }` ; `POST /api/promotions/listings/:id/buy { offerKey }` (droit `can_edit` sur l'annonce) → `{ reference, form }` ; `GET /api/promotions/mine`.
- Paiement validé → promotion `sponsored` (priorité de la formule), début immédiat ou à la fin de la dernière période achetée (achats enchaînés). Refus si l'annonce n'est pas en ligne (`NOT_ELIGIBLE`) ou expire avant la fin (`LISTING_EXPIRES_SOON`). Remboursement → promotion terminée (`rembourse`).

## TVA Supply (#24/#28)

- `supply_products.vat_rate_bp` (points de base, 2000 = 20 %, défaut du réglage `supply.vat.defaultRateBp`) ; taux autorisés 0, 7, 10, 14, 20 %. Prix saisis **TTC**.
- Taux figé sur chaque ligne de commande et de devis. Ventilation `vat` (HT / TVA par taux / TTC) dans la commande, les totaux du panier et les devis ; remise répartie au prorata, livraison au taux `supply.vat.shippingRateBp` (20 %). **Confirmé par Marouane le 18/12 : 20 % sur tous les produits, prix TTC, même logique qu'allmedicaldental** ; le champ par produit reste disponible.
- Reçu et devis PDF : colonne TVA, « Total HT », « TVA x % », « Total TTC ». Vendeur par défaut : **ALL MEDICAL SARL AU** (RC Meknès 39985, ICE à compléter dans l'admin).
- Admin : `GET /api/admin/supply/quotes` (`q`, `status=valid|expired`, `page`, `pageSize` → `{ items, total }`), `GET /:id`, `GET /:id/pdf` — droit `can_manage_orders`.

## Listes de l'équipe

| Endpoint | Droit OpenFGA | Notes |
| --- | --- | --- |
| `GET /api/admin/lab/orders` (`status`, `labOrganizationId`, `q`, `page`, `pageSize`) | `can_supervise_lab` (moderator) | sans référence patient ni notes (loi 09-08) |
| `GET /api/admin/organizations?type=lab` | `can_moderate` | renvoie maintenant `{ items, total }` |
| `GET /api/admin/career/cv-unlocks`, `/recruiters` (`q`, `organizationId`, `page`, `pageSize`) | `can_supervise_career` (sales ou moderator) | candidat : prénom + initiale, métier, ville |
| `GET /api/admin/academy/sessions` (`when`, `status`, `courseId`, `q`, `limit`, `offset`) | `can_moderate` | toutes formations, compteurs et paiements |
| `GET /api/admin/payments` (`status`, `payableType`, `q`, `page`, `pageSize`) | `can_manage_orders` | `{ items, total, amountCents, page, pageSize }` |

Nouvelles relations dans `authz/model.fga` : `can_supervise_lab`, `can_supervise_career` (tests dans `model.fga.yaml`).

## Questions pour Marouane

1. ICE d'ALL MEDICAL à renseigner dans l'admin (Supply > Livraison, vendeur et TVA). TVA : 20 % confirmé.
2. Prix des formules « À la une » (7 et 30 jours prévues, prix à fixer) et des packs de crédits.
3. Formations : Wisal encaisse pour le compte de l'organisme — modalités de reversement et de remboursement (aujourd'hui manuels) à contractualiser.
