# Déploiement de Wisal sur wisal.ma (Dokploy sur netcup)

> **Décision du 18/12/2026 (Marouane, option B)** : le serveur netcup dédié à Wisal est piloté par **Dokploy**. Pour publier un changement : on pousse sur GitHub, puis on clique sur **Deploy** dans Dokploy. Les clés (Resend, Google, CMI, jetons internes) se saisissent dans l'interface Dokploy, jamais dans le code ni dans un chat.

Ce document a deux parties :
- **Mise en ligne en 10 étapes** (juste en dessous) : la marche à suivre, écrite pour être suivie **sans être spécialiste serveur**. Chaque étape dit qui fait quoi, combien de temps cela prend, quoi cliquer ou copier, et comment la vérifier avec **`wisal-doctor`**.
- **Annexe technique** (sections 1 à 21) : le détail de chaque brique, pour comprendre ou dépanner. Les étapes y renvoient (« § 13.2 »).

Toutes les valeurs montrées sont **factices**. Aucun secret ne doit jamais être écrit dans un e-mail, un chat (y compris avec Claude), un ticket ou un fichier du dépôt.

## Mise en ligne en 10 étapes

**Qui fait quoi.** **Marouane** détient les comptes (netcup, Cloudflare, GitHub, Resend, Google, CMI) : il clique, colle les clés et lance les commandes indiquées. **Claude** a préparé les scripts et la configuration ; il relit les résultats de `wisal-doctor` que Marouane lui colle (ils ne contiennent **aucun secret** : seules la présence et la cohérence des clés sont affichées), explique chaque ✘ et corrige le code si besoin. Claude n'a accès ni au serveur ni aux comptes.

