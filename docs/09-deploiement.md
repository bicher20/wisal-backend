# Déploiement de Wisal sur wisal.ma (Dokploy sur netcup)

> **Décision du 18/12/2026 (Marouane, option B)** : le serveur netcup dédié à Wisal est piloté par **Dokploy**. Pour publier un changement : on pousse sur GitHub, puis on clique sur **Deploy** dans Dokploy. Les clés (Resend, Google, CMI, jetons internes) se saisissent dans l'interface Dokploy, jamais dans le code ni dans un chat.
>
> Ce guide est écrit pour être suivi **sans être développeur**, dans l'ordre. Chaque section se termine par un contrôle « ✅ ». Toutes les valeurs montrées sont **factices**.

Sommaire : 1. Architecture · 2. Commander le serveur · 3. DNS Cloudflare · 4. Préparer le serveur · 5. Installer et sécuriser Dokploy · 6. Connecter GitHub · 7. Créer les services · 8. Variables à saisir · 9. Premier déploiement · 10. Vérifications J0 · 11. Publier un changement · 12. Retour arrière · 13. Sauvegardes et restauration · 14. Journaux, supervision, mises à jour · 15. Carte de secours et Photon · 16. Points à vérifier sur le serveur réel · 17. Recette · Annexe A (ancienne voie Caddy)

---

## 1. Architecture

Dokploy installe sur le serveur un panneau web, **Traefik** (le « portier » HTTPS : il reçoit tout le trafic sur 80/443 et obtient les certificats Let's Encrypt) et Docker Swarm. Wisal y est découpé en **trois services Dokploy**, un par dépôt GitHub :

| Service Dokploy | Type | Dépôt GitHub | Contenu |
|---|---|---|---|
| **wisal** | Compose | `bicher20/wisal-backend` (fichier `deploy/dokploy/docker-compose.yml`) | api, worker, PostgreSQL + PostGIS, Redis, OpenFGA, ClamAV, Photon (secours, éteint par défaut), serveur de fichiers `statique` (media + tuiles), `sauvegarde` |
| **wisal-front** | Application (Dockerfile) | `bicher20/wisal-front` | le site public |
| **wisal-admin** | Application (Dockerfile) | `bicher20/wisal-admin` | le back-office |

Le routage public (quel nom va vers quel service, en-têtes de sécurité, liste d'IP de l'admin, limites) est dans **un seul fichier**, `deploy/dokploy/traefik/wisal.yml`, copié une fois dans Dokploy (section 7.4). Il remplace l'ancien `Caddyfile`.

| Adresse | Service | Protections |
|---|---|---|
| `https://wisal.ma` | wisal-front | en-têtes de sécurité, **limite de débit par IP** (50 req/s, pointes 150), compression ; `/api/revalidate` refusée depuis Internet (403) |
| `https://www.wisal.ma` | redirection 301 vers `https://wisal.ma` | |
| `https://api.wisal.ma` | api (`wisal-api:4000`) | en-têtes, **envois limités à 110 Mo** (POST/PUT/PATCH), `/api/admin/*` soumis à la liste d'IP facultative |
| `https://admin.wisal.ma` | wisal-admin | en-têtes, **liste d'IP facultative**, `X-Robots-Tag: noindex` |
| `https://media.wisal.ma` | statique (photos publiques uniquement) | en-têtes ; CSP `sandbox` et cache 1 an posés par le serveur statique |
| `https://tiles.wisal.ma` | statique (carte PMTiles) | en-têtes ; CORS limité aux origines Wisal, requêtes Range, jamais compressé |
| `https://deploy.wisal.ma` | panneau Dokploy | sous-domaine dédié, double authentification, option liste d'IP / Cloudflare Access (section 5) |

**Pourquoi trois services et pas un seul Compose ?** Dokploy relie un service à **un** dépôt. Le site et l'admin vivent dans leurs propres dépôts : en faire des « Applications » leur donne chacune un bouton Deploy, un déploiement automatique facultatif à chaque push, un historique et un retour automatique à la version précédente si la nouvelle ne démarre pas (section 7.3). La pile de l'API reste un Compose, car elle a besoin de ce que seul un Compose exprime : réseau interne sans Internet pour les bases, ordre de démarrage, durcissement (`read_only`, `cap_drop`), volumes partagés.

**Pourquoi un fichier Traefik plutôt que l'onglet « Domains » de Dokploy ?** L'onglet Domains ne permet pas d'attacher nos protections (liste d'IP, limite de débit, refus de `/api/revalidate`, limite de taille). Un fichier à notre nom (`wisal.yml`) n'est jamais réécrit par Dokploy (qui gère ses propres fichiers `<appName>.yml` et `middlewares.yml`), se relit dans GitHub comme l'ancien Caddyfile et est vérifié automatiquement (`deploy/dokploy/tests/verifier-config.py`). **Ne saisissez donc aucun domaine dans les onglets « Domains »** des trois services.

**Limites de taille** : Traefik limite les envois vers l'API à 110 Mo, sur les seules méthodes d'écriture — sa mise en tampon s'applique aussi aux réponses et casserait les téléchargements en flux. Pour le site et l'admin, la limite est celle de Next.js (1 Mo par action serveur) : un tampon Traefik y retarderait l'affichage progressif des pages. L'API garde ses propres limites (`express.json` 200 ko, fichiers bornés un par un par multer).

**Réseaux** : PostgreSQL, Redis et OpenFGA sont sur un réseau Docker **interne** (sans Internet, invisible de Traefik) ; seuls l'API, le worker et la sauvegarde y accèdent. Le site et l'admin joignent l'API par le réseau de Dokploy (`http://wisal-api:4000`). Aucun port n'est publié, sauf ceux de Traefik (80/443).

