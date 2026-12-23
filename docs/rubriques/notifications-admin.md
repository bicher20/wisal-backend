# Notifications de l'équipe et « À la une » — contrats pour l'admin

Décisions de Marouane (17/12/2026) : notifications réglables par catégorie depuis l'admin, aucune adresse en dur ;
encart « À la une » séparé des résultats, sans fausser le tri organique.

## 1. Notifications de l'équipe — `/api/admin/team-notifications`

Droits : centre de notifications = tout membre de l'équipe (`can_access_admin`), **limité depuis le 23/12/2026 aux catégories que son rôle permet** (demandes, rappels en retard et messages : `can_manage_leads` ; modération : `can_moderate` ; remboursements : `can_manage_orders` ; résumés et alertes techniques : tous), liste, filtre, compteur `unread` et « tout lu » compris ; réglages, tests et journal = `can_manage_notifications` (**destinataires des catégories qui citent des membres : super admin seulement**, 403 `FORBIDDEN` sinon)
(nouveau droit de plateforme **`notifications_manager`**, aussi accordé aux super admins ; attribuable via `PUT /api/admin/staff/:id/access` et les rôles personnalisés).

Catégories : `new_lead` (Nouveaux leads), `overdue_callback` (Rappels en retard), `chat_message` (Messages du chat), `daily_summary` (Résumé quotidien).

| Méthode | Chemin | Corps / requête | Réponse |
|---|---|---|---|
| GET | `/settings` | — | `{ categories: [{ category, label, enabled, recipients: string[] }], warnings: Warning[] }` |
| PUT | `/settings/:category` | `{ enabled: boolean, recipients: string[] }` (emails valides, 20 max, minuscules, doublons retirés) | `{ category, label, enabled, recipients, warnings }` — 400 `VALIDATION_ERROR` avec `details[].path` = `["recipients", i]` |
| POST | `/settings/:category/test` | — | 202 `{ deliveries: [{ id, status, recipients, lastError }] }` — 409 `NO_RECIPIENTS` ; 429 au-delà de 5 tests / 10 min / membre |
| GET | `/feed` | `?category=&unread=true&limit=30&offset=0` | `{ items: [{ id, category, title, summary, link, payload, emailOutcome, createdAt, read, readAt }], unread }` |
| POST | `/feed/read` | `{ ids: uuid[] }` ou `{ ids: "all" }` | 204 |
| GET | `/deliveries` | `?category=&status=queued\|sent\|failed&from=&to=&limit=50&offset=0` | `{ items: [{ id, category, template, recipients, subject, status, attempts, maxAttempts, providerId, lastError, isTest, sentAt, lastAttemptAt, createdAt }], total, limit, offset }` |

`Warning = { category, label, reason: "disabled" | "no_recipients", message }` — aussi renvoyé par `GET /api/admin/overview` dans `notificationWarnings` (bandeau du tableau de bord).

`emailOutcome` d'un événement : `sent` | `skipped_disabled` | `skipped_no_recipients` (l'événement est conservé dans tous les cas).
`link` est un chemin de l'admin : `/crm/leads/<id>`, `/chat/<id>`, `/crm`.

Comportement :
- Catégorie désactivée ou sans destinataire → aucun email (pas même au commercial attribué), événement inscrit au centre.
- Nouveau lead : destinataires configurés + commercial attribué (si la catégorie envoie).
- Journal : une ligne par destinataire ; `attempts` incrémenté à chaque tentative (relances BullMQ, 5 au plus), `status` passe à `failed` à la dernière tentative.
- Compatibilité : tant que `notifications.team` n'a jamais été enregistré, l'ancien `leads.teamEmails` sert aux 4 catégories (la migration 0015 le recopie).
- Chaque modification et chaque test sont inscrits au journal d'audit (`notifications.team_updated`, `notifications.test_sent`).

Écran suggéré : 4 cartes (une par catégorie) avec interrupteur, champ de tags emails, bouton « Envoyer un test », bandeau d'avertissement ; onglets « Centre de notifications » (cloche + badge non lus) et « Historique des envois » (ProTable filtrable).

## 2. « À la une » — `/api/admin/promotions`

Droits : `can_manage_promotions` (commerciaux, modérateurs, super admins).

| Méthode | Chemin | Corps / requête | Réponse |
|---|---|---|---|
| GET | `/` | `?status=active\|paused\|ended&kind=sponsored\|editorial&listingId=&rubric=&live=true&limit=50&offset=0` | `{ items: [Promotion & { listing: { id, title, slug, rubric, city, status, expiresAt }, eligible, live, impressions, clicks }], total }` |
| POST | `/` | `{ listingId, kind, priority?: 1-10 (5), startsAt?: date (maintenant), endsAt: date, note? }` | 201 Promotion — 409 `NOT_ELIGIBLE` (annonce non publiée/expirée), 400 `INVALID_DATES` |
| PATCH | `/:id` | partiel `{ kind, priority, startsAt, endsAt, note, status: active\|paused\|ended }` | Promotion — 409 `PROMOTION_ENDED` pour réactiver une promotion terminée |
| DELETE | `/:id` | — | 204 |
| GET | `/:id/stats` | `?from=&to=` | `{ days: [{ day, impressions, clicks }], impressions, clicks }` |

`Promotion = { id, listingId, kind, priority, startsAt, endsAt, status, endedReason, note, createdById, createdAt, updatedAt }`.
`endedReason` : `expiree`, `annonce_indisponible` (tâche horaire `promotions-expire`), `manuel`.
Réglage `promotions.maxFeatured` (0 à 3, défaut 3) via `PUT /api/admin/settings/promotions.maxFeatured`.
Le raccourci de modération `POST /api/admin/moderation/listings/:id/feature { days, kind? }` crée une promotion (ou arrête les promotions si `days: null`).

## 3. Recherche publique (`GET /api/immo/listings`, aussi `/api/transfer/listings`)

- Nouveau champ `featured: ListingCard & { featured: true, featuredKind: "sponsored" | "editorial", promotionId }[]` — page 1 seulement (sinon `[]`).
- Les annonces à la une respectent **tous** les filtres ; `items` est strictement trié selon `sort` ; `total` et `pages` excluent les annonces de l'encart.
- Rotation pondérée par la priorité, stable pendant une minute (paramètre optionnel `seed` pour la fixer).
- `ListingCard.featured` vaut désormais `false` hors encart.

Mesure : `POST /api/promotions/events` (sans jeton CSRF, corps `text/plain` JSON pour `navigator.sendBeacon`) :
`{ events: [{ promotionId, type: "impression" | "click" }] }` (20 max) → 204. Compteurs agrégés par jour (heure du Maroc), aucune donnée visiteur.
