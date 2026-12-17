# Déploiement de Wisal sur wisal.ma

Ce guide part d'un VPS vierge et va jusqu'à la mise en ligne. Tout tourne dans Docker Compose (`deploy/docker-compose.yml`) :

| Service | Rôle | Exposé |
|---|---|---|
| caddy | HTTPS automatique (Let's Encrypt), redirections, en-têtes de sécurité | 80, 443 |
| front | Site public Next.js (`https://wisal.ma`) | non (via Caddy) |
| api | API Express (`https://api.wisal.ma`), applique les migrations au démarrage | non (via Caddy) |
| worker | Emails, SLA des leads, résumés, alertes, publications programmées | non |
| postgres | Bases `wisal` et `openfga` | non |
| redis | Files de tâches | non |
| openfga | Autorisations (clé partagée) | non |
| clamav | Antivirus des documents privés | non |

Adresses publiques : `https://wisal.ma` (adresse canonique, `www.wisal.ma` y redirige), `https://api.wisal.ma`, `https://media.wisal.ma` (photos publiques, domaine sans cookies), `https://admin.wisal.ma` (réservé à l'admin, page d'attente pour l'instant).

## 1. Choisir le VPS

**Recommandation : 4 vCPU, 8 Go de RAM, 80 Go de SSD NVMe, Ubuntu 24.04 LTS.**

Pourquoi 8 Go : l'antivirus ClamAV garde environ 1,2 Go de signatures en mémoire et monte jusqu'à 2,5 Go pendant sa mise à jour quotidienne ; PostgreSQL (~1 Go), l'API, le worker, le site et OpenFGA (~1,5 Go ensemble) ; et la construction de l'image du site sur le VPS demande ~2 Go ponctuellement. Avec 4 Go, le serveur swapperait ou tuerait l'antivirus. Les limites mémoire de chaque service sont fixées dans le compose.

Disque : 80 Go couvrent le système, les images Docker, la base et plusieurs milliers d'annonces avec photos. Au-delà, on passe au stockage externe S3 (procédure de migration prévue, voir `docs/00-decisions.md`).

> **Décision du 17/12/2026 (Marouane) : VPS SSD - M chez Capconnect** — 6 vCPU, 12 Go de RAM, 200 Go SSD, port 300 Mbit/s, datacenter dans l'Union européenne, avec la **sauvegarde automatique Capconnect** activée (copie hors serveur ; confirmer avec Capconnect qu'elle est stockée ailleurs que sur le serveur lui-même).
> Ce choix couvre largement le minimum ci-dessus (marge pour l'antivirus, la construction du site et la croissance) et regroupe domaine et serveur chez le même fournisseur.
> **Conséquence légale :** les données personnelles sont hébergées hors du Maroc. Le client doit faire sa déclaration CNDP (loi 09-08) en y déclarant le transfert vers l'Union européenne (procédure « demande de transfert à l'étranger » sur cndp.ma) ; à faire confirmer par son conseil. Le site ne promet pas d'hébergement au Maroc.

## 2. Préparer le serveur

Connecté en `root` sur le VPS neuf :

```bash
# Mises à jour et utilisateur dédié
apt update && apt -y upgrade
adduser --disabled-password --gecos "" wisal
usermod -aG sudo wisal
mkdir -p /home/wisal/.ssh && cp ~/.ssh/authorized_keys /home/wisal/.ssh/ && chown -R wisal:wisal /home/wisal/.ssh

# Pare-feu : SSH, HTTP, HTTPS uniquement
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 443/udp
ufw --force enable

# SSH par clé uniquement
sed -i 's/^#\?PasswordAuthentication .*/PasswordAuthentication no/; s/^#\?PermitRootLogin .*/PermitRootLogin no/' /etc/ssh/sshd_config
systemctl restart ssh

# Mises à jour de sécurité automatiques
apt -y install unattended-upgrades fail2ban
dpkg-reconfigure -f noninteractive unattended-upgrades

# Docker (dépôt officiel) + plugin Compose
curl -fsSL https://get.docker.com | sh
usermod -aG docker wisal
```

> Docker publie les ports sans passer par `ufw` : c'est pourquoi le compose n'expose **que** Caddy (80/443). Ne jamais ajouter de `ports:` sur les autres services.

## 3. Enregistrements DNS chez Capconnect

Le domaine **wisal.ma** est chez Capconnect. **Il est actuellement suspendu : le réactiver d'abord** (email du titulaire à confirmer, renouvellement ou pièces `.ma` à fournir, depuis l'espace client ou le support Capconnect). Tant qu'il est suspendu, rien ne répond et Let's Encrypt ne peut pas délivrer les certificats.