**Autorisations (OpenFGA)** : à **chaque démarrage**, l'API publie automatiquement le modèle d'autorisation du dépôt (`authz/model.json`) s'il a changé, puis démarre avec cette version (script `scripts/authz-sync.ts`, idempotent ; le worker retrouve la même version). Il n'y a **plus rien à recopier** après une mise à jour qui touche aux droits (ce qui provoquait « Accès refusé » dans l'admin).

**Adresse IP des visiteurs** : Traefik est le seul proxy devant l'API (`TRUST_PROXY_HOPS=1`, imposé par le compose). Les rendus serveur du site s'identifient par le jeton `API_INTERNAL_TOKEN` et ne comptent pas dans la limite globale de l'API.

### Vidéos de la médiathèque (ffmpeg)
L'image de l'API (Dockerfile) installe **ffmpeg** : les vidéos courtes envoyées dans Contenus > Médiathèque y sont compressées
(MP4 H.264, 30 s et 20 Mo au plus, sans son, affiche WebP). Rien à installer sur le serveur. Le dossier temporaire de l'API
(`tmpfs /tmp`) est porté à 256 Mo pour contenir le fichier reçu et sa version compressée ; la mémoire n'est prise que pendant un envoi.
Vérification après déploiement : `docker compose exec api ffmpeg -version`.

### PDF (qpdf) et stockage léger
L'image de l'API installe aussi **qpdf** (paquet Debian officiel, Apache 2.0) : les PDF envoyés (CV, data room, devis,
pièces de financement) sont optimisés sans perte de lisibilité (photos internes réduites, flux recompressés, linéarisés) ;
un PDF signé ou chiffré n'est jamais modifié. Ghostscript n'est **pas** installé (failles fréquentes sur des fichiers
hostiles, licence AGPL) : voir `docs/rubriques/stockage.md`. Vérification : `docker compose exec api qpdf --version`.
Réglages (qualité, tailles maximales, durées de conservation) : admin → Paramètres → **Stockage**, qui affiche aussi l'espace occupé par rubrique.
Après la première mise en production de cette version, reprendre une fois les fichiers existants (idempotent, simulation sans `--appliquer`) :
`docker compose exec api node dist/scripts/stockage-reprise.js --appliquer`.

### Cache des images du site
Le site (`wisal-front`) calcule les tailles d'écran des photos à la demande et les garde dans son cache disque
(`.next/cache/images`), plafonné à **2 Go** (`images.maximumDiskCacheSize`, `next.config.ts`) ; sans ce plafond, Next.js
s'autorise jusqu'à 50 % de l'espace libre du serveur. Les images les moins demandées sont effacées d'abord ; rien à faire.

## 2. Commander le serveur netcup

> Décision du 17/12/2026 : **netcup GmbH** (Allemagne), serveur **dédié à Wisal** (séparé d'allmedicaldental). Le domaine wisal.ma reste chez Capconnect ; son DNS est chez Cloudflare (décision du 18/12 11:55).

| Offre (relevé du 17/12/2026, 12 mois, HT/mois) | vCPU | RAM | Disque | € HT |
|---|---|---|---|---|
| VPS 1000 G12.5 | 4 | 8 Go | 128 Go | 14,50 |
| **VPS 2000 G12.5 (choisi)** | 8 | 16 Go | 256 Go | 26,92 |

Source : [netcup — VPS](https://www.netcup.com/en/server/vps). Dokploy demande au minimum 2 Go de RAM et 30 Go de disque ([installation Dokploy](https://docs.dokploy.com/docs/core/installation)) ; la pile Wisal (ClamAV ~2,5 Go en pointe, PostgreSQL, construction des images du site et de l'admin sur le serveur) tient largement dans 16 Go.

1. Commander le **VPS 2000 G12.5**, 12 mois, emplacement **Nuremberg** (Allemagne, UE). Ne jamais choisir « No preference » : l'emplacement ne se change plus après la commande et sert à la déclaration CNDP. Éviter Manassas (États-Unis) et Singapour. Réseau : **IPv4 + IPv6**.
2. Panneau netcup **SCP** → *Media* → *Images* : installer **Ubuntu 24.04 LTS** et **déposer votre clé SSH publique** (pas de mot de passe root). Si vous n'avez pas de clé : sur votre ordinateur, `ssh-keygen -t ed25519` (avec une phrase de passe), puis copier le contenu du fichier `~/.ssh/id_ed25519.pub`.
3. SCP → *Firewall* : n'autoriser en entrée que **22/tcp, 80/tcp, 443/tcp et 443/udp**. C'est ce pare-feu réseau qui garde le port 3000 du panneau fermé (Docker contourne le pare-feu interne ufw pour les ports qu'il publie).
4. SCP : faire un **instantané** (snapshot) juste après l'installation.
5. Noter l'**adresse IPv4** du serveur (appelée `IP_DU_SERVEUR` ci-dessous).

> **CNDP** : les données sont hébergées en Allemagne (UE) chez netcup GmbH. Le client déclare ce transfert hors du Maroc (loi 09-08) ; à faire confirmer par son conseil.

✅ `ssh root@IP_DU_SERVEUR` ouvre une session sans demander de mot de passe.

## 3. DNS chez Cloudflare (à créer AVANT d'installer les domaines)

Cloudflare → wisal.ma → *DNS* → *Records* → *Add record*. **Proxy status : « DNS only » (nuage gris) pour toutes ces lignes au départ** : Traefik obtient lui-même les certificats Let's Encrypt et voit la vraie adresse IP des visiteurs (limite de débit, liste d'IP de l'admin). TTL : Auto.

| Type | Name | Content | Proxy |
|---|---|---|---|
| A | `@` | IP_DU_SERVEUR | DNS only |
| A | `www` | IP_DU_SERVEUR | DNS only |
| A | `api` | IP_DU_SERVEUR | DNS only |
| A | `admin` | IP_DU_SERVEUR | DNS only |
| A | `media` | IP_DU_SERVEUR | DNS only |
| A | `tiles` | IP_DU_SERVEUR | DNS only |
| A | `deploy` | IP_DU_SERVEUR | DNS only (voir 5.4 pour l'option Cloudflare Access) |
| CAA | `@` | flags `0`, tag `issue`, value `letsencrypt.org` | — |

Les enregistrements **Resend** (`resend._domainkey.mail`, `rsend.mail`, `send.mail`, `_dmarc`) sont en place depuis le 18/12 : ne pas y toucher. Pas d'enregistrement AAAA au départ (une IPv6 mal configurée fait échouer les certificats) ; on les ajoutera après vérification.

Vérifier depuis votre ordinateur : `nslookup api.wisal.ma 1.1.1.1` doit afficher IP_DU_SERVEUR.

✅ Les 7 noms répondent avec l'IP du serveur. **Ne pas faire la section 7.4 avant** : un nom routé avant que son DNS pointe vers le serveur n'obtient pas de certificat ([Dokploy — Domains & Traefik](https://docs.dokploy.com/docs/core/troubleshooting/domains)).

## 4. Préparer le serveur (durcissement)

Le script **`deploy/bootstrap-ubuntu.sh`** (idempotent : on peut le relancer) fait tout le durcissement puis installe Dokploy :

- utilisateur `wisal` (sudo, clé SSH reprise de root) ; SSH **par clé uniquement**, root interdit, 3 essais, seules les redirections locales permises (tunnel du panneau) ;
- pare-feu **ufw** : 22, 80, 443 (+ 443/udp pour HTTP/3) ; **le port 3000 n'est pas ouvert** ;
- **fail2ban** (SSH, et récidivistes bannis une semaine) ; **mises à jour de sécurité automatiques** (unattended-upgrades) ;
- Docker Engine depuis le dépôt officiel Docker ; swap 4 Go ; journaux limités ; dossiers `/srv/wisal/maps` (carte) et `/srv/wisal/externe` (sauvegardes) ;
- avec `--dokploy` : installation **officielle** de Dokploy (`curl -sSL https://dokploy.com/install.sh | sh`, [documentation](https://docs.dokploy.com/docs/core/installation)) ; le script est d'abord téléchargé dans `/root/dokploy-install.sh` (lisible) puis exécuté ;
- avec `--nfs-sauvegardes ADRESSE:/chemin` : montage de netcup **Storage Space** pour les sauvegardes (section 13.2).

Depuis votre ordinateur, dans le dossier du dépôt wisal-backend :

```bash
scp deploy/bootstrap-ubuntu.sh root@IP_DU_SERVEUR:/root/
ssh root@IP_DU_SERVEUR
bash /root/bootstrap-ubuntu.sh --dry-run --dokploy     # affiche ce qui serait fait, sans rien changer
bash /root/bootstrap-ubuntu.sh --dokploy               # applique (5 à 10 minutes)
```

**Sans fermer cette session root**, ouvrir un second terminal et vérifier : `ssh wisal@IP_DU_SERVEUR`. Si cela échoue, corriger depuis la session root encore ouverte (ou la console du SCP netcup).

✅ `ssh wisal@IP_DU_SERVEUR` fonctionne ; `ssh root@IP_DU_SERVEUR` est refusé ; `sudo ufw status` montre 22, 80, 443.

## 5. Installer et sécuriser le panneau Dokploy

Oui, le panneau a **son propre sous-domaine** (`deploy.wisal.ma`) : c'est la condition pour fermer le port 3000 et le servir uniquement en HTTPS.

### 5.1 Premier accès par tunnel SSH (le port 3000 reste fermé au public)

Sur votre ordinateur, laisser tourner :

```bash
ssh -N -L 3000:127.0.0.1:3000 wisal@IP_DU_SERVEUR
```

puis ouvrir **http://localhost:3000**. **Créer immédiatement le compte administrateur** (le premier compte créé devient propriétaire du panneau) : adresse e-mail de Marouane, mot de passe long et unique (gestionnaire de mots de passe).

### 5.2 Double authentification (obligatoire)

Dokploy → **Settings → Profile** → section **2FA** → activer, scanner le QR code avec une application d'authentification, confirmer avec un code, puis **ranger les codes de secours** hors du serveur ([Dokploy — Account Security](https://docs.dokploy.com/docs/core/account-security)). Recommandé en plus : une **passkey** (Touch ID, Windows Hello, clé de sécurité). Dokploy n'impose pas la 2FA à tous : chaque membre ajouté doit l'activer lui-même ; ne donner le rôle Admin qu'à Marouane.

### 5.3 Domaine du panneau et fermeture du port 3000

1. Dokploy → **Web Server** → **Server Domain** : `deploy.wisal.ma`, e-mail Let's Encrypt (une adresse lue régulièrement), certificat **Let's Encrypt** → Save. (Le DNS `deploy` doit déjà pointer vers le serveur, section 3.)
2. Ouvrir **https://deploy.wisal.ma** et se connecter (avec la 2FA).
3. **Seulement une fois connecté par https://deploy.wisal.ma** : Web Server → **Disable Port 3000** ([Dokploy — Installation](https://docs.dokploy.com/docs/core/installation), [Web Server](https://docs.dokploy.com/docs/core/web-server)). Le tunnel SSH n'est plus nécessaire.

En cas de perte d'accès (domaine du panneau cassé) : `ssh wisal@IP_DU_SERVEUR`, republier le port avec
`sudo docker service update --publish-add "published=3000,target=3000,mode=host" dokploy`
(inverse de la commande documentée `--publish-rm "published=3000,target=3000,mode=host"`), puis revenir par le tunnel 5.1.

### 5.4 Restreindre l'accès au panneau (choisir une option)

- **Option A — adresse IP fixe** (bureau) : dans *Traefik File System* (section 7.4), fichier `dynamic/wisal.yml`, dupliquer le middleware `wisal-admin-ip` sous le nom `wisal-panneau-ip` avec vos adresses ; puis dans `dynamic/dokploy.yml`, ajouter `middlewares: [wisal-panneau-ip@file]` au routeur HTTPS du panneau. ⚠️ Dokploy peut réécrire `dokploy.yml` si l'on change le domaine du panneau : revérifier après un tel changement.
- **Option B — Cloudflare Access** (si l'IP change souvent) : passer **uniquement** l'enregistrement `deploy` en « Proxied » (nuage orange) ; Cloudflare → SSL/TLS → **Full (strict)** (sans effet sur les enregistrements « DNS only ») ; Cloudflare **Zero Trust → Access → Applications → Self-hosted** : domaine `deploy.wisal.ma`, politique « Allow » limitée à l'e-mail de Marouane (code à usage unique par e-mail). Pour qu'on ne puisse pas contourner Access en visant directement l'IP du serveur, ajouter au routeur du panneau (dans `dokploy.yml`, comme l'option A) le middleware prêt à l'emploi **`wisal-panneau-cloudflare@file`** (plages IP officielles de Cloudflare). Si le déploiement automatique sur push est activé un jour, créer une seconde application Access « Bypass » pour le chemin `deploy.wisal.ma/api/deploy` (appels de GitHub).
- **Socle dans tous les cas** : 2FA, port 3000 fermé, mises à jour de Dokploy (section 14).

✅ https://deploy.wisal.ma demande mot de passe + code 2FA ; `http://IP_DU_SERVEUR:3000` ne répond pas depuis l'extérieur.

## 6. Connecter GitHub

Dokploy → **Git** → **GitHub** → type de compte **Personal Account** (les dépôts sont sous `bicher20`) → **Create GitHub App** (nom par ex. `Dokploy-Wisal`) → **Install** → **Only select repositories** : `wisal-backend`, `wisal-front`, `wisal-admin` → **Install & Authorize** ([Dokploy — GitHub](https://docs.dokploy.com/docs/core/github)). Dokploy clone alors les dépôts privés sans clé à gérer.

✅ Les trois dépôts apparaissent dans la liste lors de la création d'un service.

## 7. Créer les services

Dokploy → **Projects** → **Create Project** : nom `Wisal`.

### 7.1 Compose « wisal » (API et données)

*Create Service* → **Compose** → nom `wisal` → onglet **General** :
- Provider **GitHub**, dépôt `wisal-backend`, branche `main` ;
- **Compose Path** : `./deploy/dokploy/docker-compose.yml` ; type **Docker Compose** (pas Stack) ;
- **Autodeploy : désactivé** (on déploie en cliquant, après la CI verte) ;
- onglet **Advanced** : ne **pas** activer *Isolated Deployment* ; onglet **Domains** : **vide**.

### 7.2 Application « wisal-front » (site)

*Create Service* → **Application** → nom `wisal-front`, **App Name : `wisal-front` exactement** (effacer le suffixe aléatoire proposé : c'est le nom que Traefik et le worker utilisent).
- General : Provider GitHub, dépôt `wisal-front`, branche `main` ; **Build Type : Dockerfile**, Dockerfile Path `Dockerfile`, Docker Context Path `.` ; Autodeploy : désactivé (activable plus tard).
- Environment → **Build-time Arguments** et **Environment** : section 8.2.
- Domains : **vide**.

### 7.3 Application « wisal-admin » (back-office)

Comme 7.2 avec le dépôt `wisal-admin`, **App Name : `wisal-admin` exactement**, variables de la section 8.3.

**Pour les deux applications** — Advanced → *Cluster Settings* → *Swarm Settings* → **Update Config**, coller :

```json
{ "Parallelism": 1, "Delay": 10000000000, "FailureAction": "rollback", "Monitor": 60000000000, "Order": "start-first" }
```

Effet : la nouvelle version démarre **avant** l'arrêt de l'ancienne (pas de coupure), et si elle ne devient pas « healthy » (sonde `/connexion` déjà inscrite dans les images), Docker revient seul à la version précédente ([Dokploy — Rollbacks](https://docs.dokploy.com/docs/core/applications/rollbacks), [Advanced](https://docs.dokploy.com/docs/core/applications/advanced)). Advanced → *Resources* : Memory Limit `805306368` (768 Mo) pour le site, `536870912` (512 Mo) pour l'admin (Dokploy attend des octets).

### 7.4 Fichier de routage Traefik

Dokploy → **Traefik File System** (`/dashboard/traefik`) → dossier **dynamic** → nouveau fichier **`wisal.yml`** → coller le contenu de [`deploy/dokploy/traefik/wisal.yml`](../deploy/dokploy/traefik/wisal.yml) (bouton « Raw » sur GitHub, tout sélectionner) → **Save**. Traefik le relit seul. À refaire **à chaque modification** de ce fichier dans le dépôt (rare : changement d'IP autorisées, nouveau sous-domaine).

Liste d'IP de l'admin (facultative) : dans ce fichier, middleware `wisal-admin-ip`, remplacer `"0.0.0.0/0"` et `"::/0"` par vos adresses (ex. `"196.200.1.2/32"`). S'applique à `admin.wisal.ma` **et** à `/api/admin/*` ; les autres reçoivent **403**.

✅ (après le premier déploiement, section 9) `https://wisal.ma` affiche le site avec un cadenas valide.

## 8. Variables à saisir

Règles : chaque **secret** se génère sur votre ordinateur avec `openssl rand -hex 32` (64 caractères), **un différent par variable**, et se colle directement dans Dokploy (jamais dans un e-mail, un chat, un ticket ou un fichier du dépôt). Modèle complet à copier-coller, avec des valeurs factices à remplacer : [`deploy/dokploy/env.exemple`](../deploy/dokploy/env.exemple). Après toute modification d'une variable : **Deploy** du service concerné.

### 8.1 Compose « wisal » → onglet Environment

| Variable | Rôle | Où l'obtenir | Exemple factice |
|---|---|---|---|
| `WISAL_DOMAIN` | domaine principal (adresses de l'API, du site, des médias) | fixe | `wisal.ma` |
| `POSTGRES_PASSWORD` | mot de passe de la base | `openssl rand -hex 32` | `3f9a…` (64 car.) |
| `REDIS_PASSWORD` | mot de passe de Redis (files de tâches) | `openssl rand -hex 32` | `b81c…` |
| `OPENFGA_PRESHARED_KEY` | clé entre l'API et le moteur d'autorisations | `openssl rand -hex 32` | `0d4e…` |
| `JWT_SECRET` | signature des sessions (le changer déconnecte tout le monde) | `openssl rand -hex 32` | `9a7b…` |
| `TOKEN_PEPPER` | hachage des codes et des sessions (**ne jamais changer**, sauf fuite : invalide aussi la 2FA de l'équipe) | `openssl rand -hex 32` | `51e2…` |
| `API_INTERNAL_TOKEN` | jeton site ↔ API (rendus serveur hors limite de débit) — **même valeur dans wisal-front** | `openssl rand -hex 32` | `c3d0…` |
| `REVALIDATE_TOKEN` | jeton de rafraîchissement du site après publication — **même valeur dans wisal-front** | `openssl rand -hex 32` | `77aa…` |
| `OPENFGA_STORE_ID` | **à laisser vide** : le store d'autorisations « wisal » est trouvé ou créé automatiquement. Ne sert qu'à forcer un store précis (cas exceptionnel) | — | vide |
| `RESEND_API_KEY` | envoi des e-mails | Resend → *API Keys* → *Create* : permission **Sending access**, domaine `mail.wisal.ma` | `re_FACTICE…` |
| `EMAIL_FROM` | expéditeur | fixe | `Wisal <noreply@mail.wisal.ma>` |
| `RESEND_WEBHOOK_SECRET` | signature des retours Resend (délivré, rejeté, plainte → journal des e-mails et liste de suppression) ; vide = webhook refusé | Resend → *Webhooks* → *Add endpoint* : URL `https://api.wisal.ma/api/webhooks/resend`, événements `email.*` (au moins sent, delivered, delivery_delayed, bounced, complained, failed) → copier le *Signing secret* (`whsec_…`) et le saisir **dans Dokploy uniquement, jamais dans le dépôt** | `whsec_FACTICE…` |
| `EMAIL_ASSETS_URL` | adresse publique du logo des e-mails ; vide = `https://api.wisal.ma/email-assets` (servi par l'API). Si elle ne répond pas, le logo part en pièce jointe en ligne | fixe ; laisser vide sauf CDN dédié | vide |
| `GOOGLE_CLIENT_ID` | bouton « Continuer avec Google » (public, pas un secret) | Google Cloud → Identifiants → client OAuth « Web » | `000000-factice.apps.googleusercontent.com` |
| `GOOGLE_MAPS_BROWSER_KEY` | carte Google dans le navigateur | Google Cloud → clé « Wisal - navigateur (Maps JS) » ; vide = carte Wisal | `AIza…FACTICE` |
| `GOOGLE_MAPS_MAP_ID` | style de carte Google (facultatif) | Google Cloud → Map Management | vide |
| `GOOGLE_PLACES_API_KEY` | autocomplétion d'adresses (côté serveur) | clé « Wisal - serveur (Places, Geocoding) » ; **ajouter la restriction IP = IP_DU_SERVEUR** | `AIza…FACTICE` |
| `GOOGLE_GEOCODING_ENABLED` | géocodage Google côté serveur | `true` si l'API Geocoding est activée sur la clé serveur | `false` |
| `TILES_PUBLIC_URL` | carte de secours hébergée | `https://tiles.wisal.ma/current.pmtiles` une fois la carte construite (section 15), sinon vide | vide |
| `CMI_CLIENT_ID`, `CMI_STORE_KEY` | paiement par carte | contrat CMI du client (espace marchand) ; vides = paiement par carte désactivé | vides |
| `CMI_GATEWAY_URL` | passerelle CMI | test : `https://testpayment.cmi.co.ma/fim/est3Dgate` ; production : URL fournie par le CMI (allmedicaldental.ma utilise `https://attijari-payment.cmi.co.ma/fim/est3Dgate`, banque Attijariwafa) | (test) |
| `CMI_TEST_MODE` | mode test | `true` jusqu'à la validation par le CMI | `true` |
| `CMI_CALLBACK_RESPONSE` | réponse au rappel du CMI | `POSTAUTH` ou `APPROVED` selon le contrat | `POSTAUTH` |
| `BACKUP_AGE_RECIPIENTS` | **clé publique** de chiffrement des sauvegardes (`age1…`) | section 13.1 ; **jamais la clé privée** | `age1factice…` |
| `BACKUP_TIME_UTC` | heure de la sauvegarde (UTC) | | `03:30` |
| `BACKUP_RETENTION_DAYS` / `BACKUP_REMOTE_RETENTION_DAYS` | jours conservés sur le serveur / à l'extérieur | | `14` / `60` |
| `BACKUP_ALERT_EMAIL` | destinataire des alertes d'échec de sauvegarde | adresse de Marouane | `alertes@exemple.ma` |
| `BACKUP_S3_ENDPOINT`, `BACKUP_S3_REGION`, `BACKUP_S3_BUCKET`, `BACKUP_S3_PREFIX`, `BACKUP_S3_ACCESS_KEY`, `BACKUP_S3_SECRET_KEY` | stockage externe S3 compatible | console du fournisseur choisi (section 13.2) ; clé limitée à ce seul bucket | `https://s3.exemple-fournisseur.eu`, `wisal-sauvegardes`… |
| `COMPOSE_PROFILES` | démarre Photon (adresses de secours) | `secours`, une fois l'index importé (section 15) ; absente sinon | (absente) |
| `GEOCODER_PROVIDER`, `GEOCODER_LANGUAGES`, `PHOTON_VERSION`, `PHOTON_JAVA_OPTS`, `PHOTON_MEMORY_LIMIT` | réglages Photon | valeurs de `env.exemple` | |

Imposées par le compose (ne pas saisir) : `NODE_ENV=production`, `DATABASE_URL`, `REDIS_URL`, `OPENFGA_API_URL`, `OPENFGA_MODEL_ID` (calculé au démarrage), `WEB_URL`, `ADMIN_URL`, `API_PUBLIC_URL`, `MEDIA_PUBLIC_URL`, `CLAMAV_HOST`, `STORAGE_*`, `TRUST_PROXY_HOPS=1`, `SITE_REVALIDATE_URL=http://wisal-front:3000/api/revalidate`, `BACKUP_STATUS_FILE=/sauvegardes/.derniere-reussite` (worker seulement : fichier témoin de la dernière sauvegarde réussie, volume `sauvegardes` monté en lecture seule, lu par l'automatisation « Contrôle des sauvegardes »).

### 8.2 Application « wisal-front »

**Build-time Arguments** (figés dans le site à la construction ; publics, pas des secrets) :

| Argument | Valeur |
|---|---|
| `NEXT_PUBLIC_API_URL` | `https://api.wisal.ma` |
| `NEXT_PUBLIC_SITE_URL` | `https://wisal.ma` |
| `NEXT_PUBLIC_MEDIA_URL` | `https://media.wisal.ma` |
| `NEXT_PUBLIC_GOOGLE_CLIENT_ID` | même valeur que `GOOGLE_CLIENT_ID` |

**Environment** (lues au démarrage, jamais envoyées au navigateur) :

| Variable | Valeur |
|---|---|
| `API_INTERNAL_URL` | `http://wisal-api:4000` |
| `API_INTERNAL_TOKEN` | **la même valeur** que dans le Compose |
| `REVALIDATE_TOKEN` | **la même valeur** que dans le Compose |

Les clés Google Maps ne vont pas ici : le site les reçoit de l'API, qui choisit Google ou la carte Wisal selon le quota.

### 8.3 Application « wisal-admin »

Build-time Arguments : `NEXT_PUBLIC_API_URL=https://api.wisal.ma`, `NEXT_PUBLIC_SITE_URL=https://wisal.ma`, `NEXT_PUBLIC_MEDIA_URL=https://media.wisal.ma`. Aucune variable d'environnement d'exécution (l'admin appelle l'API depuis le navigateur ; `API_INTERNAL_URL` n'est pas utilisée).

### 8.4 Google (connexion)

Google Cloud → Identifiants → client OAuth « Web » → **Origines JavaScript autorisées** : `https://wisal.ma`, `https://www.wisal.ma`, `http://localhost:3000`. Aucune URI de redirection ni secret client.

### 8.5 Paiement CMI : ce qu'il faut demander à la banque

Le protocole est le même que sur allmedicaldental.ma (3D Pay Hosting, `PreAuth`, empreinte SHA-512 ver3, devise 504) : aucun développement supplémentaire.
1. **Un magasin CMI dédié à wisal.ma** (nouveau `clientid` et `storekey` sous le contrat ALL MEDICAL), car un magasin est validé pour un site précis ; ne pas réutiliser celui d'allmedicaldental.ma.
2. **Les identifiants de test** (`testpayment.cmi.co.ma`) et des cartes de test, pour la recette.
3. Confirmer la réponse attendue au rappel serveur (`POSTAUTH` ou `APPROVED`) et l'URL de production.
4. Faire valider par la banque l'encaissement pour le compte de tiers (formations d'organismes partenaires reversées) : à défaut, désactiver le paiement en ligne de ces formations (Admin → Paramètres → Academy).
URLs à déclarer si la banque les demande : `https://api.wisal.ma/api/payments/cmi/ok`, `…/fail`, `…/callback`.

### 8.6 Passer le paiement CMI du mode test à la production (après la recette J0 n° 12)

À faire seulement quand la banque a validé le magasin wisal.ma en production (e-mail du CMI avec les identifiants de production).
1. Compose wisal → *Environment* : remplacer `CMI_CLIENT_ID` et `CMI_STORE_KEY` par les valeurs **de production** (jamais celles d'allmedicaldental.ma), `CMI_GATEWAY_URL` par l'adresse de production fournie par le CMI, et passer `CMI_TEST_MODE=false`.
2. **Deploy** du Compose wisal (10 à 30 s de coupure de l'API).
3. Paiement réel de faible montant (le pack de crédits le moins cher, avec votre propre carte) : retour « paiement accepté », crédits ajoutés, paiement « payé » dans Admin → Paiements.
4. Rembourser ce paiement depuis l'espace marchand du CMI, puis le noter dans Admin → Paiements (remboursement, avec note).
5. En cas d'échec (« empreinte invalide », retour « fail ») : remettre les valeurs de test et `CMI_TEST_MODE=true`, Deploy, puis contacter le CMI avec la référence du paiement (Admin → Paiements).

## 9. Premier déploiement (dans cet ordre)

1. **Compose wisal → Deploy.** Dokploy clone le dépôt, construit l'API, la base, le serveur statique et la sauvegarde (5 à 10 min la première fois), puis démarre tout. Suivre les onglets *Deployments* et *Logs*. ClamAV met jusqu'à 5 min à devenir « healthy ». Au démarrage, le journal de l'API affiche `authz-sync : store … (créé), modèle … (nouvelle version publiée)` : les autorisations sont prêtes, rien à recopier.
2. **wisal-front → Deploy**, puis **wisal-admin → Deploy** (3 à 6 min chacun ; un seul à la fois, la machine construit les images).
3. **Fichier Traefik** (section 7.4), s'il n'est pas encore en place. Les certificats arrivent en moins d'une minute.
4. **Textes légaux** (obligatoires avant l'ouverture : l'inscription, l'acceptation des CGU et le paiement y renvoient) : Compose wisal → onglet *Docker* → conteneur `api` → *Terminal* (`sh`) →
   ```sh
   node dist/scripts/seed-legal.js
   ```
   Attendu : `Textes légaux créés et publiés (version provisoire, en cours de validation juridique) : fr/mentions-legales, …` puis `SEED_LEGAL_OK`. Les 5 textes (mentions légales, confidentialité, CGU, cookies, CGV) sont **publiés en français et en arabe** avec le bandeau « Version provisoire — en cours de validation juridique ». Après relecture par le conseil juridique : Admin → Contenus → Pages → texte concerné → corriger, retirer le bandeau, publier (et, si le changement est important, augmenter la version des CGU dans Paramètres pour faire ré-accepter les clients). Sans effet si les pages existent déjà (jamais d'écrasement). Variante sans publication : `node dist/scripts/seed-legal.js --brouillon`.
5. **Premier super administrateur** : Compose wisal → onglet *Docker* → conteneur `api` → *Terminal* (`sh`) →
   ```sh
   node dist/scripts/create-super-admin.js --email prenom@wisal.ma --first Prénom --last Nom --phone 06XXXXXXXX
   ```
   Le mot de passe est demandé dans le terminal (jamais en argument). Se connecter sur https://admin.wisal.ma et **activer la double authentification**.
6. **Pages du site à jour** : le site est construit avant que l'API ne lui réponde (étape 2) ; ses pages pré-rendues peuvent être vides pendant environ une minute. Ouvrir une fois https://wisal.ma, https://wisal.ma/immo, /transfer, /finance, /equip, /career, /academy, /media, /design, /build, /supply, /lab et https://wisal.ma/sitemap.xml : chaque page se met à jour seule (revalidation à la minute) ; recharger au bout d'une minute si l'une est vide. Même geste après chaque **Deploy de wisal-front** fait pendant une coupure de l'API.
7. **Sauvegarde initiale** : terminal du conteneur `sauvegarde` → `wisal-sauvegarde` (section 13).
8. **Instantané netcup** (SCP) : point de retour « J0 ».

**Modèle d'autorisation modifié par une mise à jour** (`authz/model.fga`, par ex. droits des tags ou de l'équipe) : rien à faire. Au Deploy suivant, le journal de l'API indique `(nouvelle version publiée)`, sinon `(inchangé)`. Si l'API refuse de démarrer avec `authz-sync : échec…`, OpenFGA est injoignable : voir le journal du service `openfga`.

## 10. Vérifications J0

| # | Vérification | Comment | Attendu |
|---|---|---|---|
| 1 | Santé des services | Compose wisal → onglet *Docker* / *Monitoring* | api, worker, postgres, redis, openfga, clamav, statique, sauvegarde « healthy » (openfga-migrate « exited 0 ») ; wisal-front et wisal-admin « running » |
| 2 | API | https://api.wisal.ma/health | `{"status":"ok"…}` (base et Redis) |
| 3 | Autorisations | journal de l'API : ligne `authz-sync` ; se connecter à l'admin et ouvrir plusieurs rubriques (annonces, utilisateurs, réglages) | pas d'« Accès refusé » pour un super admin |
| 4 | Redirections | http://wisal.ma et https://www.wisal.ma/immo | → `https://wisal.ma/…` |
| 5 | Revalidation fermée | https://wisal.ma/api/revalidate | **403** |
| 6 | Admin non indexé | outils du navigateur (F12) → Réseau → en-têtes de https://admin.wisal.ma | `X-Robots-Tag: noindex, nofollow` |
| 7 | HTTPS | [SSL Labs](https://www.ssllabs.com/ssltest/) sur `wisal.ma`, puis `api.wisal.ma` | note **A** ou **A+** |
| 8 | En-têtes | [securityheaders.com](https://securityheaders.com) sur `https://wisal.ma` | HSTS, nosniff, Referrer-Policy, X-Frame-Options ; CSP (activée le 18/12 par Marouane) |
| 9 | Resend (configuration) | GitHub → wisal-backend → **Actions** → « Test envoi e-mail (Resend) » → *Run workflow* → votre adresse (nécessite le secret de dépôt `RESEND_API_KEY`) | e-mail reçu en boîte principale ; Resend → Logs « Delivered » |
| 10 | Resend (application) | créer un compte sur https://wisal.ma | code de confirmation reçu en moins d'une minute |
| 11 | Carte Google | ouvrir une annonce avec carte ; console du navigateur (F12) | carte Google affichée, **aucune** erreur « Content Security Policy » ni « RefererNotAllowed » ; l'autocomplétion d'adresse fonctionne à la publication |
| 12 | Paiement CMI (test) | acheter un pack de crédits avec une **carte de test fournie par le CMI** | retour « paiement accepté », crédits ajoutés, paiement « payé » dans l'admin |
| 13 | Fichiers | publier une annonce test avec photo, la valider dans l'admin | photo servie par `https://media.wisal.ma/…` |
| 14 | Antivirus | déposer un CV (PDF) dans Career | accepté ; journal de l'API sans erreur ClamAV |
| 15 | Sauvegarde | `wisal-sauvegarde` dans le conteneur `sauvegarde` | « terminée … 1 copie(s) externe(s) » ; fichiers `.age` visibles à l'extérieur |
| 16 | Panneau | https://deploy.wisal.ma | mot de passe + 2FA ; `http://IP_DU_SERVEUR:3000` injoignable |
| 17 | Restauration | section 13.4, variante « base temporaire » | comptes de lignes identiques |
| 18 | Textes légaux | https://wisal.ma/conditions, /confidentialite, /cgv, /mentions-legales, /cookies et /ar/conditions | texte affiché avec le bandeau « Version provisoire — en cours de validation juridique » (pas « Page en cours de validation ») ; liens de l'inscription et de la commande Fournitures vers ces pages |
| 19 | Webhook Resend | Resend → *Webhooks* → l'adresse `https://api.wisal.ma/api/webhooks/resend` → onglet des livraisons ; puis Admin → E-mails → journal : le code de l'inscription test (J0 n° 10) | livraisons en **2xx** (jamais 401/503 : secret `RESEND_WEBHOOK_SECRET` absent ou faux) ; statut de l'e-mail « Délivré » (et non « Envoyé » indéfiniment) |
| 20 | Pages pré-rendues | ouvrir l'accueil et chaque rubrique (étape 6 de la section 9) | contenu affiché (annonces, textes), jamais une page vide |
| 21 | Plan du site | https://wisal.ma/sitemaps/pages.xml | aucune adresse `/rubrique-…` ; chaque adresse répond 200 |

## 11. Publier un changement (demande du client)

1. Le développeur fait la modification dans le bon dépôt, ouvre une PR ; la **CI GitHub doit être verte** ; il fusionne dans `main`.
2. Dans Dokploy, cliquer sur **Deploy** du service correspondant :

| Changement dans… | Service à déployer | Coupure |
|---|---|---|
| `wisal-front` (site) | **wisal-front** | aucune (la nouvelle version démarre avant l'arrêt de l'ancienne) |
| `wisal-admin` | **wisal-admin** | aucune |
| `wisal-backend` (API, e-mails, tâches, droits) | **wisal** (Compose) | 10 à 30 s pour l'API ; migrations de la base et modèle d'autorisation appliqués automatiquement au démarrage |
| `deploy/dokploy/traefik/wisal.yml` | recopier le fichier (7.4) | aucune |

3. Suivre l'onglet *Deployments* (« Done ») puis vérifier la page concernée.
4. Avant une mise à jour importante de l'API (migration de base signalée dans la PR) : **instantané netcup** puis `wisal-sauvegarde`.

Option : activer **Autodeploy** sur wisal-front / wisal-admin pour qu'un push sur `main` déploie seul. Pour le Compose, garder le clic manuel (migrations).

## 12. Retour arrière

- **Site ou admin** : si la nouvelle version ne démarre pas, Docker revient seul à la précédente (Update Config 7.3). Si elle démarre mais est fautive : sur GitHub, ouvrir la PR fusionnée → **Revert** → fusionner la PR de retour → **Deploy**. (Le retour en un clic de Dokploy exige un registre d'images, non configuré ici : le *Revert* GitHub suffit et garde un historique propre.)
- **API (Compose)** : même méthode (*Revert* puis Deploy). Le modèle d'autorisation suit automatiquement (l'ancien contenu est republié comme version courante). Si la version retirée contenait une **migration de base incompatible** (rare, signalée dans la PR) : restaurer la sauvegarde faite juste avant (13.4) ou l'instantané netcup.
- **Tout le serveur** : SCP netcup → restaurer l'**instantané** (retour complet en quelques minutes ; les données saisies depuis sont perdues).
- **Variables** : remettre l'ancienne valeur dans l'onglet Environment → Deploy.

## 13. Sauvegardes et restauration

Le service **`sauvegarde`** du Compose fait chaque nuit (`BACKUP_TIME_UTC`, 03:30 UTC par défaut) :
1. `pg_dump` des bases `wisal` et `openfga`, archive des fichiers (photos et documents privés) **sans** ce qui se régénère ou ne sert plus : vignettes `*-sm.webp` (recréées après restauration, 13.4 étape 7), écritures interrompues `*.tmp-*`, dossier `quarantaine/` (fichiers orphelins en attente d'effacement) ; compression gzip rapide (`-1`) car photos, vidéos et PDF sont déjà compressés ;
2. vérification de chaque archive (`pg_restore --list`, `gzip -t`) ;
3. **chiffrement age** vers la clé publique `BACKUP_AGE_RECIPIENTS`, suppression immédiate de la version en clair ; empreintes `SHA256SUMS` ;
4. copie **hors du serveur** (S3 compatible et/ou netcup Storage Space), puis contrôle de la copie ;
5. rotation : 14 jours sur le serveur, 60 jours à l'extérieur (réglables) ;
6. en cas d'échec : e-mail à `BACKUP_ALERT_EMAIL`, et service « unhealthy » dans Dokploy si aucune sauvegarde complète depuis 26 h (y compris quand **aucune** copie externe n'est configurée) ;
7. double contrôle par l'application : chaque jour à 9 h 10, le worker lit le fichier témoin `/sauvegardes/.derniere-reussite` (variable `BACKUP_STATUS_FILE`, imposée par le compose) et alerte l'équipe (centre de notifications + e-mail, catégorie « Alertes de sauvegarde » de Paramètres → Notifications) si la dernière réussite a plus de 26 h (réglable dans Admin → Automatisations → « Contrôle des sauvegardes »). Ce contrôle ne dépend pas de `BACKUP_ALERT_EMAIL` et prévient aussi si le service de sauvegarde s'est arrêté.

Sauvegarde et restauration sont testées automatiquement (vraie base PostgreSQL, vrai age, restauration complète des bases et des fichiers) : `deploy/dokploy/tests/tester-sauvegarde.sh`.

### 13.1 Clé de chiffrement (une fois, sur votre ordinateur, jamais sur le serveur)

Installer [age](https://age-encryption.org) (Windows : `winget install FiloSottile.age` ; macOS : `brew install age`), puis :

```bash
age-keygen -o wisal-sauvegardes.key
```

La ligne « Public key: age1… » va dans `BACKUP_AGE_RECIPIENTS`. Le fichier `wisal-sauvegardes.key` est la clé **privée** : **2 copies hors ligne** (Marouane et le client, par ex. clé USB chiffrée + gestionnaire de mots de passe). **Sans elle, les sauvegardes sont irrécupérables.** Plusieurs clés publiques séparées par des espaces sont acceptées (une par détenteur). Une clé privée collée par erreur dans `BACKUP_AGE_RECIPIENTS` est refusée.

### 13.2 Destination externe (au moins une)

Dokploy n'envoie ses propres sauvegardes que vers un stockage **S3** ([Database Backups](https://docs.dokploy.com/docs/core/databases/backups), [Volume Backups](https://docs.dokploy.com/docs/core/volume-backups)) ; netcup **Storage Space** ne parle que **NFS** ([netcup — Storage Space](https://netcup.com/en/server/storage-space)). Notre service de sauvegarde accepte les deux :

- **S3 compatible (recommandé)** : un fournisseur européen indépendant de netcup (Backblaze B2 région EU, Scaleway, OVHcloud, Cloudflare R2…). Créer un bucket privé `wisal-sauvegardes` et une clé limitée à ce bucket, puis renseigner les variables `BACKUP_S3_*`. Avantages : la même destination sert à la **sauvegarde du panneau Dokploy** lui-même (Settings → Destinations, puis Backups : base de Dokploy et `/etc/dokploy`, [documentation](https://docs.dokploy.com/docs/core/backups)), et une suspension du compte netcup n'emporte pas les sauvegardes. Vérifier le pays de stockage pour la CNDP.
- **netcup Storage Space** (validé le 17/12, 250 Go à 5 €/mois) : dans le panneau netcup, autoriser l'IP du serveur et relever l'adresse NFS ; sur le serveur, `sudo bash /root/bootstrap-ubuntu.sh --nfs-sauvegardes ADRESSE:/chemin`, puis **Deploy** du Compose (le montage doit exister au démarrage du conteneur). Un fichier témoin `.wisal-externe` garantit qu'on n'écrit jamais sur le disque local en croyant écrire à l'extérieur.

Les deux peuvent être actives en même temps (deux copies externes).

### 13.3 Lancer et contrôler

Dokploy → Compose wisal → terminal du conteneur **sauvegarde** → `wisal-sauvegarde`. Codes de sortie : 0 = réussite complète ; 3 = sauvegarde locale seulement (aucune destination externe : à corriger) ; 1 = échec (voir le message). Liste locale : `ls -l /sauvegardes`.

### 13.4 Restaurer (pas à pas)

La clé privée **ne va jamais sur le serveur** : on déchiffre sur votre ordinateur et on envoie le flux au serveur par SSH.

1. **Instantané netcup** (si le serveur fonctionne encore) ; noter l'horodatage `AAAAMMJJ-HHMMSS` de la sauvegarde à restaurer.
2. Récupérer les 3 fichiers `.age` et `SHA256SUMS` sur votre ordinateur (console web du bucket, ou `scp wisal@IP_DU_SERVEUR:/srv/wisal/externe/wisal/AAAAMMJJ-HHMMSS/* .`), puis vérifier : `sha256sum -c SHA256SUMS` (macOS : `shasum -a 256 -c SHA256SUMS`).
3. Repérer les noms exacts : `ssh wisal@IP_DU_SERVEUR 'docker ps -a --format "{{.Names}}" | grep -E "postgres|api"; docker volume ls --format "{{.Name}}" | grep storage'` → noter le conteneur PostgreSQL (`PG` ci-dessous) et le volume de fichiers (`VOL_STORAGE`).
4. Dokploy → Compose wisal → **Stop** ; puis relancer seulement la base : `ssh wisal@IP_DU_SERVEUR docker start PG`.
5. Restaurer les bases (depuis votre ordinateur) :
   ```bash
   age -d -i wisal-sauvegardes.key wisal-AAAAMMJJ-HHMMSS.dump.age   | ssh wisal@IP_DU_SERVEUR "docker exec -i PG pg_restore -U wisal -d wisal --clean --if-exists --no-owner"
   age -d -i wisal-sauvegardes.key openfga-AAAAMMJJ-HHMMSS.dump.age | ssh wisal@IP_DU_SERVEUR "docker exec -i PG pg_restore -U wisal -d openfga --clean --if-exists --no-owner"
   ```
6. Restaurer les fichiers (conteneur temporaire sur le même volume) :
   ```bash
   age -d -i wisal-sauvegardes.key storage-AAAAMMJJ-HHMMSS.tar.gz.age | ssh wisal@IP_DU_SERVEUR "docker run --rm -i -v VOL_STORAGE:/donnees/storage alpine sh -c 'rm -rf /donnees/storage/* && tar -C /donnees -xzf - && chown -R 1000:1000 /donnees/storage'"
   ```
7. Dokploy → Compose wisal → **Deploy** ; puis recréer les vignettes des photos (non sauvegardées) : terminal du service `api` → `node dist/scripts/stockage-reprise.js --appliquer` (idempotent) ; vérifications J0 n° 1, 2, 3 et 13.
8. Contrôle : nombre d'annonces et d'utilisateurs dans l'admin cohérent avec la date de la sauvegarde.

**Test mensuel sans toucher à la production** : étape 5 vers une base temporaire (`docker exec PG createdb -U wisal verif`, puis `-d verif` au lieu de `-d wisal`), comparer `docker exec PG psql -U wisal -Atc "select count(*) from users" verif` avec la même commande sur `wisal`, puis `docker exec PG dropdb -U wisal verif`.

### 13.5 Restaurer sur un serveur neuf (perte totale)

Sections 2 à 8 sur le nouveau serveur avec **les mêmes** valeurs de variables (en particulier `JWT_SECRET`, `TOKEN_PEPPER`, `POSTGRES_PASSWORD` ; elles figurent aussi dans la sauvegarde du panneau Dokploy si elle est configurée), premier Deploy du Compose, puis 13.4 étapes 3 à 8 (le store d'autorisations restauré est retrouvé par son nom « wisal »), puis wisal-front, wisal-admin, fichier Traefik, et enfin DNS vers la nouvelle IP.

## 14. Journaux, supervision, mises à jour

- **Journaux** : chaque service → onglet *Logs* (rotation 5 × 10 Mo par conteneur). *Monitoring* : mémoire et CPU.
- **Sonde externe** recommandée (Uptime Kuma, Better Stack…) sur `https://wisal.ma` et `https://api.wisal.ma/health/live`, et alerte disque à 80 %.
- **Mises à jour de Dokploy** : Web Server → *Updates* → lire les notes de version → mettre à jour **après un instantané netcup**, hors heures de pointe. Une fois par mois.
- **Système** : correctifs de sécurité automatiques ; redémarrer après les mises à jour du noyau (`sudo reboot` après instantané), un dimanche matin : tous les services redémarrent seuls.

## 15. Carte de secours et Photon (facultatif, par l'intégrateur)

Tant que les clés Google sont dans le quota gratuit, ces deux briques peuvent attendre.

- **Carte PMTiles** (`tiles.wisal.ma`) : construite **sur l'hôte**, hors Dokploy, par `deploy/maps/build-morocco.sh` dans `/srv/wisal/maps/public` (monté en lecture seule dans `statique`). En SSH (`wisal`) : cloner le dépôt dans `/opt/wisal/wisal-backend` (clé de déploiement GitHub en lecture seule), lancer `deploy/maps/build-morocco.sh`, puis installer le minuteur `deploy/maps/systemd/` (mise à jour mensuelle). Renseigner ensuite `TILES_PUBLIC_URL=https://tiles.wisal.ma/current.pmtiles` → Deploy. Détails : `docs/10-cartes.md`.
- **Photon** (adresses de secours) : importer l'index (procédure `deploy/photon/README.md`, en remplaçant `docker compose -f deploy/docker-compose.yml` par `docker compose -p <nom du projet Dokploy> -f /etc/dokploy/compose/<nom>/code/deploy/dokploy/docker-compose.yml`), puis ajouter `COMPOSE_PROFILES=secours` aux variables → Deploy.

## 16. Points à vérifier sur le serveur réel (non testables avant)

Validés hors serveur : syntaxe et contenu du compose (`docker compose config`), simulation du routage Traefik, commande de démarrage de l'API (publication du modèle, arrêt en cas d'échec), publication idempotente du modèle contre un vrai OpenFGA, serveur statique (vrai Caddy), sauvegarde et restauration (vraie base, vrai age), scripts (shellcheck). À confirmer au premier déploiement :

1. Le Traefik de Dokploy (v3.6) charge `wisal.yml` sans erreur (Dokploy → Traefik → *View Logs* : aucune ligne « error » citant `wisal`) et délivre les 6 certificats.
2. Les noms `wisal-front` / `wisal-admin` (services Swarm) et `wisal-api` / `wisal-statique` (alias du Compose) se résolvent depuis Traefik et depuis le worker (sinon « Bad Gateway » : vérifier l'App Name exact, 7.2).
3. API et worker démarrent en **lecture seule** (`read_only`) ; sinon le journal l'indique : retirer `read_only: true` de ces deux services et prévenir l'équipe.
4. Le premier démarrage crée le volume `storage` avec le propriétaire 1000 (l'API démarre avant `statique` et `sauvegarde`) : une photo publiée doit s'afficher sur media.
5. La sauvegarde atteint le bucket S3 (fournisseur réel) ou le Storage Space (droits NFS : l'utilisateur 1000 doit pouvoir écrire ; sinon `chown 1000:1000` sur le dossier `wisal` du partage).
6. Dokploy n'ajoute pas de suffixe aux App Names `wisal-front` / `wisal-admin`.
7. La limite de débit du site (50/s, pointes 150) ne gêne pas une navigation normale (sinon augmenter `average`/`burst` dans `wisal.yml`).
8. Mesures réelles de mémoire (`docker stats`) pour ajuster les limites.

## 17. Recette (cocher avant la mise en ligne)

- [ ] VPS 2000 G12.5 Nuremberg, Ubuntu 24.04, clé SSH ; pare-feu SCP 22/80/443 ; instantané initial
- [ ] `bootstrap-ubuntu.sh --dokploy` passé ; `ssh wisal@…` OK, root refusé
- [ ] DNS Cloudflare (7 enregistrements A en « DNS only » + CAA) propagés
- [ ] Dokploy : compte admin, **2FA**, `deploy.wisal.ma` en HTTPS, **port 3000 désactivé**, option A ou B de 5.4 choisie
- [ ] GitHub App limitée aux 3 dépôts
- [ ] Compose `wisal`, applications `wisal-front` et `wisal-admin` (App Names exacts), Update Config « start-first / rollback »
- [ ] Variables saisies (secrets uniques, `openssl rand -hex 32`) ; `env.exemple` jamais copié tel quel
- [ ] Journal de l'API : ligne `authz-sync` ; super admin créé avec 2FA ; pas d'« Accès refusé »
- [ ] `wisal.yml` installé ; 6 certificats délivrés
- [ ] Textes légaux publiés par `seed-legal` (version provisoire, FR + AR), relecture juridique demandée
- [ ] Vérifications J0 1 à 21 passées (SSL Labs A/A+, Resend, carte Google, CMI test, sauvegarde externe, restauration)
- [ ] Restriction IP ajoutée à la clé Google « serveur »
- [ ] Clé privée age en 2 copies hors ligne ; sauvegarde du panneau Dokploy configurée (si S3)
- [ ] Sonde externe et alerte disque
- [ ] Déclaration CNDP (transfert vers l'Allemagne) ; pages légales validées par le conseil (bandeau « version provisoire » retiré)
- [ ] Paiement CMI passé en production (section 8.6) : paiement réel puis remboursement
- [ ] Durée de conservation du journal des e-mails validée par le conseil (Paramètres → `emails.retentionMonths`, 12 mois par défaut)

## Annexe A — Ancienne voie Docker Compose + Caddy (secours, non utilisée en production)

`deploy/docker-compose.yml`, `deploy/Caddyfile` et `deploy/backup.sh` décrivent l'installation **sans Dokploy** (Caddy à la place de Traefik, `.env` à la racine du dépôt, `docker compose -f deploy/docker-compose.yml --env-file .env up -d`, sauvegarde par cron, `authz-bootstrap` manuel). Ils sont **conservés uniquement comme plan B** si Dokploy devenait inutilisable (ex. faille non corrigée) : ils portent les mêmes protections et ont été testés par l'audit de sécurité du 18/12. **Ne jamais faire tourner les deux voies sur le même serveur** (conflit sur les ports 80/443). Toute évolution de la production se fait dans `deploy/dokploy/`.

**PostGIS** : le compose Dokploy utilise directement PostGIS (image `wisal-postgres` = `postgis/postgis:16-3.5-alpine` + création de la base `openfga`) et la migration `0022_postgis` active l'extension. La procédure de passage d'une base existante `postgres:16-alpine` vers PostGIS (instantané, sauvegarde vérifiée, changement d'image sur le même volume, contrôles, retour arrière par `drizzle/rollback/0022-0024_postgis.down.sql`) reste dans `docs/rubriques/postgis.md` et dans l'historique Git de ce fichier ; elle ne concerne pas une première installation.