**L'outil de vérification.** `deploy/wisal-doctor.sh` contrôle tout ce qui peut l'être et termine par **« WISAL PRÊT »** ou par la liste numérotée des points à corriger, chacun avec sa correction (✔ conforme, ✘ à corriger, ⚠ conseil non bloquant). Deux façons de le lancer :
- **depuis votre ordinateur** (macOS : Terminal ; Windows : « Git Bash », installé avec [Git pour Windows](https://git-scm.com/download/win)) : `bash deploy/wisal-doctor.sh --depuis-mon-poste https://wisal.ma` — DNS, certificats, en-têtes, ports fermés, Cloudflare Access, API ;
- **sur le serveur** (`ssh wisal@IP_DU_SERVEUR`, puis `bash ~/wisal-doctor.sh`) : tout, y compris services, variables, CMI, Google, sauvegardes, système.
Option `--seulement dns,mail,…` pour ne vérifier qu'un groupe. Détail : § 20.

**Avant de commencer** : télécharger le dépôt une fois sur votre ordinateur (GitHub → `bicher20/wisal-backend` → bouton vert **Code** → **Download ZIP** → décompresser, par ex. dans `Documents/wisal-backend`). Toutes les commandes `bash deploy/…` se lancent depuis ce dossier.

| # | Étape | Qui | Temps |
|---|---|---|---|
| 1 | Générer les secrets | Marouane | 5 min |
| 2 | Créer la clé SSH et commander le serveur netcup | Marouane | 20 min (+ livraison, souvent < 1 h) |
| 3 | Activer le Storage Space (sauvegardes) | Marouane | 10 min |
| 4 | Créer les enregistrements DNS chez Cloudflare | Marouane | 15 min (+ propagation, 5 à 30 min) |
| 5 | Préparer et sécuriser le serveur | Marouane (copier-coller) | 15 min |
| 6 | Installer et verrouiller le panneau Dokploy | Marouane | 30 min |
| 7 | Relier GitHub et créer les 3 services | Marouane | 20 min |
| 8 | Coller les clés | Marouane | 25 min |
| 9 | Premier déploiement et textes légaux | Marouane, Claude relit | 45 min |
| 10 | Sauvegarde initiale et vérification finale | Marouane, Claude relit | 20 min |

### Étape 1 — Générer les secrets

**Qui** : Marouane, sur son ordinateur. **Temps** : 5 minutes.

Les secrets internes (mots de passe de la base, de Redis, jetons de session, mot de passe des sauvegardes…) sont générés **sur votre ordinateur**, jamais envoyés nulle part.

- **macOS / Linux** (Terminal, dans le dossier du dépôt) : `bash deploy/generer-secrets.sh`
- **Windows** : dans « Git Bash », la même commande ; ou dans PowerShell, le bloc du § 21.

Résultat : un fichier `wisal-secrets-AAAA-MM-JJ.env` (lisible par vous seul) avec un **bloc 1** (à coller dans le Compose, étape 8), un **bloc 2** (à coller dans le site) et la liste des clés tierces à obtenir. Le script refuse d'écraser un fichier existant.

1. Faire **2 copies hors ligne** de ce fichier (ex. gestionnaire de mots de passe + clé USB rangée, ou impression sous enveloppe au coffre). Le mot de passe des sauvegardes (`BACKUP_RESTIC_PASSWORD`) est **le seul moyen** de relire les sauvegardes.
2. Garder le fichier sous la main jusqu'à l'étape 8, puis le supprimer de l'ordinateur.

**Vérification** : à l'étape 9, `wisal-doctor` (section « Variables d'environnement ») confirme que chaque secret est présent, assez long, différent des autres et identique entre le Compose et le site — sans jamais afficher de valeur.

### Étape 2 — Créer la clé SSH et commander le serveur netcup

**Qui** : Marouane. **Temps** : 20 minutes, plus la livraison du serveur (e-mail de netcup).

**Clé SSH** (la « clé » qui remplace le mot de passe pour se connecter au serveur ; à faire une seule fois) :
- **Windows** (PowerShell, OpenSSH est intégré à Windows 10 et 11) :
  ```powershell
  ssh-keygen -t ed25519 -C "marouane-wisal"
  Get-Content $env:USERPROFILE\.ssh\id_ed25519.pub | Set-Clipboard
  ```
- **macOS** (Terminal) :
  ```bash
  ssh-keygen -t ed25519 -C "marouane-wisal"
  pbcopy < ~/.ssh/id_ed25519.pub
  ```
Choisir une **phrase de passe** quand elle est demandée (elle protège la clé si l'ordinateur est volé). La seconde ligne copie la **clé publique** (une ligne qui commence par `ssh-ed25519`) : c'est elle, et elle seule, que l'on colle chez netcup. Le fichier `id_ed25519` sans `.pub` est la clé privée : ne jamais la transmettre.

**Commande** (§ 2) :
1. [netcup.com](https://www.netcup.com/en/server/vps) → **VPS 2000 G12.5**, durée **12 mois**, emplacement **Nuremberg** (jamais « No preference »), système **Ubuntu 24.04**.
2. Une fois livré : panneau **SCP** (Server Control Panel) → le serveur → *Media* → *Images* → **Ubuntu 24.04 LTS** → coller la clé publique SSH → installer.
3. SCP → *Firewall* : n'autoriser en entrée que **22/tcp, 80/tcp, 443/tcp et 443/udp**.
4. SCP → *Snapshots* : créer un **instantané** « installation ».
5. Noter l'**adresse IPv4** du serveur : on l'appelle `IP_DU_SERVEUR` dans la suite.

**Vérification** : `ssh root@IP_DU_SERVEUR` ouvre une session sans mot de passe du serveur (seule la phrase de passe de la clé est demandée). `wisal-doctor` prend le relais à partir de l'étape 4.

### Étape 3 — Activer le Storage Space (sauvegardes)

**Qui** : Marouane. **Temps** : 10 minutes.

Le Storage Space est un disque **séparé** du serveur où partent les sauvegardes chiffrées (250 Go, décision du 17/12).
1. Panneau client netcup **CCP** → *Products* → loupe du serveur → onglet **Storage** → **Order storage** → 250 Go.
2. Activer l'**IP principale du serveur** pour le Storage Space dans ce même onglet (sans cela, l'accès est refusé) ([aide netcup](https://helpcenter.netcup.com/en/wiki/server/storagespace-usage)).
3. Noter les **données de connexion NFS** affichées, de la forme `ADRESSE:/CHEMIN` (ex. `46.38.0.1:/voln123a4`).

**Vérification** : à l'étape 5, `bash ~/wisal-doctor.sh --seulement sauvegarde` affiche « ✔ netcup Storage Space monté ».

### Étape 4 — Créer les enregistrements DNS chez Cloudflare

**Qui** : Marouane. **Temps** : 15 minutes, puis 5 à 30 minutes de propagation.

Cloudflare → `wisal.ma` → **DNS** → **Records** → **Add record**, une ligne par nom. **Proxy status : « DNS only » (nuage gris) pour toutes au départ**, TTL Auto :

| Type | Name | Contenu | Proxy | Plus tard |
|---|---|---|---|---|
| A | `@` | IP_DU_SERVEUR | DNS only | — |
| A | `www` | IP_DU_SERVEUR | DNS only | — |
| A | `api` | IP_DU_SERVEUR | DNS only | — |
| A | `admin` | IP_DU_SERVEUR | DNS only | — |
| A | `media` | IP_DU_SERVEUR | DNS only | — |
| A | `tiles` | IP_DU_SERVEUR | DNS only | — |
| A | `deploy` | IP_DU_SERVEUR | DNS only | **Proxied à l'étape 6** (Cloudflare Access) |
| CAA | `@` | Flags `0`, Tag « Only allow specific hostnames » (`issue`), CA `letsencrypt.org` | — | — |

Ne pas toucher aux enregistrements **Resend** déjà en place (`resend._domainkey.mail`, `rsend.mail`, `send.mail`, `_dmarc`). Pas d'enregistrement **AAAA** (IPv6) pour l'instant. Les noms de la recette (`test`, `admin-test`, `api-test`, `media-test`) se créent plus tard (§ 18).

**Vérification** (depuis votre ordinateur, dans le dossier du dépôt) :
```bash
bash deploy/wisal-doctor.sh --depuis-mon-poste https://wisal.ma --ip IP_DU_SERVEUR --seulement dns,mail
```
Attendu : ✔ partout, **sauf** « deploy.wisal.ma n'est pas Proxied » (normal jusqu'à l'étape 6).

### Étape 5 — Préparer et sécuriser le serveur

**Qui** : Marouane (copier-coller). **Temps** : 15 minutes.

Le script `deploy/bootstrap-ubuntu.sh` fait tout le durcissement (utilisateur `wisal`, SSH par clé seulement, pare-feu, fail2ban, mises à jour de sécurité automatiques, Docker), installe Dokploy et monte le Storage Space (§ 4). Depuis votre ordinateur, dans le dossier du dépôt :

```bash
scp deploy/bootstrap-ubuntu.sh root@IP_DU_SERVEUR:/root/
ssh root@IP_DU_SERVEUR
bash /root/bootstrap-ubuntu.sh --dry-run --dokploy --nfs-sauvegardes ADRESSE:/CHEMIN   # montre ce qui sera fait
bash /root/bootstrap-ubuntu.sh --dokploy --nfs-sauvegardes ADRESSE:/CHEMIN             # applique (5 à 10 min)
```
`ADRESSE:/CHEMIN` = les données NFS de l'étape 3. **Sans fermer cette session**, ouvrir un second terminal et vérifier `ssh wisal@IP_DU_SERVEUR`. Puis, depuis votre ordinateur, copier l'outil de vérification sur le serveur :
```bash
scp deploy/wisal-doctor.sh wisal@IP_DU_SERVEUR:~/
```

**Vérification** (connecté en `wisal`) : `bash ~/wisal-doctor.sh --seulement systeme,sauvegarde` → ✔ pare-feu ufw, fail2ban, mises à jour automatiques, disque, **Storage Space monté** ; le seul ✘ attendu à ce stade est « Aucun Compose Dokploy » (créé à l'étape 7).

### Étape 6 — Installer et verrouiller le panneau Dokploy

**Qui** : Marouane. **Temps** : 30 minutes.

1. **Premier accès par tunnel** (le port 3000 reste fermé au public). Sur votre ordinateur, laisser tourner `ssh -N -L 3000:127.0.0.1:3000 wisal@IP_DU_SERVEUR`, ouvrir **http://localhost:3000** et **créer immédiatement le compte administrateur** (votre e-mail, mot de passe long et unique).
2. **2FA** : Dokploy → *Settings* → *Profile* → **2FA** → scanner le QR code avec l'application d'authentification → ranger les codes de secours (§ 5.2).
3. **Domaine du panneau** : *Web Server* → **Server Domain** `deploy.wisal.ma`, certificat Let's Encrypt → Save. Ouvrir **https://deploy.wisal.ma**, se connecter, puis *Web Server* → **Disable Port 3000**. Le tunnel n'est plus utile.
4. **Fichier de routage** : *Traefik File System* → dossier **dynamic** → nouveau fichier **`wisal.yml`** → coller le contenu de `deploy/dokploy/traefik/wisal.yml` → Save (§ 7.4). Les certificats des 6 noms publics arrivent dans la minute.
5. **Cloudflare Access** :
   - Cloudflare → *SSL/TLS* → mode **Full (strict)** ; *SSL/TLS* → *Edge Certificates* → **Always Use HTTPS : Off** (Traefik redirige déjà vers HTTPS ; activé, il casserait le renouvellement des certificats) ;
   - *DNS* → ligne `deploy` → **Proxied** (nuage orange) ;
   - **Zero Trust** (offre Free, jusqu'à 50 utilisateurs) → *Access* → *Applications* → **Add an application** → *Self-hosted* : nom « Panneau Wisal », domaine `deploy.wisal.ma`, politique **Allow** → *Include* → *Emails* : votre adresse (code à usage unique reçu par e-mail) ;
   - seconde application *Self-hosted* « Renouvellement certificat » : domaine `deploy.wisal.ma`, chemin **`.well-known/acme-challenge/`**, politique **Bypass** → *Include* → *Everyone*. Sans elle, Access bloquerait le renouvellement du certificat du panneau (tous les 60 jours).
6. **Fermer le contournement** (seulement une fois https://deploy.wisal.ma ouvert **via** l'écran Cloudflare Access) : *Traefik File System* → `dynamic/dokploy.yml` → au routeur HTTPS du panneau, ajouter `middlewares: [wisal-panneau-cloudflare@file]` → Save. Le panneau n'accepte alors que le trafic venu de Cloudflare. En cas de blocage : § 5.3 (« perte d'accès »).

**Vérification** (depuis votre ordinateur) : `bash deploy/wisal-doctor.sh --depuis-mon-poste https://wisal.ma --seulement dns,acces,ports` → ✔ « Cloudflare Access protège deploy.wisal.ma », « pas joignable en contournant Cloudflare », « renouvellement possible », « aucun port interne joignable ».

### Étape 7 — Relier GitHub et créer les 3 services

**Qui** : Marouane. **Temps** : 20 minutes.

1. Dokploy → **Git** → **GitHub** → *Personal Account* → **Create GitHub App** (`Dokploy-Wisal`) → **Install** → **Only select repositories** : `wisal-backend`, `wisal-front`, `wisal-admin` (§ 6).
2. **Projects** → **Create Project** `Wisal`, puis dans ce projet (§ 7) :
   - **Compose** `wisal` : dépôt `wisal-backend`, branche `main`, Compose Path `./deploy/dokploy/docker-compose.yml`, type Docker Compose, **Autodeploy désactivé**, onglet *Domains* vide ;
   - **Application** `wisal-front` : **App Name exactement `wisal-front`** (effacer le suffixe proposé), dépôt `wisal-front`, Build Type **Dockerfile** ; *Domains* vide ;
   - **Application** `wisal-admin` : **App Name exactement `wisal-admin`**, dépôt `wisal-admin`, Dockerfile.
3. Pour les deux Applications : *Advanced* → *Swarm Settings* → **Update Config** (texte du § 7.3) et limites mémoire (768 Mo site, 512 Mo admin).

**Vérification** : les 3 services apparaissent dans le projet Wisal ; `wisal-doctor` les contrôle à l'étape 9 (section « Services » : « Application wisal-front : en ligne »).

### Étape 8 — Coller les clés

**Qui** : Marouane. **Temps** : 25 minutes.

1. **Compose `wisal`** → onglet **Environment** : coller le contenu de `deploy/dokploy/env.exemple`, puis **en dessous** le **bloc 1** du fichier de secrets (les lignes du bas remplacent les valeurs d'exemple du haut) → Save.
2. Dans ce même onglet, remplacer les clés tierces (où les obtenir : fin du fichier de secrets et § 8.1) :
   - `RESEND_API_KEY` : Resend → *API Keys* → *Create* (permission **Sending access**, domaine `mail.wisal.ma`) ;
   - `RESEND_WEBHOOK_SECRET` : Resend → *Webhooks* → *Add endpoint* `https://api.wisal.ma/api/webhooks/resend`, événements `email.*` → *Signing secret* ;
   - `GOOGLE_CLIENT_ID`, `GOOGLE_MAPS_BROWSER_KEY`, `GOOGLE_PLACES_API_KEY` (et, dans Google Cloud, restriction de la clé serveur à **IP_DU_SERVEUR**) ;
   - `CMI_CLIENT_ID`, `CMI_STORE_KEY` : identifiants de **test** du CMI s'ils sont arrivés (sinon vides : paiement par carte désactivé) ;
   - `BACKUP_ALERT_EMAIL` : votre adresse.
3. **Application `wisal-front`** → *Environment* : *Build-time Arguments* et variables du § 8.2, avec le **bloc 2** du fichier de secrets (mêmes `API_INTERNAL_TOKEN` et `REVALIDATE_TOKEN` que le Compose).
4. **Application `wisal-admin`** → *Build-time Arguments* du § 8.3.
5. Ranger le fichier de secrets (2 copies hors ligne faites à l'étape 1) puis le **supprimer** de l'ordinateur.

**Vérification** : après le déploiement (étape 9), `bash ~/wisal-doctor.sh --seulement env,cmi,google` → ✔ « Variables obligatoires de l'API présentes », « Secrets internes tous différents », « API_INTERNAL_TOKEN identique dans le Compose et wisal-front », « Clé serveur Google : appel Places (New) réussi ».

### Étape 9 — Premier déploiement et textes légaux

**Qui** : Marouane ; Claude relit la sortie de `wisal-doctor`. **Temps** : 45 minutes (dont 15 à 25 min de construction).

1. **Compose `wisal` → Deploy** (5 à 10 min ; ClamAV met jusqu'à 5 min à démarrer). Suivre l'onglet *Deployments*.
2. **`wisal-front` → Deploy**, attendre « Done », puis **`wisal-admin` → Deploy** (un à la fois).
3. Compose `wisal` → onglet *Docker* → conteneur `api` → *Terminal* (`sh`) :
   ```sh
   node dist/scripts/seed-legal.js                 # textes légaux FR + AR (version provisoire) → SEED_LEGAL_OK
   node dist/scripts/create-super-admin.js --email prenom@wisal.ma --first Prénom --last Nom --phone 06XXXXXXXX
   node dist/scripts/stockage-reprise.js --appliquer   # sans effet sur une base neuve, inoffensif (§ 1)
   ```
   Le mot de passe du super administrateur est demandé dans le terminal ; se connecter ensuite sur https://admin.wisal.ma et **activer la double authentification**.
4. Ouvrir une fois https://wisal.ma et chaque rubrique (§ 9 point 6) : les pages pré-rendues se remplissent en une minute.

**Vérification** (sur le serveur) : `bash ~/wisal-doctor.sh --sans-restic-check` → tout ✔ sauf la section « Sauvegardes » (« Aucune sauvegarde réussie à ce jour » : c'est l'étape 10). Coller la sortie à Claude en cas de ✘.

### Étape 10 — Sauvegarde initiale et vérification finale

**Qui** : Marouane ; Claude relit. **Temps** : 20 minutes.

1. Compose `wisal` → *Docker* → conteneur `sauvegarde` → *Terminal* → `wisal-sauvegarde --verifier` → attendu « vérification d'intégrité : OK » et « 1 destination(s) externe(s) » (§ 13.3).
2. Sur le serveur : `bash ~/wisal-doctor.sh --email-test votre@adresse` (envoie 2 e-mails de test réels via Resend : les vérifier dans la boîte principale).
3. Depuis votre ordinateur : `bash deploy/wisal-doctor.sh --depuis-mon-poste https://wisal.ma` (le pare-feu netcup ne se voit que de l'extérieur).
4. Panneau netcup SCP → **instantané** « J0 ».
5. Vérifications manuelles restantes du § 10 : SSL Labs (A/A+), carte Google sans erreur dans la console, paiement CMI de test, publication d'une annonce avec photo, dépôt d'un CV (antivirus).

**Vérification** : les deux `wisal-doctor` (serveur et poste) se terminent par **« WISAL PRÊT »**. Wisal est en ligne. Ensuite : passage du CMI en production (§ 8.6), sonde externe (§ 14), recette `test.wisal.ma` (§ 18), runner GitHub (§ 19), cases du § 17.

---

# Annexe technique

Sommaire : 1. Architecture · 2. Commander le serveur · 3. DNS Cloudflare · 4. Préparer le serveur · 5. Installer et sécuriser Dokploy · 6. Connecter GitHub · 7. Créer les services · 8. Variables à saisir · 9. Premier déploiement · 10. Vérifications J0 · 11. Publier un changement · 12. Retour arrière · 13. Sauvegardes et restauration · 14. Journaux, supervision, mises à jour · 15. Carte de secours et Photon · 16. Points à vérifier sur le serveur réel · 17. Recette (cases à cocher) · 18. Environnement de recette test.wisal.ma · 19. Runner GitHub Actions sur le serveur · 20. wisal-doctor · 21. Générer les secrets (dont Windows PowerShell) · Annexe A (ancienne voie Caddy)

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
(MP4 H.264 + son AAC, 30 s et 20 Mo au plus, affiche WebP, sous-titres WebVTT facultatifs). Rien à installer sur le serveur. Le dossier temporaire de l'API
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
| A | `deploy` | IP_DU_SERVEUR | DNS only, puis **Proxied** une fois le panneau en HTTPS (Cloudflare Access, étape 6 du guide et 5.4) |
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
- avec `--nfs-sauvegardes ADRESSE:/chemin` : montage de netcup **Storage Space** pour les sauvegardes (section 13.2), en NFSv3 `nolock` comme le recommande netcup.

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
- **Option B — Cloudflare Access** (si l'IP change souvent) : passer **uniquement** l'enregistrement `deploy` en « Proxied » (nuage orange) ; Cloudflare → SSL/TLS → **Full (strict)** (sans effet sur les enregistrements « DNS only ») ; Cloudflare **Zero Trust → Access → Applications → Self-hosted** : domaine `deploy.wisal.ma`, politique « Allow » limitée à l'e-mail de Marouane (code à usage unique par e-mail). Pour qu'on ne puisse pas contourner Access en visant directement l'IP du serveur, ajouter au routeur du panneau (dans `dokploy.yml`, comme l'option A) le middleware prêt à l'emploi **`wisal-panneau-cloudflare@file`** (plages IP officielles de Cloudflare). Créer aussi une application Access **Bypass** (Include : Everyone) pour le chemin `deploy.wisal.ma/.well-known/acme-challenge/` : sinon Access bloque le renouvellement Let's Encrypt du panneau (vérifié par `wisal-doctor`, groupe `acces`). Cloudflare → SSL/TLS → Edge Certificates → **Always Use HTTPS : Off** pour la même raison. Si le déploiement automatique sur push est activé un jour, créer une autre application « Bypass » pour le chemin `deploy.wisal.ma/api/deploy` (appels de GitHub).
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

Règles : chaque **secret** se génère sur votre ordinateur, **un différent par variable** — le plus simple : `bash deploy/generer-secrets.sh` (§ 21), qui les produit tous (64 caractères hexadécimaux, équivalent de `openssl rand -hex 32`) — et se colle directement dans Dokploy (jamais dans un e-mail, un chat, un ticket ou un fichier du dépôt). Modèle complet à copier-coller, avec des valeurs factices à remplacer : [`deploy/dokploy/env.exemple`](../deploy/dokploy/env.exemple). Après toute modification d'une variable : **Deploy** du service concerné.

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
| `BACKUP_RESTIC_PASSWORD` | mot de passe du dépôt de sauvegardes (chiffrement) | généré par Marouane (section 13.1), **2 copies hors ligne** ; 24 caractères au moins | `FACTICE_…` (refusé) |
| `BACKUP_TIME_UTC` | heure de la sauvegarde (UTC) | | `03:30` |
| `BACKUP_KEEP_DAILY` / `BACKUP_KEEP_WEEKLY` / `BACKUP_KEEP_MONTHLY` | rotation GFS : sauvegardes quotidiennes, hebdomadaires, mensuelles gardées | | `7` / `4` / `6` |
| `BACKUP_CHECK_WEEKDAY`, `BACKUP_CHECK_SUBSET`, `BACKUP_SAMPLE_FILES` | vérification d'intégrité : jour (1 = lundi … 7 = dimanche), part des données relue, fichiers restaurés pour test | | `7`, `5%`, `20` |
| `BACKUP_RETENTION_DAYS` / `BACKUP_REMOTE_RETENTION_DAYS` | ancien format age seulement : jours avant effacement des anciennes archives sur le serveur / à l'extérieur (13.8) | | `14` / `60` |
| `BACKUP_ALERT_EMAIL` | destinataire des alertes d'échec de sauvegarde | adresse de Marouane | `alertes@exemple.ma` |
| `BACKUP_S3_ENDPOINT`, `BACKUP_S3_REGION`, `BACKUP_S3_BUCKET`, `BACKUP_S3_PREFIX`, `BACKUP_S3_ACCESS_KEY`, `BACKUP_S3_SECRET_KEY` | stockage externe S3 compatible | console du fournisseur choisi (section 13.2) ; clé limitée à ce seul bucket | `https://s3.exemple-fournisseur.eu`, `wisal-sauvegardes`… |
| `EMAIL_REDIRECT_TO` | **recette seulement** : tous les e-mails vers cette adresse (objet « [Recette → destinataire d'origine] ») ; **vide en production** (`wisal-doctor` le signale sinon) | votre adresse (§ 18) | vide |
| `DEMO_DATA_ALLOWED` | **recette seulement** : autorise `seed-demo-client` (toujours refusé sur l'adresse wisal.ma) | `true` en recette | `false` |
| `WISAL_SUFFIXE`, `WEB_URL`, `ADMIN_URL`, `API_PUBLIC_URL`, `MEDIA_PUBLIC_URL` | **recette seulement** : suffixe `-test` des images et alias réseau, adresses publiques à un seul niveau ; en production, ne pas les saisir (adresses déduites de `WISAL_DOMAIN`) | `deploy/dokploy/recette/env.exemple` | (absentes) |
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
| 15 | Sauvegarde | `wisal-sauvegarde --verifier` dans le conteneur `sauvegarde` | « vérification d'intégrité : OK » puis « terminée … 1 destination(s) externe(s) » ; dossier `wisal-restic` visible sur le Storage Space |
| 16 | Panneau | https://deploy.wisal.ma | mot de passe + 2FA ; `http://IP_DU_SERVEUR:3000` injoignable |
| 17 | Restauration | section 13.4, variante « base temporaire » | comptes de lignes identiques |
| 18 | Textes légaux | https://wisal.ma/conditions, /confidentialite, /cgv, /mentions-legales, /cookies et /ar/conditions | texte affiché avec le bandeau « Version provisoire — en cours de validation juridique » (pas « Page en cours de validation ») ; liens de l'inscription et de la commande Fournitures vers ces pages |
| 19 | Webhook Resend | Resend → *Webhooks* → l'adresse `https://api.wisal.ma/api/webhooks/resend` → onglet des livraisons ; puis Admin → E-mails → journal : le code de l'inscription test (J0 n° 10) | livraisons en **2xx** (jamais 401/503 : secret `RESEND_WEBHOOK_SECRET` absent ou faux) ; statut de l'e-mail « Délivré » (et non « Envoyé » indéfiniment) |
| 20 | Pages pré-rendues | ouvrir l'accueil et chaque rubrique (étape 6 de la section 9) | contenu affiché (annonces, textes), jamais une page vide |
| 21 | Plan du site | https://wisal.ma/sitemaps/pages.xml | aucune adresse `/rubrique-…` ; chaque adresse répond 200 |
| 22 | Contrôle automatique | `bash ~/wisal-doctor.sh --email-test votre@adresse` (serveur) et `bash deploy/wisal-doctor.sh --depuis-mon-poste https://wisal.ma` (ordinateur), § 20 | **WISAL PRÊT** aux deux |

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

> Depuis le 20/12/2026 (#65) : sauvegardes **incrémentales et dédupliquées** avec [restic](https://restic.net) à la place d'une archive age complète chaque nuit. Choix, comparatif et gain d'espace : 13.0.

Le service **`sauvegarde`** du Compose fait chaque nuit (`BACKUP_TIME_UTC`, 03:30 UTC par défaut) :
1. `pg_dump` **cohérent** (instantané transactionnel, format personnalisé) des bases `wisal` et `openfga`, vérifié par `pg_restore --list` ;
2. **une photographie restic** (« snapshot ») qui contient ces vidages et les fichiers (photos et documents privés) **sans** ce qui se régénère ou ne sert plus : vignettes `*-sm.webp` (recréées après restauration, 13.4 étape 6), écritures interrompues `*.tmp-*`, dossier `quarantaine/`. Seuls les **morceaux nouveaux** partent : une photo déjà sauvegardée n'est jamais recopiée, une base qui a peu changé n'ajoute que quelques Mo. Tout est **chiffré** (AES-256, authentifié) et compressé avant d'être écrit ; aucun vidage en clair ne reste sur le serveur ;
3. **relecture quotidienne** : chaque base est déchiffrée depuis le dépôt et relue entièrement (`pg_restore`) ;
4. **rotation GFS** : 7 quotidiennes, 4 hebdomadaires, 6 mensuelles (`BACKUP_KEEP_DAILY`, `BACKUP_KEEP_WEEKLY`, `BACKUP_KEEP_MONTHLY`), puis récupération de la place libérée (`prune`) ;
5. **vérification d'intégrité hebdomadaire** (`BACKUP_CHECK_WEEKDAY`, 7 = dimanche) : `restic check` (structure) + relecture de `BACKUP_CHECK_SUBSET` (5 %) des données, différente chaque semaine, + **restauration test** de `BACKUP_SAMPLE_FILES` (20) fichiers tirés au hasard, comparés octet par octet aux originaux ;
6. **journal** lisible `/sauvegardes/journal.log` (5 000 dernières lignes : fichiers nouveaux/modifiés, volume ajouté, photographies gardées, vérifications) ;
7. en cas d'échec : e-mail à `BACKUP_ALERT_EMAIL`, et service « unhealthy » dans Dokploy si aucune sauvegarde complète depuis 26 h (y compris quand **aucune** destination externe n'est configurée) ;
8. double contrôle par l'application : chaque jour à 9 h 10, le worker lit le fichier témoin `/sauvegardes/.derniere-reussite` (variable `BACKUP_STATUS_FILE`, imposée par le compose) et alerte l'équipe (centre de notifications + e-mail, catégorie « Alertes de sauvegarde » de Paramètres → Notifications) si la dernière réussite a plus de 26 h (réglable dans Admin → Automatisations → « Contrôle des sauvegardes »). Le témoin n'est écrit que si **toutes** les étapes ont réussi (vérification hebdomadaire comprise) et qu'au moins une destination est hors du serveur.

Sauvegarde et restauration sont testées automatiquement (vraie base PostgreSQL, vrai restic de la même version que l'image) : `RESTIC_BIN=/chemin/restic deploy/dokploy/tests/tester-sauvegarde.sh` → incrémental (la 2e sauvegarde ne stocke que la différence), restauration exacte sur base vierge, mauvais mot de passe refusé, rotation, corruption détectée, refus de configuration.

### 13.0 Pourquoi restic (comparatif du 20/12/2026)

| | **restic 0.18** (retenu) | BorgBackup 1.4 | Kopia 0.21 |
|---|---|---|---|
| Incrémental + déduplication + compression | oui (morceaux de taille variable, zstd) | oui (zstd/lz4) | oui |
| Chiffrement | AES-256-CTR + Poly1305, clé maîtresse protégée par mot de passe (scrypt) | AES-CTR + HMAC (repokey/keyfile) | AES-256-GCM ou ChaCha20 |
| Dépôt sur NFS (Storage Space) | oui, dossier local | oui, mais verrouillage sur NFS déconseillé ; à distance il faut `borg` côté serveur (SSH) | oui |
| S3 natif (2e copie possible) | **oui** | non (rclone mount) | oui |
| Rotation GFS | `forget --keep-daily/weekly/monthly --prune` | `prune --keep-*` | politiques `keep-*` |
| Vérification partielle des données | **`check --read-data-subset=5%`** (tournante) | `check --verify-data` (tout) ou `--max-duration` | `snapshot verify --verify-files-percent` |
| Distribution | binaire officiel signé (GPG) + paquets Debian/Alpine | paquets Debian/Alpine (Python) | binaire signé, dépôt APT de l'éditeur |
| Maturité / communauté | très large, format stable depuis 2015 | très large, Borg 2 encore en bêta (format incompatible) | plus jeune |

**Pourquoi restic** : un seul binaire statique (aucune dépendance dans l'image Alpine), dépôt sur simple dossier NFS **et** S3 natif (une seconde destination ne coûte qu'une variable), vérification **partielle tournante** des données chaque semaine sans tout relire, restauration d'un seul fichier ou d'une base par `restic dump` en flux. Borg perd sur le S3 et le verrouillage NFS, Kopia sur la maturité. Le binaire est le **binaire officiel** de GitHub, version épinglée et **vérifiée par empreinte SHA-256** à la construction de l'image (`deploy/dokploy/sauvegarde/Dockerfile`).

**Sécurité comparée à l'ancien modèle age** — à lire par Marouane :

| Menace | age (avant) | restic (maintenant) |
|---|---|---|
| Vol ou fuite du Storage Space / du bucket S3 | illisible | **illisible** (identique) : sans le mot de passe, rien n'est déchiffrable ; noms de fichiers et contenus chiffrés |
| Modification silencieuse d'une sauvegarde | détectée (SHA256SUMS) | **détectée** (chaque morceau est authentifié + vérification hebdomadaire) |
| Perte du serveur | restauration avec la clé privée hors ligne | **restauration avec le mot de passe hors ligne** (identique : 2 copies hors ligne obligatoires) |
| Prise de contrôle du serveur (root) | l'attaquant lit les données **actuelles** du serveur, pas l'historique (clé privée absente) | l'attaquant lit les données actuelles **et** l'historique des sauvegardes (≤ 6 mois) : le mot de passe est dans l'environnement du service |
| Suppression des sauvegardes par un attaquant root | possible | possible (identique : seul l'instantané netcup ou une copie S3 à rétention verrouillée protège) |

Aucun des trois outils (restic, Borg, Kopia) ne sait chiffrer avec une clé publique seule : un outil qui déduplique doit pouvoir relire son dépôt, donc détenir la clé. L'écart porte **uniquement** sur l'historique en cas de prise de contrôle du serveur ; il est limité par la rotation (6 mois au plus) et par le fait que cet attaquant lit déjà toute la base actuelle. Alternatives qui gardent une clé publique seule, écartées : **bupstash** (clés « put » en écriture seule, mais logiciel en bêta et peu maintenu), **Duplicacy** (chiffrement RSA, mais licence commerciale payante), ou garder **age avec rotation GFS** sans déduplication (17 archives complètes au lieu de 60 : gain bien moindre, et aucune restauration test possible sur le serveur). Décision à confirmer par Marouane (rapport SAUVEGARDES du 20/12).

**Gain d'espace** (estimation pour S = fichiers sauvegardés, B = vidages de bases ; volume réel aujourd'hui : quelques dizaines de Mo, mais les fichiers grossissent avec les rubriques) :
- avant : chaque nuit une archive complète, 14 gardées sur le serveur **et** 60 sur le Storage Space → 14 × (S + B) sur le disque du serveur + 60 × (S + B) à l'extérieur. Avec S = 20 Go : 280 Go sur un disque de 256 Go et 1,2 To sur 250 Go — **impossible** ;
- maintenant : rien sur le disque du serveur (hormis le cache restic, quelques centaines de Mo, et les vidages pendant la sauvegarde) ; à l'extérieur ≈ S × 0,98 (photos déjà compressées) + fichiers supprimés gardés ≤ 6 mois + B × 0,3 (compression zstd) + ~1 à 3 % de B par jour conservé. Avec S = 20 Go et B = 1 Go : ≈ 21 à 23 Go pour 17 points de restauration, soit **≈ 98 % de place en moins à l'extérieur et ≈ 280 Go libérés sur le serveur**. Mesuré en test : 2e sauvegarde après l'ajout d'une photo de 150 ko et la modification de 21 lignes = **+164 ko** sur un dépôt de 3 Mo.

### 13.1 Mot de passe du dépôt (J0, une fois, sur votre ordinateur)

1. Générer un mot de passe fort : il est déjà dans le fichier produit par `deploy/generer-secrets.sh` (§ 21, 48 caractères) ; sinon (ou laisser le gestionnaire de mots de passe le générer : 40 caractères au moins) :
   ```bash
   openssl rand -base64 33
   ```
2. **Le garder hors ligne en 2 copies** (Marouane ; et une seconde, par ex. gestionnaire de mots de passe + papier sous enveloppe au coffre, ou le client) avec la mention « Wisal — mot de passe des sauvegardes restic — dépôt /externe/wisal-restic ». **Sans lui, les sauvegardes sont irrécupérables** ; il ne figure dans aucun dépôt Git, aucun ticket, aucun chat.
3. Le coller dans Dokploy → Compose wisal → *Environment* → `BACKUP_RESTIC_PASSWORD`, puis **Deploy**.
4. Première sauvegarde (13.3) : le dépôt est créé automatiquement sur le Storage Space. Le script refuse un mot de passe vide, de moins de 24 caractères ou laissé à la valeur d'exemple, et ne crée **jamais** un nouveau dépôt par-dessus un dépôt existant dont le mot de passe diffère (« mot de passe refusé par le dépôt »).

### 13.2 Destination externe (au moins une)

Dokploy n'envoie ses propres sauvegardes que vers un stockage **S3** ([Database Backups](https://docs.dokploy.com/docs/core/databases/backups), [Volume Backups](https://docs.dokploy.com/docs/core/volume-backups)) ; netcup **Storage Space** ne parle que **NFS** ([netcup — Storage Space](https://netcup.com/en/server/storage-space)). Notre service de sauvegarde accepte les deux (chacun reçoit son propre dépôt restic, avec le même mot de passe) :

- **netcup Storage Space** (validé le 17/12, 250 Go à 5 €/mois) : panneau client **CCP** → *Products* → loupe du serveur → onglet **Storage** : activer l'IP principale du serveur et relever l'adresse NFS ([aide netcup](https://helpcenter.netcup.com/en/wiki/server/storagespace-usage)) ; sur le serveur, `sudo bash /root/bootstrap-ubuntu.sh --nfs-sauvegardes ADRESSE:/chemin`, puis **Deploy** du Compose (le montage doit exister au démarrage du conteneur). Un fichier témoin `.wisal-externe` garantit qu'on n'écrit jamais sur le disque local en croyant écrire à l'extérieur. Dépôt : `/externe/wisal-restic` (sur l'hôte : `/srv/wisal/externe/wisal-restic`).
- **S3 compatible (seconde copie conseillée)** : un fournisseur européen indépendant de netcup (Backblaze B2 région EU, Scaleway, OVHcloud, Cloudflare R2…). Créer un bucket privé `wisal-sauvegardes` et une clé limitée à ce bucket, puis renseigner les variables `BACKUP_S3_*` (dépôt `BACKUP_S3_PREFIX-restic` dans le bucket). Avantages : une suspension du compte netcup n'emporte pas les sauvegardes ; le **verrouillage d'objets** du fournisseur (Object Lock) protège contre l'effacement par un attaquant ; la même destination sert à la **sauvegarde du panneau Dokploy** ([documentation](https://docs.dokploy.com/docs/core/backups)). Vérifier le pays de stockage pour la CNDP.

Sans aucune destination externe, la sauvegarde va dans un dépôt de secours sur le serveur (`/sauvegardes/depot-local`), sort en code 3 et alerte : à corriger.

### 13.3 Lancer et contrôler

Dokploy → Compose wisal → terminal du conteneur **sauvegarde** :
- `wisal-sauvegarde` : sauvegarde complète maintenant ; `wisal-sauvegarde --verifier` : la même + vérification d'intégrité et restauration test. Codes de sortie : 0 = réussite complète ; 3 = dépôt local seulement (aucune destination externe : à corriger) ; 1 = échec (voir le message et `/sauvegardes/journal.log`).
- `tail -n 50 /sauvegardes/journal.log` : journal des dernières nuits.
- Photographies disponibles : `export RESTIC_PASSWORD="$BACKUP_RESTIC_PASSWORD"; restic -r /externe/wisal-restic snapshots` (date, identifiant court) ; place occupée : `restic -r /externe/wisal-restic stats --mode raw-data`.

### 13.4 Restaurer (pas à pas)

Tout se fait depuis le serveur : le conteneur `sauvegarde` a restic, `pg_restore` 16, l'accès à la base et au Storage Space. Remplacer `latest` par l'identifiant court d'une photographie (`restic snapshots`) pour revenir à une date précise.

1. **Instantané netcup** (si le serveur fonctionne encore).
2. Repérer les noms exacts : `docker ps -a --format "{{.Names}}" | grep -E "postgres|sauvegarde|api"; docker volume ls --format "{{.Name}}" | grep storage` → conteneurs `PG`, `SAUV` et volume de fichiers `VOL_STORAGE`.
3. Dokploy → Compose wisal → **Stop** ; puis relancer la base et la sauvegarde seulement : `docker start PG SAUV`.
4. Restaurer les bases (le mot de passe est déjà dans l'environnement du conteneur ; sur un serveur neuf, voir 13.5) :
   ```bash
   docker exec -i SAUV sh -c 'export RESTIC_PASSWORD="$BACKUP_RESTIC_PASSWORD" R=/externe/wisal-restic
     restic -r $R dump latest /sauvegardes/bases/wisal.dump   | pg_restore -d wisal   --clean --if-exists --no-owner &&
     restic -r $R dump latest /sauvegardes/bases/openfga.dump | pg_restore -d openfga --clean --if-exists --no-owner'
   ```
5. Restaurer les fichiers (conteneur temporaire de la même image, sur le même volume, en root pour rétablir les propriétaires ; les fichiers absents de la sauvegarde sont retirés). Saisir d'abord le mot de passe dans le shell de l'hôte (il ne s'affiche pas et ne reste pas dans l'historique) : `read -rs BACKUP_RESTIC_PASSWORD; export BACKUP_RESTIC_PASSWORD`, puis :
   ```bash
   docker run --rm -it --user 0:0 -e BACKUP_RESTIC_PASSWORD -v VOL_STORAGE:/donnees/storage -v /srv/wisal/externe:/externe:ro \
     --entrypoint sh wisal-sauvegarde:dokploy -c 'export RESTIC_PASSWORD="$BACKUP_RESTIC_PASSWORD"
     restic -r /externe/wisal-restic restore latest --target / --include /donnees/storage --delete && chown -R 1000:1000 /donnees/storage'
   unset BACKUP_RESTIC_PASSWORD
   ```
6. Dokploy → Compose wisal → **Deploy** ; puis recréer les vignettes des photos (non sauvegardées) : terminal du service `api` → `node dist/scripts/stockage-reprise.js --appliquer` (idempotent) ; vérifications J0 n° 1, 2, 3 et 13.
7. Contrôle : nombre d'annonces et d'utilisateurs dans l'admin cohérent avec la date de la sauvegarde.

Un seul fichier perdu : `restic -r /externe/wisal-restic restore latest --target /tmp/r --include /donnees/storage/private/…` dans le conteneur `sauvegarde`, puis le recopier (le volume y est en lecture seule).

**Test mensuel sans toucher à la production** : étape 4 vers une base temporaire (`docker exec PG createdb -U wisal verif`, puis `-d verif` au lieu de `-d wisal`), comparer `docker exec PG psql -U wisal -Atc "select count(*) from users" verif` avec la même commande sur `wisal`, puis `docker exec PG dropdb -U wisal verif`.

### 13.5 Restaurer sur un serveur neuf (perte totale)

1. Sections 2 à 8 sur le nouveau serveur avec **les mêmes** valeurs de variables (en particulier `JWT_SECRET`, `TOKEN_PEPPER`, `POSTGRES_PASSWORD` ; elles figurent aussi dans la sauvegarde du panneau Dokploy si elle est configurée) et `BACKUP_RESTIC_PASSWORD` = **la copie hors ligne de Marouane**.
2. Panneau netcup → Storage Space : autoriser l'**IP du nouveau serveur**, puis `bootstrap-ubuntu.sh --nfs-sauvegardes ADRESSE:/chemin` (même partage : le dépôt `wisal-restic` y est). Si le Storage Space est perdu aussi : la copie S3 (variables `BACKUP_S3_*`, dépôt `s3:…/wisal-restic`).
3. Premier Deploy du Compose, **sans lancer de sauvegarde** avant la restauration, puis 13.4 étapes 2 à 7 (le store d'autorisations restauré est retrouvé par son nom « wisal »), puis wisal-front, wisal-admin, fichier Traefik, et enfin DNS vers la nouvelle IP.
4. Sans serveur du tout (lecture depuis un ordinateur) : installer restic (`winget install restic.restic`, `brew install restic`), récupérer le dossier `wisal-restic` (S3 : `restic -r s3:https://ENDPOINT/BUCKET/wisal-restic`), puis `restic -r CHEMIN snapshots` / `dump` / `restore` comme ci-dessus.

### 13.6 Changer le mot de passe (rotation, fuite, départ d'un détenteur)

- **Rotation ordinaire** (départ d'une personne qui le connaissait) : dans le conteneur `sauvegarde`, `export RESTIC_PASSWORD="$BACKUP_RESTIC_PASSWORD"; restic -r /externe/wisal-restic key add` (saisir le nouveau mot de passe), `restic -r … key list`, puis `restic -r … key remove ID_DE_L_ANCIENNE` ; remplacer `BACKUP_RESTIC_PASSWORD` dans Dokploy et les 2 copies hors ligne ; Deploy ; `wisal-sauvegarde`. Le dépôt n'est pas réécrit (la clé maîtresse ne change pas).
- **Fuite suspectée avec accès possible au dépôt** (ou prise de contrôle du serveur) : changer de mot de passe ne suffit pas (la clé maîtresse a pu être lue). Créer un **nouveau dépôt** : renommer l'ancien (`mv /srv/wisal/externe/wisal-restic /srv/wisal/externe/wisal-restic-ancien`), nouveau mot de passe (13.1), `wisal-sauvegarde` (crée le nouveau dépôt). Garder l'ancien dépôt le temps de la rotation (6 mois) puis le supprimer.
- Une copie S3 suit la même règle (un `key add/remove` par dépôt).

### 13.7 Mettre à jour restic

Dans `deploy/dokploy/sauvegarde/Dockerfile` : `RESTIC_VERSION` et les deux empreintes `RESTIC_SHA256_AMD64` / `RESTIC_SHA256_ARM64`, recopiées depuis le fichier `SHA256SUMS` de la [page de la version](https://github.com/restic/restic/releases) après vérification de sa signature (`gpg --verify SHA256SUMS.asc SHA256SUMS`, clé des mainteneurs `CF8F18F2844575973F79D4E191A6868BD3F7A907`). Lancer `tester-sauvegarde.sh` avec ce binaire, puis Deploy. Le format de dépôt v2 est stable : une nouvelle version relit les anciens dépôts.

### 13.8 Archives de l'ancien format (age, avant le 20/12/2026)

Les dossiers horodatés `AAAAMMJJ-HHMMSS` (fichiers `.age`) déjà présents restent restaurables avec la clé privée age (procédure dans l'historique Git de ce fichier) et sont effacés automatiquement après `BACKUP_RETENTION_DAYS` (14) jours sur le serveur et `BACKUP_REMOTE_RETENTION_DAYS` (60) jours sur le Storage Space. Garder la clé privée age jusqu'à cette date, puis la détruire. Une copie S3 de l'ancien format (rclone) n'est plus nettoyée automatiquement : supprimer le préfixe `wisal/` du bucket après 60 jours.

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

Validés hors serveur : syntaxe et contenu du compose (`docker compose config`), simulation du routage Traefik, commande de démarrage de l'API (publication du modèle, arrêt en cas d'échec), publication idempotente du modèle contre un vrai OpenFGA, serveur statique (vrai Caddy), sauvegarde incrémentale et restauration (vraie base, vrai restic 0.18.1), scripts (shellcheck). À confirmer au premier déploiement :

1. Le Traefik de Dokploy (v3.6) charge `wisal.yml` sans erreur (Dokploy → Traefik → *View Logs* : aucune ligne « error » citant `wisal`) et délivre les 6 certificats.
2. Les noms `wisal-front` / `wisal-admin` (services Swarm) et `wisal-api` / `wisal-statique` (alias du Compose) se résolvent depuis Traefik et depuis le worker (sinon « Bad Gateway » : vérifier l'App Name exact, 7.2).
3. API et worker démarrent en **lecture seule** (`read_only`) ; sinon le journal l'indique : retirer `read_only: true` de ces deux services et prévenir l'équipe.
4. Le premier démarrage crée le volume `storage` avec le propriétaire 1000 (l'API démarre avant `statique` et `sauvegarde`) : une photo publiée doit s'afficher sur media.
5. La sauvegarde atteint le bucket S3 (fournisseur réel) ou le Storage Space (droits NFS : l'utilisateur 1000 doit pouvoir écrire ; sinon `chown 1000:1000` sur la racine du partage). L'image `sauvegarde` télécharge restic depuis GitHub à la construction (empreinte vérifiée) : construction non testée ici faute de démon Docker.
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
- [ ] `wisal-doctor` : **WISAL PRÊT** sur le serveur et depuis l'ordinateur (§ 20)
- [ ] Vérifications J0 1 à 22 passées (SSL Labs A/A+, Resend, carte Google, CMI test, sauvegarde externe, restauration)
- [ ] Restriction IP ajoutée à la clé Google « serveur »
- [ ] Mot de passe des sauvegardes (`BACKUP_RESTIC_PASSWORD`) en 2 copies hors ligne ; `wisal-sauvegarde --verifier` réussi ; sauvegarde du panneau Dokploy configurée (si S3)
- [ ] Sonde externe et alerte disque
- [ ] Déclaration CNDP (transfert vers l'Allemagne) ; pages légales validées par le conseil (bandeau « version provisoire » retiré)
- [ ] Paiement CMI passé en production (section 8.6) : paiement réel puis remboursement
- [ ] Durée de conservation du journal des e-mails validée par le conseil (Paramètres → `emails.retentionMonths`, 12 mois par défaut)

## 18. Environnement de recette test.wisal.ma

Une copie de Wisal **sur le même serveur**, pour tester une version (ou une branche) avec des données d'exemple avant de la publier. Fichiers : `deploy/dokploy/recette/` (`env.exemple`, `README.md`) et `deploy/dokploy/traefik/wisal-recette.yml`. Le Compose est **le même fichier** que la production (`deploy/dokploy/docker-compose.yml`) : seules les variables changent, donc la recette teste exactement ce qui partira en production.

| | Production | Recette |
|---|---|---|
| Services Dokploy | Compose `wisal`, Applications `wisal-front`, `wisal-admin` | Compose `wisal-recette`, Applications `wisal-front-test`, `wisal-admin-test` |
| Adresses | wisal.ma, admin., api., media., tiles. | test.wisal.ma, admin-test., api-test., media-test. |
| Base, Redis, fichiers | volumes du projet `wisal` | volumes **séparés** (autre projet Compose) |
| Alias réseau / images | `wisal-api`, `wisal-statique`, `…:dokploy` | `wisal-api-test`, `wisal-statique-test`, `…:dokploy-test` (`WISAL_SUFFIXE=-test`) |
| E-mails | vrais destinataires | **tous** vers `EMAIL_REDIRECT_TO`, objet « [Recette → adresse d'origine] » |
| Données | réelles | **d'exemple** (`DEMO_DATA_ALLOWED=true`), supprimables en un clic |
| Paiement CMI | test puis production | **test uniquement** |
| Indexation | indexé | `X-Robots-Tag: noindex` sur tous les noms |
| Accès | public | **Cloudflare Access** sur test. et admin-test. ; api-test. et media-test. publics (appelés par le navigateur) |
| Connexion Google | active | désactivée (`GOOGLE_CLIENT_ID` vide) |
| Sauvegardes | `/srv/wisal/externe/wisal-restic`, 7/4/6 | `/srv/wisal/externe/recette/wisal-restic`, 3/2/1 |

**Pourquoi des noms à un seul niveau** (`api-test.wisal.ma` et non `api.test.wisal.ma`) : le certificat gratuit de Cloudflare couvre `*.wisal.ma`, pas `*.test.wisal.ma`. **Pourquoi l'API de recette reste publique** : le navigateur l'appelle depuis test.wisal.ma ; une page protégée par Access ne peut pas appeler une API protégée par Access sans session ouverte sur chaque nom. Elle ne contient que des données d'exemple, et un inconnu ne peut pas activer de compte : les codes de confirmation partent tous vers `EMAIL_REDIRECT_TO`.

**Mise en place** (Marouane, 45 min, une fois la production en ligne) :
1. Secrets : `bash deploy/generer-secrets.sh --recette` (valeurs **différentes** de la production).
2. Cloudflare → DNS : A `test`, `admin-test`, `api-test`, `media-test` → IP_DU_SERVEUR, **DNS only** au départ.
3. Sur le serveur : `sudo install -d -o 1000 -g 1000 /srv/wisal/externe/recette && sudo touch /srv/wisal/externe/recette/.wisal-externe` (dépôt de sauvegarde séparé sur le Storage Space).
4. Dokploy → projet Wisal → **Compose `wisal-recette`** : même dépôt et même Compose Path que `wisal` (branche `main`, ou la branche à tester) ; *Environment* : contenu de `deploy/dokploy/recette/env.exemple` puis, en dessous, le bloc 1 du fichier de secrets de recette ; `EMAIL_REDIRECT_TO` = votre adresse ; identifiants CMI **de test** ; clé Resend (la même que la production : quota partagé de 100 e-mails/jour en offre gratuite).
5. **Applications `wisal-front-test`** et **`wisal-admin-test`** (App Names exacts), comme § 7.2–7.3, avec les Build-time Arguments `NEXT_PUBLIC_API_URL=https://api-test.wisal.ma`, `NEXT_PUBLIC_SITE_URL=https://test.wisal.ma`, `NEXT_PUBLIC_MEDIA_URL=https://media-test.wisal.ma` ; pour le site, *Environment* : `API_INTERNAL_URL=http://wisal-api-test:4000` + bloc 2 du fichier de secrets de recette.
6. *Traefik File System* → `dynamic/wisal-recette.yml` ← contenu de `deploy/dokploy/traefik/wisal-recette.yml`.
7. Deploy : `wisal-recette`, puis `wisal-front-test`, puis `wisal-admin-test`. Terminal du conteneur `api` de la recette :
   ```sh
   node dist/scripts/seed-legal.js
   node dist/scripts/seed-demo-client.js       # données d'exemple (3 à 5 par catégorie, badge « Exemple »)
   cat /tmp/comptes-demo.txt && rm /tmp/comptes-demo.txt   # comptes de démonstration : les noter dans le gestionnaire de mots de passe
   node dist/scripts/create-super-admin.js --email prenom@wisal.ma --first Prénom --last Nom --phone 06XXXXXXXX
   ```
8. Une fois les 4 certificats obtenus (1 à 2 min) : DNS → `test` et `admin-test` en **Proxied** ; Zero Trust → Access → application *Self-hosted* « Recette Wisal » avec les **deux** domaines `test.wisal.ma` et `admin-test.wisal.ma`, politique Allow (vos adresses e-mail) ; plus une application **Bypass** « Renouvellement recette » sur les chemins `.well-known/acme-challenge/` de ces deux domaines (comme à l'étape 6).
9. Vérification : sur le serveur `bash ~/wisal-doctor.sh --recette`, depuis l'ordinateur `bash deploy/wisal-doctor.sh --depuis-mon-poste https://test.wisal.ma` → **WISAL PRÊT**.

**Utilisation** : tester une branche = Dokploy → `wisal-recette` (et/ou `wisal-front-test`) → *General* → branche → Deploy. Vider les données d'exemple : Admin de recette → bouton « Supprimer les données d'exemple » (ou `node dist/scripts/seed-demo-client.js --supprimer`). **Mémoire** : la recette ajoute environ 5 Go (ClamAV compris) ; l'arrêter (Dokploy → *Stop* sur les 3 services) en dehors des séances de test. Ne jamais copier la base de production dans la recette (loi 09-08 : données personnelles).

## 19. Runner GitHub Actions sur le serveur

Quand les minutes GitHub Actions sont épuisées (limite de 2 000 min/mois), la CI peut tourner **sur le serveur Wisal** grâce à un runner auto-hébergé, gratuit. Par défaut **rien ne change** : les workflows des 3 dépôts restent sur les machines de GitHub tant que la variable de dépôt `RUNNER` ne vaut pas `self-hosted`.

**Installation** (Marouane, 10 min par dépôt) :
1. Copier le script : `scp deploy/installer-runner-github.sh wisal@IP_DU_SERVEUR:~/`, puis `ssh wisal@IP_DU_SERVEUR`.
2. GitHub → `bicher20/wisal-backend` → *Settings* → *Actions* → *Runners* → **New self-hosted runner** → Linux → copier la valeur qui suit `--token` dans la commande `./config.sh` affichée (valable 1 heure, à usage unique).
3. `sudo bash ~/installer-runner-github.sh --depot wisal-backend` → coller le jeton quand il est demandé (il ne s'affiche pas).
4. GitHub → même dépôt → *Settings* → *Secrets and variables* → *Actions* → onglet **Variables** → *New repository variable* : `RUNNER` = `self-hosted`.
5. Recommencer 2 à 4 pour `wisal-front` puis `wisal-admin` (un runner par dépôt : les dépôts sont sous un compte personnel, qui n'a pas de runners partagés).
Retour aux machines de GitHub : supprimer la variable `RUNNER` (immédiat). Désinstaller : `sudo bash installer-runner-github.sh --depot … --desinstaller`. Suivi : `sudo journalctl -u github-runner-wisal-backend -f`.

**Ce que fait le script** : utilisateur dédié `github-runner` **sans sudo et hors du groupe docker** ; **Docker « rootless »** propre à cet utilisateur (profil AppArmor requis par Ubuntu 24.04) ; outils des tests préinstallés (ffmpeg, qpdf, poppler, jq, shellcheck, PyYAML) puisque le runner n'a pas sudo ; runner officiel **v2.338.0** vérifié par **empreinte SHA-256** (il se met ensuite à jour seul, depuis GitHub) ; service systemd `github-runner-<dépôt>` durci (`NoNewPrivileges`, `ProtectSystem=full`, `PrivateTmp`) et **plafonné** (6 Go de mémoire, 4 cœurs sur 8, priorité basse) — même plafond pour les conteneurs de test ; **nettoyage** de l'espace de travail, des conteneurs et volumes de test **avant et après chaque tâche**.

**Choix de sécurité** :
- **Groupe docker refusé** : il vaut un accès root à la machine ; le runner exécute le code des dépôts, il aurait donc la main sur les conteneurs et les données de production. Le Docker rootless du runner ne voit pas ceux de Dokploy.
- **Dépôts privés seulement** : le script refuse un dépôt public (vérifié auprès de GitHub). Les **PR venant d'un fork** ne tournent jamais sur le serveur (condition dans `runs-on` des workflows) et GitHub ne lance pas de workflow de fork sur un dépôt privé sans réglage explicite (*Settings* → *Actions* → « Fork pull request workflows » : laisser désactivé).
- **Charge** : la CI de l'API (tests sur PostgreSQL et Redis, ~10 min) passe sous le plafond ; éviter de lancer une CI pendant un pic de trafic ou un Deploy. En cas de doute : supprimer la variable `RUNNER`.

**Dans les workflows** (`.github/workflows/ci.yml` des 3 dépôts, `email-test.yml`) :
```yaml
runs-on: ${{ vars.RUNNER == 'self-hosted' && (github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository) && fromJSON('["self-hosted","wisal"]') || 'ubuntu-latest' }}
```
L'étape `sudo apt-get install ffmpeg qpdf poppler-utils` ne s'exécute que sur les machines de GitHub (`if: runner.environment == 'github-hosted'`). Contrôles : `bash deploy/dokploy/tests/tester-runner.sh` (simulation, unité systemd, nettoyage réel, workflows) → `RUNNER_TEST_OK`.

## 20. wisal-doctor : vérification automatique

`deploy/wisal-doctor.sh` vérifie l'installation et dit, pour chaque problème, quoi corriger. Aucune valeur secrète n'est affichée (présence, longueur, cohérence seulement) : sa sortie peut être collée à Claude.

| Commande | Où | Vérifie |
|---|---|---|
| `bash deploy/wisal-doctor.sh --depuis-mon-poste https://wisal.ma` | votre ordinateur (Terminal, Git Bash) | ce qui se voit d'Internet |
| `bash ~/wisal-doctor.sh` | serveur (utilisateur `wisal`) | tout |
| `… --recette` / `--depuis-mon-poste https://test.wisal.ma` | | l'environnement de recette |
| `… --email-test adresse` | serveur | + envoi réel de 2 e-mails de test |
| `… --seulement dns,mail` | | seulement ces groupes |
| `… --ip IP_DU_SERVEUR` | ordinateur | IP de référence (sinon déduite du DNS de api.) |
| `… --sans-restic-check` | serveur | saute `restic check` (quelques minutes) |

| Groupe | Contrôles |
|---|---|
| `dns` | A des 7 noms vers l'IP du serveur ; nuage gris attendu sauf `deploy` (orange, Access) ; AAAA signalé ; CAA `letsencrypt.org` |
| `mail` | DKIM, SPF, MX de retour, DMARC de `mail.wisal.ma` ; webhook Resend joignable et protégé (requête non signée refusée) ; sur le serveur, **événement signé avec le vrai secret accepté** (204) ; `--email-test` |
| `tls` | certificat valide, nom, expiration (< 21 j : ⚠, < 7 j : ✘), émetteur attendu |
| `entetes` | HSTS ≥ 1 an, nosniff, Referrer-Policy, protection des cadres, CSP, site indexable, admin et recette non indexés, HTTP → HTTPS, www → nu, `/api/revalidate` en 403 |
| `ports` | depuis le poste : 3000, 3200, 4000, 5432, 6379, 8080–8082, 3310, 2322, 9000 fermés (témoin : 443 ouvert) ; sur le serveur : aucune écoute publique, port 3000 du panneau désactivé |
| `acces` | Cloudflare Access actif, **non contournable** par l'IP, chemin ACME non bloqué |
| `api` | `/health` (base, Redis), carte de secours (facultative) |
| `services` | santé de postgres, redis, openfga, clamav, api, worker, statique, sauvegarde (+ photon si activé) ; PING Redis, `pg_isready`, sonde OpenFGA, ClamAV ; applications site et admin en ligne |
| `env` | variables obligatoires présentes, ni d'exemple ni trop courtes, toutes différentes ; jetons identiques Compose ↔ site ; mot de passe restic ; `EMAIL_REDIRECT_TO`/`DEMO_DATA_ALLOWED` interdits en production, obligatoires en recette |
| `cmi` | configuré ou non, mode test/production cohérent avec la passerelle ; jamais en production dans la recette |
| `google` | appel réel Places (New) avec la clé serveur **depuis l'IP du serveur** (la clé ne sort pas du conteneur) ; IP non autorisée ou API non activée expliquées |
| `sauvegarde` | Storage Space monté et marqué, dernière réussite < 26 h, `restic check` |
| `systeme` | disque (⚠ 80 %, ✘ 90 %), mises à jour de sécurité automatiques et en attente, redémarrage requis, ufw, fail2ban |

Codes de sortie : 0 = **WISAL PRÊT**, 1 = points à corriger, 2 = mauvaise utilisation. Sans `dig`, le DNS est lu par DNS sur HTTPS (Cloudflare) ; sans `nc`, les ports sont testés par bash. Tests : `bash deploy/dokploy/tests/tester-doctor.sh` (fonctions réelles sur serveur HTTP et certificats locaux, installation simulée tout verte puis chaque panne seule, aucune fuite de secret) → `DOCTOR_TEST_OK`.

**Claude et wisal-doctor** : Claude peut lancer lui-même le mode `--depuis-mon-poste` si son accès réseau autorise `wisal.ma` et ses sous-domaines (réglage des domaines autorisés de Claude) ; sinon Marouane colle la sortie.

## 21. Générer les secrets (macOS, Linux, Windows)

`deploy/generer-secrets.sh` (macOS, Linux, Git Bash sous Windows) écrit `wisal-secrets-AAAA-MM-JJ.env` (droits 600) : 7 secrets de 64 caractères hexadécimaux (256 bits) — `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `OPENFGA_PRESHARED_KEY`, `JWT_SECRET`, `TOKEN_PEPPER`, `API_INTERNAL_TOKEN`, `REVALIDATE_TOKEN` — et `BACKUP_RESTIC_PASSWORD` (48 lettres et chiffres), en deux blocs prêts à coller (Compose, puis site). Aucun accès réseau ; jamais d'écrasement ; `--recette` pour la recette ; `--dossier CHEMIN` pour choisir le dossier. Les clés tierces (Resend, Google, CMI) ne se génèrent pas : le fichier dit où les obtenir. Tests : `bash deploy/dokploy/tests/tester-secrets.sh` → `SECRETS_TEST_OK`.

**Windows sans Git Bash** — PowerShell (Windows PowerShell 5.1 ou PowerShell 7), coller ce bloc entier :
```powershell
$ErrorActionPreference = 'Stop'
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
function Hex32 { $b = New-Object byte[] 32; $rng.GetBytes($b); -join ($b | ForEach-Object { $_.ToString('x2') }) }
function MotDePasse { $c = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'; $s = ''; $b = New-Object byte[] 1
  while ($s.Length -lt 48) { $rng.GetBytes($b); if ($b[0] -lt 248) { $s += $c[$b[0] % 62] } }; $s }
$f = Join-Path $HOME ("Documents\wisal-secrets-{0}.env" -f (Get-Date -Format 'yyyy-MM-dd'))
if (Test-Path $f) { throw "Le fichier $f existe déjà : il n'est jamais écrasé." }
$api = Hex32; $rev = Hex32
@"
# Wisal — secrets internes PRODUCTION. 2 copies HORS LIGNE. Ne jamais envoyer par e-mail ni chat.
# BLOC 1 — Dokploy → Compose « wisal » → Environment
POSTGRES_PASSWORD=$(Hex32)
REDIS_PASSWORD=$(Hex32)
OPENFGA_PRESHARED_KEY=$(Hex32)
JWT_SECRET=$(Hex32)
TOKEN_PEPPER=$(Hex32)
API_INTERNAL_TOKEN=$api
REVALIDATE_TOKEN=$rev
BACKUP_RESTIC_PASSWORD=$(MotDePasse)
# BLOC 2 — Dokploy → Application « wisal-front » → Environment
API_INTERNAL_TOKEN=$api
REVALIDATE_TOKEN=$rev
"@ | Set-Content -Path $f -Encoding UTF8
icacls $f /inheritance:r /grant:r "$($env:USERNAME):F" | Out-Null
Write-Host "Secrets générés dans $f (accessible à vous seul). Faites 2 copies hors ligne."
```
Même contenu que le script bash (générateur cryptographique du système, mot de passe sans biais par rejet des octets ≥ 248), droits limités à votre compte par `icacls`. Pour la recette, remplacer `wisal-secrets` par `wisal-recette-secrets`, « wisal » par « wisal-recette » et « wisal-front » par « wisal-front-test ».

## Annexe A — Ancienne voie Docker Compose + Caddy (secours, non utilisée en production)

`deploy/docker-compose.yml`, `deploy/Caddyfile` et `deploy/backup.sh` décrivent l'installation **sans Dokploy** (Caddy à la place de Traefik, `.env` à la racine du dépôt, `docker compose -f deploy/docker-compose.yml --env-file .env up -d`, sauvegarde par cron, `authz-bootstrap` manuel). Ils sont **conservés uniquement comme plan B** si Dokploy devenait inutilisable (ex. faille non corrigée) : ils portent les mêmes protections et ont été testés par l'audit de sécurité du 18/12. **Ne jamais faire tourner les deux voies sur le même serveur** (conflit sur les ports 80/443). Toute évolution de la production se fait dans `deploy/dokploy/`.

**PostGIS** : le compose Dokploy utilise directement PostGIS (image `wisal-postgres` = `postgis/postgis:16-3.5-alpine` + création de la base `openfga`) et la migration `0022_postgis` active l'extension. La procédure de passage d'une base existante `postgres:16-alpine` vers PostGIS (instantané, sauvegarde vérifiée, changement d'image sur le même volume, contrôles, retour arrière par `drizzle/rollback/0022-0024_postgis.down.sql`) reste dans `docs/rubriques/postgis.md` et dans l'historique Git de ce fichier ; elle ne concerne pas une première installation.