Dans la zone DNS de wisal.ma, remplacer `IP_DU_VPS` (et `IPV6_DU_VPS` si le VPS en a une) :

| Type | Nom | Valeur | TTL |
|---|---|---|---|
| A | `@` (wisal.ma) | IP_DU_VPS | 3600 |
| A | `www` | IP_DU_VPS | 3600 |
| A | `api` | IP_DU_VPS | 3600 |
| A | `media` | IP_DU_VPS | 3600 |
| A | `admin` | IP_DU_VPS | 3600 |
| AAAA | `@`, `www`, `api`, `media`, `admin` | IPV6_DU_VPS (facultatif) | 3600 |
| CAA | `@` | `0 issue "letsencrypt.org"` | 3600 |

N'ajouter les AAAA que si l'IPv6 du VPS fonctionne réellement : une IPv6 fausse fait échouer les certificats.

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
$DC build front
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
curl -sI https://admin.wisal.ma | head -1                   # 503 (page d'attente)
```

Puis dans un navigateur : créer un compte (le code arrive par email), publier une annonce test avec photos, la valider depuis l'admin quand il sera en ligne, la contacter sans compte, vérifier l'email reçu par l'équipe.

## 7. Sauvegardes

`deploy/backup.sh` sauvegarde chaque nuit les bases `wisal` et `openfga` (`pg_dump`, format compressé) et tous les fichiers (`storage`), vérifie les archives, garde 14 jours en local et, si `RCLONE_REMOTE` est renseigné, copie hors du VPS (Backblaze B2, Scaleway, OVH Object Storage… configuré avec `rclone config`).

```bash
sudo mkdir -p /var/backups/wisal && sudo chown wisal:wisal /var/backups/wisal
crontab -e
# 30 3 * * * cd /opt/wisal/wisal-backend && ./deploy/backup.sh >> /var/log/wisal-backup.log 2>&1
```

Une sauvegarde qui reste sur le VPS ne protège pas d'une panne du VPS : la **sauvegarde automatique Capconnect** (choisie le 17/12/2026) sert de copie externe ; vérifier avant la mise en ligne qu'elle est conservée hors du serveur et tester une restauration. `RCLONE_REMOTE` reste disponible pour une seconde copie.

Restauration (à tester une fois par mois sur un serveur de test) :

```bash
$DC stop api worker front
$DC exec -T postgres pg_restore -U wisal -d wisal --clean --if-exists < /var/backups/wisal/wisal-AAAAMMJJ-HHMMSS.dump
$DC exec -T postgres pg_restore -U wisal -d openfga --clean --if-exists < /var/backups/wisal/openfga-AAAAMMJJ-HHMMSS.dump
$DC run --rm --no-deps -T api sh -c 'rm -rf /app/storage/* && tar -C /app -xzf -' < /var/backups/wisal/storage-AAAAMMJJ-HHMMSS.tar.gz
$DC up -d
```

## 8. Journaux et supervision

- Journaux : `$DC logs -f api worker` ; rotation automatique (5 × 10 Mo par conteneur, fixé dans le compose).
- Recommandé avant la mise en ligne : une sonde externe (Uptime Kuma ou Better Stack) sur `https://wisal.ma` et `https://api.wisal.ma/health/live`, et une alerte disque à 80 %.

## 9. Mise à jour

Chaque push sur `main` de wisal-backend publie l'image `ghcr.io/bicher20/wisal-backend:<sha>` une fois la CI verte.

```bash
cd /opt/wisal/wisal-backend && git pull
./deploy/backup.sh                                  # toujours avant une mise à jour
# mettre WISAL_VERSION=<nouveau sha> dans .env
$DC pull api worker && $DC up -d api worker         # coupure de quelques secondes ; migrations appliquées au démarrage

# Site public
git -C ../wisal-front pull && $DC build front && $DC up -d front
```

## 10. Retour arrière

- **API / worker** : remettre l'ancien sha dans `WISAL_VERSION`, puis `$DC up -d api worker`.
- **Site** : `git -C ../wisal-front checkout <ancien commit>` puis `$DC build front && $DC up -d front`.
- **Si la mise à jour contenait une migration de base incompatible** avec l'ancienne version (rare ; signalé dans le message de commit), restaurer la sauvegarde faite juste avant (section 7).

## 11. Checklist de mise en ligne

- [ ] Domaine wisal.ma réactivé chez Capconnect, enregistrements A (+ CAA) en place et propagés
- [ ] VPS SSD - M Capconnect commandé, sauvegarde automatique active ; déclaration CNDP avec transfert vers l'UE déposée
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
