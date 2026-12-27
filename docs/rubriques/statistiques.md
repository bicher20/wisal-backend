# Statistiques : mesure d'audience, plan de marquage, écran admin, Search Console

Demande de Marouane (21/12/2026) : « mettre déjà ce qu'il faut pour le tracking des différents événements, et dédier une
partie du panel admin pour visualiser le trafic, le référencement, etc. ; s'inspirer des meilleurs ».
Agent STATISTIQUES — branches `feat/statistiques` (wisal-backend, wisal-front, wisal-admin) et wisal-deploy (service).

## 1. Benchmark et choix de l'outil

Critères : loi 09-08 **sans bandeau cookies** (mesure sans cookie ni identifiant stocké), **auto-hébergement** sur le VPS
(2 Go de RAM au plus en plus), licence compatible avec un usage commercial, **API** pour l'admin, événements et
entonnoirs, coût.

| Outil | Sans cookie | Auto-hébergé (ressources) | Licence | API pour l'admin | Événements / entonnoirs | Coût |
|---|---|---|---|---|---|---|
| **Umami 3** | oui (identifiant de visite haché, sel renouvelé) | oui : Node + **PostgreSQL** (déjà sur le serveur), ~200-400 Mo | **MIT** | oui (REST complète : stats, métriques, données d'événements, Core Web Vitals) | oui : propriétés d'événements, entonnoirs, parcours, revenus, **Core Web Vitals natifs** (v3) | 0 |
| Plausible CE | oui | oui mais **ClickHouse** + PostgreSQL (lourd pour 8-16 Go partagés) | AGPL-3.0 | API de stats ; *Sites API* exclue de CE | **entonnoirs, parcours et revenus exclus de CE** ([plausible.io/docs/self-hosting](https://plausible.io/docs/self-hosting)) | 0 (CE) |
| Matomo | possible (cookies désactivables) | PHP + MySQL/MariaDB (deuxième moteur de base à maintenir) | GPL-3.0 | oui | oui (entonnoirs en extension payante) | 0 + extensions |
| PostHog (auto-hébergé) | non par défaut | **4 vCPU, 16 Go de RAM minimum**, non supporté ([posthog.com/docs/self-host](https://posthog.com/docs/self-host)) | MIT (cœur) | oui | oui (très riche) | 0, mais serveur dédié |
| Google Analytics 4 | **non** (cookies `_ga`) → bandeau de consentement, transfert hors UE | non (service Google) | propriétaire | oui | oui | 0 |
| Google Search Console | sans objet (données Google, aucune donnée visiteur envoyée) | service Google | gratuit | **oui** (Search Analytics, sitemaps, inspection d'URL) | — | 0 |

**Choix : Umami 3 auto-hébergé + Google Search Console** (référencement). Umami est le seul à cocher toutes les cases
sur notre serveur : sans cookie, PostgreSQL déjà présent (base dédiée `umami`), MIT, API complète, et depuis la v3 les
Core Web Vitals et les revenus sont natifs. GA4 est écarté (bandeau obligatoire, données chez Google) ; Plausible CE
(ClickHouse, fonctions clés retirées de CE) et PostHog (16 Go) sont trop lourds pour le VPS. Inspirations reprises pour
l'écran : Plausible (une page lisible, listes à barres, comparaison de période en un clic), Umami (événements et
propriétés), GA4 (comparaison « période précédente / année précédente », entonnoirs par étapes), Search Console
(requêtes, pages, CTR, position, indexation).

## 2. Architecture

```
navigateur ──sendBeacon──▶ API Wisal  POST /api/stats/collect  ──▶ Umami (réseau Docker interne)  /api/send
                           (Zod strict, liste blanche, DNT,          ▲
                            équipe et exemples écartés)              │ lecture (clé d'API)
API (lead, commande, paiement…) ── événement serveur ────────────────┘
admin /statistiques ──▶ API /api/admin/stats/* ──▶ Umami (lecture) + base Wisal (leads, conversions) + Google Search Console
équipe ──▶ stats.wisal.ma (tableau Umami natif, Cloudflare Access)
```

- **Aucun script ni domaine tiers sur le site** : le site envoie à l'API Wisal (origine déjà autorisée par la CSP) ;
  la CSP du site est **inchangée**. Umami n'est pas exposé à Internet pour la collecte (plus sûr qu'un `/api/send`
  public : pas d'envoi forgé directement dans Umami, pas de contournement de la liste blanche). Seul le tableau natif
  est publié, sur `stats.wisal.ma` derrière Cloudflare Access (équipe).
- L'API transmet l'IP et le navigateur du visiteur à Umami (pays/ville, appareil, détection des robots) ; Umami ne
  conserve pas l'IP (identifiant de visite haché avec un sel renouvelé chaque mois).
- Les **conversions** sont envoyées par l'API après succès (réponse 2xx ou transaction validée) : non bloquables par
  un bloqueur de publicité, jamais en double, rattachées à la page d'origine (en-tête Referer) et à la même session
  Umami que les pages vues (même IP et navigateur).
- Configuration publique lue par le site (`GET /api/stats/config`, cache 5 min) : rien en dur côté site.

## 3. Plan de marquage

Source unique : `src/modules/stats/stats.catalog.ts` (liste blanche : un événement ou une propriété absents du
catalogue sont ignorés). Chaque événement se coupe dans **Admin → Statistiques → Réglages**.

### Événements du site (navigateur)

| Événement | Quand | Propriétés |
|---|---|---|
| (page vue) | chaque changement d'adresse (après rendu de la page) | adresse nettoyée (paramètres `utm_*`/`ref` seuls gardés, UUID/jetons remplacés), provenance, écran, langue |
| `recherche` | nouvelle combinaison terme + filtres sur une liste (Immobilier, Cession, Emploi, Formation, Laboratoires, Actualités, Équipement, Fournitures, Aménagement, Travaux) | rubrique, terme (nettoyé : e-mail/numéro → « [masqué] », 60 car.), **clés** des filtres (jamais leurs valeurs libres), ville, catégorie, nombre de résultats |
| `recherche_sans_resultat` | même recherche, 0 résultat | rubrique, terme, clés des filtres |
| `fiche_vue` | fiche affichée (annonce, cession, offre, formation, événement Campus, produit Équipement/Fournitures, pro Aménagement/Travaux, laboratoire, article/guide) | rubrique, catégorie, ville, type (transaction, contrat…), à la une, chemin de la fiche |
| `contact` | clic `tel:` / WhatsApp (`wa.me/<numéro>`) / `mailto:adresse`, numéro affiché à la demande, formulaire de contact ou de demande envoyé, conversation ouverte | rubrique, canal (`telephone`, `whatsapp`, `email`, `formulaire`, `messagerie`), fiche |
| `partage` | lien de partage (WhatsApp sans numéro, Facebook, LinkedIn, X, `mailto:?subject`), `data-stats="partage:copie"` | rubrique, réseau, fiche |
| `favori` | ajout / retrait d'un favori (Immobilier) ou d'une liste d'envies (Fournitures) | rubrique, action |
| `ajout_panier` | produit ajouté au panier | quantité |
| `simulation` | simulateur de financement réglé par le visiteur (une fois par affichage), estimation de cabinet calculée | rubrique, type |
| `etape_suivante` | clic sur une étape suivante proposée | rubrique de départ, étape choisie |
| `formulaire_commence` | première saisie dans un formulaire, une fois par affichage | rubrique, formulaire |
| `formulaire_abandonne` | page quittée après une première saisie, sans envoi réussi | rubrique, formulaire, numéro de la dernière étape vue |
| `video_lue` | vidéo lancée par le visiteur | rubrique, origine (youtube, vimeo, fichier) |
| `connexion` | connexion terminée | méthode (`mot_de_passe`, `code`, `google`) |
| (Core Web Vitals) | départ de la page, échantillon réglable | LCP, INP, CLS, FCP, TTFB (bibliothèque `web-vitals`, chargée après l'affichage) |

### Événements de l'API (conversions fiables)

| Événement | Déclencheur | Propriétés |
|---|---|---|
| `compte_cree` | inscription (mot de passe ou Google) | type de compte, méthode |
| `demande_envoyee` | **tout lead créé** (`createLead`, toutes rubriques et routes) | rubrique, type de demande, invité |
| `dossier_financement` | demande de financement | rubrique |
| `acces_dossier_cession` | demande d'accès à une data room | rubrique |
| `devis_demande` | devis Fournitures, projet Aménagement/Travaux | rubrique |
| `candidature_envoyee` | candidature | rubrique |
| `inscription_formation` | inscription à une session / formation | rubrique |
| `bon_de_travail` | bon de travail Lab | rubrique |
| `commande_creee` | commande Fournitures | mode de paiement |
| `paiement_reussi` | rappel CMI validé | objet payé, **revenu** (MAD) |
| `paiement_echoue` | refus, montant incohérent, non capturable | objet, motif technique |
| `annonce_soumise` | annonce / offre / formation / revente / fiche pro envoyée à la publication | rubrique |
| `alerte_creee` | alerte de recherche | rubrique |
| `projet_cree` | projet de cabinet créé | type, étapes gardées |
| `projet_etape` | étape marquée par le praticien (seulement si la marque change) | étape, marque (`in_progress`, `blocked` sans la raison, `done`, `skipped`, `rouverte`) |
| `projet_demande_rattachee` | demande ou commande rattachée à un projet, dès le formulaire ou ensuite | étape |
| `newsletter` | inscription à la lettre | — |

### 3 bis. Définition des indicateurs (27/12/2026)

Demandes d'exemple exclues partout. Un taux reste vide sous 10 demandes, sauf mention contraire.

| Indicateur | Définition exacte |
|---|---|
| Contacts (entonnoir) | évènements `contact` ; même visiteur, même page et même canal : un seul par demi-heure (« Afficher le numéro » puis « Appeler » = 1) |
| Leads (entonnoir) | demandes créées dans la période, base Wisal |
| Conversions (entonnoir) | parmi ces mêmes demandes, celles gagnées à ce jour ; commande de fournitures : commande non annulée. Le taux ne dépasse jamais 100 % ; il monte encore après la période (aucun minimum) |
| Conversion (CRM) | demandes de la période gagnées / gagnées + perdues, hors motifs « exclu de la conversion » (aucun minimum) |
| Premier contact moyen | moyenne des minutes **ouvrées** entre la création et le premier appel, e-mail ou WhatsApp **enregistré** par l'équipe (aucun minimum) |
| Rappel dans le délai | premier contact enregistré avant l'échéance / demandes contactées + demandes dont l'échéance est passée sans contact enregistré, sauf closes avant l'échéance (aucun minimum) |
| Demandes en retard | ouvertes, échéance passée, ni contact enregistré, ni étape qui vaut contact |
| Réponse des professionnels | transmissions d'aménagement et de travaux faites dans la période, suivies d'un devis ou d'un refus ; délai médian en heures |
| Réponse des partenaires | demandes dont la première transmission a été enregistrée dans la période, puis passées à « Devis / offre » ou « Gagné ». Le partenaire ne répond pas dans Wisal : c'est ce que l'équipe a constaté |
| Leads gagnés (rapport hebdomadaire) | gagnés dans la semaine, quelle que soit leur date d'arrivée ; aucun taux |
| Termes de recherche | seulement les termes vus au moins 3 fois ; les autres comptent dans les totaux |

Refus, Do Not Track et bloqueurs réduisent vues et contacts, jamais les demandes : « Leads / fiches vues » est donc surestimé.

### Règles de confidentialité

- **Terme cherché** : seul texte libre mesuré. E-mails et numéros masqués ; un nom tapé par erreur n'est ni affiché ni exporté sous 3 occurrences.
- **Aucune autre donnée personnelle** : ni nom, ni e-mail, ni téléphone, ni identifiant de compte, ni texte libre de
  formulaire. Triple filtre : le site n'envoie que des propriétés plates (e-mail / numéro écartés), l'API applique la
  liste blanche du catalogue (Zod strict sur le corps, valeurs validées une à une), Umami ne conserve pas l'IP.
- **Do Not Track / Global Privacy Control** respectés (navigateur et API), réglable.
- **Refus du visiteur** : `?mesure=off` sur n'importe quelle page (lien de la politique de confidentialité), gardé
  dans le stockage local (`wisal-stats-off`) ; `?mesure=on` pour reprendre.
- **Équipe Wisal connectée** jamais comptée (session de type « équipe » vérifiée en base) ; lien « Ne pas compter ce
  navigateur » dans Statistiques → Réglages pour les visites sans connexion.
- **Fiches d'exemple** jamais comptées (repère rendu par le serveur + contexte de la fiche ; réglable).
- **Domaines mesurés** réglables : une copie ou la recette sur un autre domaine n'alimente pas les chiffres.
- Conservation **25 mois** (réglable) : purge nuitière de la base Umami (`UMAMI_DATABASE_URL`).
- Texte des pages légales : fourni à l'agent JURIDIQUE-CONTACT (`swarm/stats/COORDINATION.md`).

## 4. Écran admin « Statistiques »

Droit OpenFGA **`can_view_stats` = commerciaux + modération (super admins inclus)** ; réglages : `can_manage_settings`
(super admin). Menu « Statistiques », période (aujourd'hui, 7 j, 30 j, 90 j, 12 mois, personnalisée), comparaison
(période précédente, année précédente, aucune), onglet et période dans l'adresse (lien partageable), « Actualiser »
(vide le cache), export CSV par onglet (tracé dans le journal d'audit), lien vers le tableau Umami natif.

| Onglet | Contenu |
|---|---|
| Vue d'ensemble | visiteurs, visites, pages vues, rebond, durée, visiteurs en direct (avec variation) ; courbe avec période comparée ; canaux, sites référents, pages, pages d'entrée, appareils, pays, villes, navigateurs, systèmes, campagnes |
| Entonnoirs | par rubrique : fiches vues → contacts → leads → conversions (vues/contacts : Umami ; leads/conversions : base Wisal, exacts même si la mesure est coupée) ; projets de cabinet : créés, étapes commencées, abandonnées (définitions : `projet-cabinet.md`) |
| Contenus | fiches les plus consultées, par rubrique, toutes les pages, pages de sortie |
| Événements | tous les événements du plan avec évolution ; un événement du catalogue à 0 reste affiché (marquage cassé visible) |
| Recherche interne | volume, part sans résultat, **termes sans résultat (opportunités SEO/contenu)**, termes, rubriques, filtres |
| Performances | LCP, INP, CLS, FCP, TTFB au 75ᵉ centile avec note (Bon / À améliorer / Mauvais, icône + libellé), pages les plus lentes, par appareil |
| Référencement | Search Console : clics, impressions, CTR, position (comparés), courbe, requêtes, pages, plans du site, indexation des pages principales (inspection d'URL) ; guide pas à pas si non connecté |
| Réglages | activation, pages vues, DNT, équipe, exemples, Core Web Vitals (échantillon), domaines, événements coupés, conservation, cache, propriété Search Console, rapport hebdomadaire ; état des connexions, santé de la collecte (7 jours), plan de marquage |

États « non connecté » explicites (Umami non configuré, clé refusée, injoignable ; Search Console non configurée, clé
illisible, accès non donné au compte de service…) : jamais d'erreur brute.

**Rapport hebdomadaire** (Automatisations) : visiteurs, pages vues (avec variation), première source et clics Google
ajoutés quand la mesure est connectée (réglable).

## 5. Contrat d'API

Public (monté avant la protection CSRF, comme la mesure « À la une ») :

| Méthode | Chemin | Corps / réponse |
|---|---|---|
| GET | `/api/stats/config` | `{ enabled, pageviews, webVitals, webVitalsSamplePct, respectDoNotTrack, excludeExamples, events[] }` |
| POST | `/api/stats/collect` | texte JSON strict `{ t: 'pageview'\|'event'\|'vitals', u, r?, s?, l?, n?, d?, x?, v? }` → 204 (400 si invalide) ; 240/min par IP |

Admin (`/api/admin/stats`, `can_view_stats`, requêtes Zod strictes `from`, `to` (AAAA-MM-JJ, 400 jours max), `compare`) :
`GET /status`, `/overview`, `/events`, `/funnels`, `/content`, `/search`, `/vitals`, `/search-console`,
`GET /export?section=…` (CSV), `POST /refresh`, `PUT /settings` (`can_manage_settings`, réglage `stats.tracking`).
Une source absente renvoie `200 { connected: false, reason }`.

## 6. Variables d'environnement (Dokploy, jamais dans le code)

| Variable | Rôle |
|---|---|
| `UMAMI_URL` | adresse interne d'Umami (`http://umami:3000`) ; vide = mesure coupée |
| `UMAMI_API_KEY` (ou `UMAMI_USERNAME` + `UMAMI_PASSWORD`) | lecture des statistiques (clé créée dans Umami → Réglages → Clés d'API) |
| `UMAMI_WEBSITE_ID` | facultatif : sinon le site est retrouvé (ou créé) par domaine |
| `UMAMI_DASHBOARD_URL` | lien vers `https://stats.wisal.ma` |
| `UMAMI_DATABASE_URL` | purge selon la durée de conservation |
| `GOOGLE_SEARCH_CONSOLE_CREDENTIALS` | clé JSON du compte de service (JSON ou base64) |

## 7. Guide : connecter Google Search Console (à faire par Marouane, une fois)

1. **Propriété** : [search.google.com/search-console](https://search.google.com/search-console) → Ajouter une propriété →
   **Domaine** : `wisal.ma`. Copier l'enregistrement TXT proposé dans Cloudflare (DNS de wisal.ma, « DNS uniquement »),
   puis « Valider » (quelques minutes).
2. **Plan du site** : dans la propriété, Sitemaps → `https://wisal.ma/sitemap.xml`.
3. **Compte de service** : [console.cloud.google.com](https://console.cloud.google.com) (projet Google Cloud de Wisal) →
   API et services → Bibliothèque → activer **Google Search Console API** ; IAM et administration → Comptes de service
   → Créer (`wisal-statistiques`, aucun rôle) → onglet Clés → Ajouter une clé → **JSON** (fichier téléchargé).
4. **Accès** : Search Console → Paramètres → Utilisateurs et autorisations → Ajouter un utilisateur : l'adresse
   `client_email` du fichier (…@….iam.gserviceaccount.com), autorisation **Restreint** (lecture seule).
5. **Dokploy** : application Wisal → Environment → `GOOGLE_SEARCH_CONSOLE_CREDENTIALS` = contenu complet du fichier
   JSON (une ligne) ou son encodage base64 → Deploy. Supprimer le fichier téléchargé ; ne jamais l'envoyer par e-mail
   ni dans une discussion. L'écran Référencement affiche alors les données (2-3 jours de décalage chez Google).

Les données de Google ne sont lues qu'en lecture seule (portée `webmasters.readonly`), mises en cache 6 h (réglable),
inspection d'URL limitée aux N pages principales (20 par défaut, cache 24 h : quota Google de 2 000/jour).

## 8. Tests

- API : `tests/stats/stats.test.ts` (faux Umami et faux Google) : liste blanche et nettoyage, aucune PII transmise
  (contrôle positif), DNT/GPC, équipe, exemples, domaine, conversion forgée refusée, réglages, Core Web Vitals,
  Zod strict, droits `can_view_stats` (commercial, modération oui ; rédacteur, praticien non), états non connectés,
  cache, CSV, Search Console (assertion signée, 403 → `no_access`), rapport hebdomadaire, purge.
- OpenFGA : `authz/model.fga.yaml` (can_view_stats).
- Site : `src/lib/stats/__tests__` (envois, refus, DNT/GPC, exemples, Core Web Vitals, liens de contact/partage,
  actions de l'API, aucune PII).
- Admin : `src/__tests__/statistiques.test.tsx` (droits du menu, onglets, états non connectés).
- e2e : `e2e/e2e-statistiques.mjs` + `e2e/fake-umami.mjs` (parcours visiteur réel → événements attendus sans PII ;
  DNT, refus, exemples → rien ; écran Statistiques des 8 onglets, mobile sans débordement, axe-core sans violation grave).

## 9. Choix tranchés (à valider par Marouane)

- **Umami 3** plutôt que Plausible CE / Matomo / PostHog / GA4 (tableau § 1).
- **Collecte via l'API Wisal** au lieu du script et du `/api/send` publics d'Umami : CSP inchangée, liste blanche et
  exclusion de l'équipe appliquées côté serveur, Umami non exposé pour la collecte (seul le tableau, sous Access).
- **Sel renouvelé chaque mois** (réglage par défaut d'Umami) : visiteurs uniques mensuels exacts ; `SALT_ROTATION=day`
  possible si le conseil juridique préfère un identifiant quotidien (moins de précision sur 30 jours).
- **Droit `can_view_stats` = commerciaux + modération** ; les rédacteurs n'y ont pas accès (voir question).
- **Conversion** de l'entonnoir = lead gagné dans le CRM (+ commandes pour les Fournitures).
- Conservation **25 mois** (usage courant des mesures d'audience exemptées en Europe), réglable.

## 10. Questions

- Les **rédacteurs** (contenus/SEO) doivent-ils voir l'onglet Référencement ? Prudence : non par défaut ; il suffit
  d'ajouter `or editor` à `can_view_stats` dans `authz/model.fga`.
- Texte légal « Mesure d'audience » : à faire relire par le conseil avec le reste (loi 09-08, déclaration CNDP).
