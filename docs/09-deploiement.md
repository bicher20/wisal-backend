# Déploiement de Wisal sur wisal.ma

Ce guide part d'un VPS vierge et va jusqu'à la mise en ligne. Tout tourne dans Docker Compose (`deploy/docker-compose.yml`) :

| Service | Rôle | Exposé |
|---|---|---|
| caddy | HTTPS automatique (Let's Encrypt), redirections, en-têtes de sécurité | 80, 443 |
| front | Site public Next.js (`https://wisal.ma`) | non (via Caddy) |
| admin | Back-office Next.js (`https://admin.wisal.ma`, port interne 3200) | non (via Caddy) |
| api | API Express (`https://api.wisal.ma`), applique les migrations au démarrage | non (via Caddy) |
| worker | Emails, SLA des leads, résumés, alertes, publications programmées | non |
| postgres | Bases `wisal` et `openfga` | non |
| redis | Files de tâches | non |
| openfga | Autorisations (clé partagée) | non |
| clamav | Antivirus des documents privés (flux jusqu'à 60 Mo, pour les fichiers Lab de 50 Mo) | non |

Adresses publiques : `https://wisal.ma` (adresse canonique, `www.wisal.ma` y redirige), `https://api.wisal.ma`, `https://media.wisal.ma` (photos publiques, domaine sans cookies), `https://admin.wisal.ma` (back-office de l'équipe, jamais indexé).

Limites d'envoi (Caddy) : 2 Mo pour le site et l'admin (formulaires), 110 Mo pour l'API (10 photos de 10 Mo, documents privés de 25 Mo, fichiers Lab de 50 Mo). ClamAV est configuré par le compose pour accepter des flux de 60 Mo (25 Mo par défaut) ; vérification : `$DC exec clamav grep StreamMaxLength /etc/clamav/clamd.conf`.

Adresse IP des visiteurs : Caddy est le seul proxy devant l'API (`TRUST_PROXY_HOPS=1`, forcé par le compose). L'API retient l'adresse ajoutée par Caddy, jamais celle qu'un visiteur écrirait lui-même dans `X-Forwarded-For`. Les rendus serveur du site (tous depuis la même adresse interne) s'identifient par l'en-tête `X-Wisal-Internal` (jeton `API_INTERNAL_TOKEN`) et ne sont pas comptés dans la limite globale de requêtes.

## 1. Le serveur : netcup (décision du 17/12/2026)

> **Marouane a choisi netcup** (hébergeur allemand, netcup GmbH) pour le serveur de production. Ce choix **remplace** le VPS SSD - M de Capconnect envisagé plus tôt. Le domaine wisal.ma reste enregistré chez Capconnect : seuls ses enregistrements DNS pointeront vers netcup.

### Offres VPS x86 (relevé du 17/12/2026, contrat 12 mois, prix mensuels HT ; TTC à 19 % de TVA allemande)

| Offre | vCPU | RAM | Disque | € HT/mois | € TTC/mois |
|---|---|---|---|---|---|
| VPS 1000 G12.5 | 4 | 8 Go | 128 Go | 14,50 | 16,68 |
| VPS 2000 G12.5 | 8 | 16 Go | 256 Go | 26,92 | 30,96 |
| VPS 4000 G12.5 | 12 | 32 Go | 512 Go | 45,36 | 52,16 |

Source : [netcup — VPS](https://www.netcup.com/en/server/vps). Durées proposées : 1, 12 ou 24 mois (12 mois ≈ −13 %, 24 mois ≈ −26 % d'après la même page). Une société marocaine facturée depuis l'Allemagne ne paie normalement pas la TVA allemande : **à vérifier à la commande** (numéro d'identification de la société).

**Recommandation : VPS 2000 G12.5 (8 vCPU, 16 Go, 256 Go).** Besoins mesurés ou estimés de la pile :
- ClamAV : 1,2 Go de signatures en mémoire, jusqu'à 2,5 Go pendant la mise à jour quotidienne ;
- PostgreSQL + PostGIS (~1 Go), Redis, OpenFGA, API, worker, site, admin, Caddy (~2 Go ensemble) ;
- construction des images du site et de l'admin sur le serveur : ~2 Go chacune, ponctuellement ;
- **carte de secours hébergée** (fichier PMTiles du Maroc servi par Caddy : disque surtout, taille à mesurer) et **Photon** pour les adresses (2 à 4 Go de RAM d'après sa documentation, index à mesurer) — utilisés quand le quota gratuit Google approche.
Avec 16 Go et 256 Go, tout tient avec de la marge.

**VPS 1000 G12.5 (8 Go) : possible au lancement** si Photon reste arrêté tant que Google Places est dans son quota gratuit (on l'active plus tard en passant au VPS 2000 — netcup permet de monter en gamme ; vérifier les conditions dans le panneau client). Avec 8 Go, ne jamais construire les images pendant les heures de trafic.

**Emplacement : Amsterdam (AMS) ou Nuremberg (NUE)** — les emplacements proposés sont Vienne, Nuremberg, Amsterdam, Manassas (États-Unis) et Singapour, et **l'emplacement ne peut plus être changé après la commande** ([netcup — VPS](https://www.netcup.com/en/server/vps), [emplacements](https://www.netcup.com/en/about-netcup/server-locations)). Pour des utilisateurs au Maroc, éviter Manassas et Singapour. Entre les trois sites européens, l'écart de latence vers le Maroc n'a pas été mesuré ici : **choisir Nuremberg par défaut** (site historique de netcup) ou Amsterdam ; ne pas choisir « No preference » pour garder un emplacement connu (utile pour la déclaration CNDP).

Ce qui est inclus ou disponible (sources : [configuration réseau](https://www.netcup.com/en/helpcenter/documentation/server/network-configuration), [pare-feu netcup](https://www.netcup.com/en/blog/webhosting/new-netcup-firewall)) :
- **une IPv4 fixe et un sous-réseau IPv6 /64** (option réseau par défaut « IPv4 and IPv6 connectivity ») ;
- **pare-feu réseau gratuit** dans le Server Control Panel (SCP), activé par défaut sur les nouvelles commandes depuis le 9/12/2025 ; **le port 25 sortant y est bloqué par défaut** (sans conséquence : les emails partent par l'API Resend en HTTPS). netcup précise qu'il ne remplace pas un pare-feu local : **ufw reste obligatoire** (section 2) ;
- **instantanés (snapshots)** et console distante ; trafic « inclus » sans quota précisé sur la page (politique d'usage raisonnable : **à vérifier** dans les conditions de netcup) ;
- reverse DNS, système de secours (rescue), langues du support : **non vérifiés** ici, à consulter dans le SCP / l'aide netcup.

### Commander et installer

1. Commander le **VPS 2000 G12.5** (ou 1000) sur netcup.com, durée 12 mois, emplacement **Nuremberg** (ou Amsterdam), option réseau **IPv4 + IPv6**.
2. Dans le **SCP** (Server Control Panel) → *Media* / *Images* : installer **Ubuntu 24.04 LTS** (« minimal » si proposé), et **déposer votre clé SSH publique** pendant l'installation. Ne pas utiliser de mot de passe root.
3. Dans le SCP → *Firewall* : vérifier qu'une politique n'autorise en entrée que **22/tcp, 80/tcp, 443/tcp et 443/udp** (HTTP/3).
4. Faire un **instantané** juste après l'installation (point de retour propre).
5. Envoyer à l'intégrateur l'**adresse IPv4** et l'**IPv6** du serveur (jamais de mot de passe ni de clé privée).
6. **Reverse DNS** : facultatif. Wisal envoie ses emails via Resend (leurs serveurs, leur réputation) : le rDNS du VPS n'intervient pas. Si un jour le serveur envoie lui-même des emails, régler le rDNS sur `wisal.ma` dans le SCP.

> **Conséquence légale :** les données personnelles sont hébergées en **Allemagne (Union européenne), chez netcup GmbH**. Le client doit faire sa déclaration CNDP (loi 09-08) en déclarant ce transfert hors du Maroc (procédure « demande de transfert à l'étranger » sur cndp.ma) ; à faire confirmer par son conseil. Le site ne promet pas d'hébergement au Maroc.

## 2. Préparer le serveur

Tout le durcissement initial est dans **`deploy/bootstrap-ubuntu.sh`** (idempotent : on peut le relancer). Connecté en `root` (par clé SSH) sur le VPS neuf :

```bash
# Copier le script depuis votre poste : scp deploy/bootstrap-ubuntu.sh root@IP_DU_VPS:/root/
bash /root/bootstrap-ubuntu.sh --dry-run     # affiche ce qui serait fait
bash /root/bootstrap-ubuntu.sh               # applique
```

Il crée l'utilisateur `wisal` (sudo, clé SSH copiée depuis root), interdit la connexion par mot de passe et la connexion root, active ufw (22, 80, 443, 443/udp), fail2ban, les mises à jour de sécurité automatiques, installe Docker Engine + le plugin Compose depuis le dépôt officiel Docker, crée un fichier d'échange (swap) proportionné à la RAM et limite la taille des journaux système. **Le serveur reste en UTC** (les dates sont stockées en UTC et l'application affiche l'heure de Casablanca) : ne pas changer le fuseau du système.

Avant de fermer la session root, **ouvrir une seconde session** `ssh wisal@IP_DU_VPS` pour vérifier que l'accès fonctionne.

> Docker publie les ports sans passer par `ufw` : c'est pourquoi le compose n'expose **que** Caddy (80/443). Ne jamais ajouter de `ports:` sur les autres services. Le pare-feu réseau netcup bloque de toute façon le reste en amont.

## 3. Enregistrements DNS chez Capconnect

Le domaine **wisal.ma** est chez Capconnect. **Il est actuellement suspendu : le réactiver d'abord.** Cause constatée le 17/12/2026 dans l'espace client Capconnect : « Identité ANRT à compléter » — le titulaire enregistré doit téléverser une pièce d'identité à son nom exact (Mes domaines → bandeau sous WISAL.MA). Tant qu'il est suspendu, rien ne répond et Let's Encrypt ne peut pas délivrer les certificats.

Dans la zone DNS de wisal.ma (chez Capconnect), remplacer `IP_DU_VPS` par l'IPv4 du serveur netcup et `IPV6_DU_VPS` par une adresse de son sous-réseau IPv6 /64 (par exemple `préfixe::1`, configurée sur le serveur) :

| Type | Nom | Valeur | TTL |
|---|---|---|---|
| A | `@` (wisal.ma) | IP_DU_VPS | 3600 |
| A | `www` | IP_DU_VPS | 3600 |
| A | `api` | IP_DU_VPS | 3600 |
| A | `media` | IP_DU_VPS | 3600 |
| A | `admin` | IP_DU_VPS | 3600 |
| AAAA | `@`, `www`, `api`, `media`, `admin` | IPV6_DU_VPS (facultatif) | 3600 |
| CAA | `@` | `0 issue "letsencrypt.org"` | 3600 |

netcup fournit un /64 IPv6 : ajouter les AAAA **après avoir vérifié** depuis l'extérieur que l'adresse répond (`curl -6 http://[IPV6]`) ; une IPv6 fausse fait échouer les certificats.

**Emails (Resend)**, expéditeur `noreply@mail.wisal.ma` : dans Resend → *Domains* → *Add domain* → `mail.wisal.ma`. Resend affiche les valeurs exactes à recopier chez Capconnect ; elles ont cette forme :

| Type | Nom | Valeur | Rôle |
|---|---|---|---|
| MX | `send.mail` | `feedback-smtp.<région>.amazonses.com` (priorité 10) | retours d'envoi |
| TXT | `send.mail` | `v=spf1 include:amazonses.com ~all` | **SPF** |
| TXT | `resend._domainkey.mail` | clé publique fournie par Resend (`p=MIGf…`) | **DKIM** |
| TXT | `_dmarc` | `v=DMARC1; p=none; rua=mailto:dmarc@wisal.ma` | **DMARC** (passer à `p=quarantine` après 2–4 semaines sans erreur) |

Puis cliquer sur *Verify* dans Resend. Vérifier la propagation : `dig +short wisal.ma`, `dig +short TXT resend._domainkey.mail.wisal.ma`.

## 4. Connexion Google

Dans la console Google Cloud → *Identifiants* → client OAuth « Web » (identifiant `19015575017-…apps.googleusercontent.com`), **Origines JavaScript autorisées** :

- `https://wisal.ma`
- `https://www.wisal.ma`
- `http://localhost:3000` (développement)

Aucune URI de redirection, **aucun secret client** n'est utilisé (le site reçoit un jeton signé par Google, vérifié par l'API). Reporter l'identifiant dans `GOOGLE_CLIENT_ID` du fichier `.env`.

## 5. Installer Wisal

En tant qu'utilisateur `wisal` :

```bash
sudo mkdir -p /opt/wisal && sudo chown wisal:wisal /opt/wisal && cd /opt/wisal
git clone https://github.com/bicher20/wisal-backend.git
git clone https://github.com/bicher20/wisal-front.git      # construit sur le VPS (adresses wisal.ma figées dans l'image)
git clone https://github.com/bicher20/wisal-admin.git      # idem pour l'admin
cd wisal-backend
cp .env.example .env && chmod 600 .env
```

Les dépôts sont privés : utiliser une *deploy key* GitHub en lecture seule par dépôt, ou un jeton à portée limitée. Pour récupérer les images de l'API : `echo <JETON_read:packages> | docker login ghcr.io -u bicher20 --password-stdin`.

Remplir `.env` (chaque secret : `openssl rand -hex 32`) :

- `NODE_ENV=production`, `WEB_URL=https://wisal.ma`, `ADMIN_URL=https://admin.wisal.ma`, `COOKIE_DOMAIN=` (vide), `MEDIA_PUBLIC_URL=https://media.wisal.ma`
- `JWT_SECRET`, `TOKEN_PEPPER`, `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `OPENFGA_PRESHARED_KEY` : secrets générés
- `RESEND_API_KEY` (Resend → *API Keys*, droit « Sending access » sur mail.wisal.ma), `EMAIL_FROM="Wisal <noreply@mail.wisal.ma>"`
- `GOOGLE_CLIENT_ID`, `WISAL_DOMAIN=wisal.ma`, `ACME_EMAIL=` (une adresse lue régulièrement)
- `WISAL_VERSION=` sha du dernier commit vert de wisal-backend (ou `latest` pour le premier déploiement)
- `API_INTERNAL_TOKEN` et `REVALIDATE_TOKEN` : secrets générés ; le compose les transmet aussi au site (variables serveur, jamais `NEXT_PUBLIC_`). Sans `API_INTERNAL_TOKEN`, les rendus du site partagent la limite d'une seule adresse IP (600 requêtes / 15 min) ; sans `REVALIDATE_TOKEN`, une page publiée dans le CMS n'apparaît qu'à l'expiration du cache.

## 6. Premier démarrage

```bash
DC="docker compose -f deploy/docker-compose.yml --env-file .env"

# 1) Vérifier la configuration (doit ne rien afficher)
$DC config -q

# 2) Infrastructure
$DC up -d postgres redis openfga-migrate openfga clamav

# 3) Autorisations : créer le store et le modèle (une seule fois), puis reporter les 2 lignes affichées dans .env
$DC run --rm --no-deps api node dist/scripts/authz-bootstrap.js
#    → OPENFGA_STORE_ID=…  OPENFGA_MODEL_ID=…  à copier dans .env

# 4) Vérifier le Caddyfile, construire le site puis tout démarrer (les migrations s'appliquent au démarrage de l'API)
$DC run --rm --no-deps caddy caddy validate --config /etc/caddy/Caddyfile
$DC build front admin
$DC up -d
$DC ps          # tous les services « healthy » (ClamAV met jusqu'à 5 minutes au premier démarrage)

# 5) Premier super admin (le mot de passe est demandé dans le terminal, jamais en argument)
$DC run --rm api node dist/scripts/create-super-admin.js --email prenom@wisal.ma --first Prénom --last Nom --phone 06XXXXXXXX
```

### Tests de fumée

```bash
curl -sI https://wisal.ma | head -1                       # HTTP/2 200
curl -sI https://www.wisal.ma | grep -i location           # → https://wisal.ma/
curl -s https://api.wisal.ma/health/live                    # {"status":"ok"…}
curl -s https://api.wisal.ma/health                         # base et Redis : {"status":"ok",…}
curl -sI https://admin.wisal.ma/connexion | head -1         # HTTP/2 200 (en-tête X-Robots-Tag: noindex)
```

Puis dans un navigateur : créer un compte (le code arrive par email), publier une annonce test avec photos, la valider depuis l'admin, la contacter sans compte, vérifier l'email reçu par l'équipe.

## 7. Sauvegardes

`deploy/backup.sh` sauvegarde chaque nuit les bases `wisal` et `openfga` (`pg_dump`, format compressé) et tous les fichiers (`storage`), vérifie les archives, garde 14 jours en local et, si `RCLONE_REMOTE` est renseigné, copie hors du VPS (Backblaze B2, Scaleway, OVH Object Storage… configuré avec `rclone config`).

```bash
sudo mkdir -p /var/backups/wisal && sudo chown wisal:wisal /var/backups/wisal
crontab -e
# 30 3 * * * cd /opt/wisal/wisal-backend && ./deploy/backup.sh >> /var/log/wisal-backup.log 2>&1
```

Une sauvegarde qui reste sur le VPS ne protège pas d'une panne du VPS, et les **instantanés netcup ne sont pas une sauvegarde externe** (ils vivent avec le serveur). La sauvegarde automatique Capconnect ne s'applique plus depuis le choix de netcup. **Question ouverte (Marouane) : où envoyer la copie externe ?**
- **netcup Storage Space** : 250 Go à 5,00 €/mois (500 Go à 8,00 €, 1 To à 15,00 €), stockage redondant monté en **NFS** depuis le serveur ([netcup — Storage Space](https://netcup.com/en/server/storage-space)). Simple, même cadre légal (Allemagne), mais même fournisseur : une suspension du compte toucherait serveur et sauvegardes.
- **Un autre fournisseur** via `RCLONE_REMOTE` (Backblaze B2, Scaleway, OVH Object Storage…) : indépendant de netcup ; vérifier le pays de stockage pour la CNDP.
Recommandation : Storage Space 250 Go pour démarrer (les sauvegardes compressées de 14 jours tiennent largement), et une seconde copie chez un autre fournisseur quand l'activité le justifie. Dans tous les cas : **faire un instantané netcup avant chaque mise à jour** (section 9) et tester une restauration avant la mise en ligne.

**Chiffrement (audit sécurité du 18/12/2026)** : les archives sont chiffrées avec [age](https://age-encryption.org) dès que `BACKUP_AGE_RECIPIENTS` est renseigné, et **aucune copie distante n'est faite en clair** (`RCLONE_REMOTE` sans clé = erreur). Générer la paire de clés sur un poste personnel, jamais sur le VPS :

```bash
age-keygen -o wisal-sauvegardes.key     # garder ce fichier hors ligne (2 copies : Marouane et le client)
# copier la ligne « public key: age1… » dans BACKUP_AGE_RECIPIENTS du .env du serveur
```

Restauration (à tester une fois par mois sur un serveur de test) — déchiffrer d'abord les trois archives avec la clé privée :

```bash
for f in /var/backups/wisal/*-AAAAMMJJ-HHMMSS.*.age; do age -d -i wisal-sauvegardes.key -o "${f%.age}" "$f"; done
$DC stop api worker front
$DC exec -T postgres pg_restore -U wisal -d wisal --clean --if-exists < /var/backups/wisal/wisal-AAAAMMJJ-HHMMSS.dump
$DC exec -T postgres pg_restore -U wisal -d openfga --clean --if-exists < /var/backups/wisal/openfga-AAAAMMJJ-HHMMSS.dump
$DC run --rm --no-deps -T api sh -c 'rm -rf /app/storage/* && tar -C /app -xzf -' < /var/backups/wisal/storage-AAAAMMJJ-HHMMSS.tar.gz
$DC up -d
```

Back-office limité à certaines adresses IP (facultatif) : `ADMIN_ALLOWED_IPS="IP1/32 IP2/32"` dans `.env` puis `$DC up -d caddy` ; s'applique à `admin.<domaine>` et à `/api/admin/*` (les autres visiteurs reçoivent une page 404). Voir aussi `docs/securite.md`.

## 8. Journaux et supervision

- Journaux : `$DC logs -f api worker` ; rotation automatique (5 × 10 Mo par conteneur, fixé dans le compose).
- Recommandé avant la mise en ligne : une sonde externe (Uptime Kuma ou Better Stack) sur `https://wisal.ma` et `https://api.wisal.ma/health/live`, et une alerte disque à 80 %.

## 9. Mise à jour

Chaque push sur `main` de wisal-backend publie l'image `ghcr.io/bicher20/wisal-backend:<sha>` une fois la CI verte.

```bash
# 1. Instantané netcup depuis le SCP (retour arrière complet en quelques minutes)
cd /opt/wisal/wisal-backend && git pull
./deploy/backup.sh                                  # toujours avant une mise à jour
# mettre WISAL_VERSION=<nouveau sha> dans .env
$DC pull api worker && $DC up -d api worker         # coupure de quelques secondes ; migrations appliquées au démarrage
# Si authz/model.fga a changé (cas de la mise à jour « sécurité » du 18/12/2026) : nouvelle version du modèle dans le même store,
# puis reporter le nouvel OPENFGA_MODEL_ID dans .env et redémarrer api et worker (même commande qu'à la section 6, avec --store)
#   … authz:bootstrap -- --store <OPENFGA_STORE_ID>

# Site public
git -C ../wisal-front pull && $DC build front && $DC up -d front

# Admin
git -C ../wisal-admin pull && $DC build admin && $DC up -d admin
```

## 10. Retour arrière

- **API / worker** : remettre l'ancien sha dans `WISAL_VERSION`, puis `$DC up -d api worker`.
- **Site** : `git -C ../wisal-front checkout <ancien commit>` puis `$DC build front && $DC up -d front`.
- **Admin** : `git -C ../wisal-admin checkout <ancien commit>` puis `$DC build admin && $DC up -d admin`.
- **Si la mise à jour contenait une migration de base incompatible** avec l'ancienne version (rare ; signalé dans le message de commit), restaurer la sauvegarde faite juste avant (section 7).

## 11. Checklist de mise en ligne

- [ ] Domaine wisal.ma réactivé chez Capconnect, enregistrements A (+ CAA) en place et propagés
- [ ] VPS netcup commandé (VPS 2000 G12.5 conseillé, Nuremberg ou Amsterdam, Ubuntu 24.04, clé SSH), pare-feu SCP vérifié, `deploy/bootstrap-ubuntu.sh` passé, instantané initial fait
- [ ] Copie externe des sauvegardes choisie et testée (netcup Storage Space ou autre fournisseur)
- [ ] Déclaration CNDP déposée, avec le transfert vers l'Allemagne (netcup GmbH)
- [ ] `.env` complet, en `chmod 600`, secrets uniques générés avec `openssl rand -hex 32`
- [ ] `$DC config -q` et `caddy validate` sans erreur ; tous les services « healthy »
- [ ] Certificats HTTPS délivrés pour wisal.ma, www, api, media, admin
- [ ] Domaine d'envoi `mail.wisal.ma` vérifié dans Resend (SPF, DKIM, DMARC) ; email test reçu hors spam
- [ ] Origines Google ajoutées ; connexion Google testée sur https://wisal.ma
- [ ] Store OpenFGA créé, identifiants dans `.env`
- [ ] Premier super admin créé, double authentification activée
- [ ] Sauvegarde nocturne active **et copiée hors du VPS** ; une restauration testée
- [ ] Sonde de disponibilité et alerte disque configurées
- [ ] Fournisseur de tuiles de carte de production choisi (OpenStreetMap interdit l'usage intensif)
- [ ] Pages légales (mentions, confidentialité, conditions) publiées depuis le CMS ; déclaration CNDP faite
- [ ] Tests de fumée (section 6) passés

## 12. PostGIS (recherche géographique)

**Première installation** : rien à faire. Le compose utilise directement `postgis/postgis:16-3.5-alpine` (PostgreSQL 16 + PostGIS 3.5, base Alpine) et la migration `0022_postgis` active l'extension (`CREATE EXTENSION IF NOT EXISTS postgis`) : l'utilisateur `wisal` est propriétaire du serveur PostgreSQL dans notre déploiement Docker, il a donc le droit de le faire.

**Base déjà en production avec l'ancienne image `postgres:16-alpine`** (cas d'une mise en ligne faite avant l'intégration de PostGIS) — dans cet ordre, sans sauter d'étape :

1. **Instantané netcup** du serveur (panneau SCP), puis sauvegarde : `./deploy/backup.sh`.
2. **Vérifier la sauvegarde avant tout** : restaurer l'archive dans une base temporaire et comparer les comptes de lignes :
   ```bash
   $DC exec -T postgres createdb -U wisal verif_restore
   $DC exec -T postgres pg_restore -U wisal -d verif_restore < /var/backups/wisal/wisal-AAAAMMJJ-HHMMSS.dump
   for t in users listings leads documents; do
     $DC exec -T postgres psql -U wisal -Atc "select '$t', (select count(*) from $t) " wisal
     $DC exec -T postgres psql -U wisal -Atc "select '$t', (select count(*) from $t) " verif_restore
   done
   $DC exec -T postgres dropdb -U wisal verif_restore
   ```
   Les chiffres doivent être identiques ; sinon, on s'arrête.
3. **Changer d'image sur le même volume** : arrêter `api`, `worker` et `front`, mettre à jour le dépôt (le compose porte déjà la nouvelle image), puis `$DC up -d postgres`. Contrôler `select version();` et les comptes de lignes. Même version majeure (16) et même famille Alpine : les données et les règles de tri sont compatibles. **Ne jamais passer d'une image Alpine à une image Debian sur un volume existant.**
4. **Migrer** : `$DC run --rm migrate` (crée l'extension, les colonnes `location`, `location_public`, `location_flag`, `neighborhood_id`, la table `neighborhoods`, les index GiST et les déclencheurs). L'ajout des colonnes réécrit la table `listings` : quelques secondes pour quelques milliers d'annonces, à faire hors heures de pointe.
5. **Contrôles** :
   ```sql
   select location_flag, count(*) from listings group by 1;            -- répartition ok / missing / invalid / outside_morocco
   select count(*) from listings where location is not null
     and (abs(ST_X(location::geometry) - lng) > 1e-9 or abs(ST_Y(location::geometry) - lat) > 1e-9);  -- doit valoir 0
   explain analyze select id from listings
     where ST_DWithin(location_public, ST_SetSRID(ST_MakePoint(-7.5898, 33.5731), 4326)::geography, 1000);  -- « listings_location_public_gist »
   ```
6. Redémarrer `api`, `worker`, `front`, puis les tests de fumée (section 6).

**Retour arrière** (lat/lng ne sont jamais modifiés : aucune coordonnée perdue) :
1. Arrêter `api` et `worker`.
2. Lancer `drizzle/rollback/0022-0024_postgis.down.sql` (mode d'emploi en tête du fichier) : supprime déclencheurs, fonctions, colonnes, table `neighborhoods`, et efface ces migrations du journal Drizzle.
3. Seulement si l'on veut revenir à l'image `postgres:16-alpine` : `DROP EXTENSION postgis;` **d'abord** (sinon PostgreSQL ne démarre plus faute de bibliothèque PostGIS), puis changer l'image dans le compose et `$DC up -d postgres`.
4. En dernier recours : restaurer l'instantané netcup pris à l'étape 1.
