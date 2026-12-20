#!/usr/bin/env bash
# Durcissement initial d'un VPS Ubuntu 24.04 neuf pour Wisal (netcup), puis installation de Dokploy.
# Idempotent : peut être relancé sans danger. À lancer en root, connecté par clé SSH.
#   bash bootstrap-ubuntu.sh --dry-run                     # affiche les actions sans rien changer
#   bash bootstrap-ubuntu.sh                               # durcissement seul (SSH, pare-feu, fail2ban, Docker…)
#   bash bootstrap-ubuntu.sh --dokploy                     # durcissement + installation officielle de Dokploy
#   bash bootstrap-ubuntu.sh --nfs-sauvegardes IP:/chemin  # en plus : monte netcup Storage Space (NFS) pour les sauvegardes
# Variables facultatives : DEPLOY_USER (défaut wisal), SWAP_GB (défaut 4)
# Guide : docs/09-deploiement.md (sections 3 et 4).
set -euo pipefail

DRY_RUN=0
AVEC_DOKPLOY=0
NFS_SOURCE=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY_RUN=1; shift ;;
    --dokploy) AVEC_DOKPLOY=1; shift ;;
    --nfs-sauvegardes) NFS_SOURCE="${2:-}"; shift 2 ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) echo "Paramètre inconnu : $1" >&2; exit 2 ;;
  esac
done
if [[ -n "$NFS_SOURCE" && ! "$NFS_SOURCE" =~ ^[A-Za-z0-9.:-]+:/[A-Za-z0-9._/-]*$ ]]; then
  echo "--nfs-sauvegardes attend ADRESSE:/chemin (valeur affichée dans le panneau netcup du Storage Space)" >&2
  exit 2
fi
DEPLOY_USER="${DEPLOY_USER:-wisal}"
[[ "$DEPLOY_USER" =~ ^[a-z_][a-z0-9_-]{0,30}$ ]] || { echo "DEPLOY_USER invalide" >&2; exit 2; }

log() { printf '\n==> %s\n' "$*"; }
run() {
  if [[ $DRY_RUN -eq 1 ]]; then printf '[simulation] %s\n' "$*"; else bash -c "$*"; fi
}

[[ $EUID -eq 0 || $DRY_RUN -eq 1 ]] || { echo "À lancer en root (sudo -i)." >&2; exit 1; }
# shellcheck disable=SC1091
. /etc/os-release
[[ "${ID:-}" == "ubuntu" && "${VERSION_ID:-}" == "24.04" ]] || echo "Attention : prévu pour Ubuntu 24.04 (détecté : ${PRETTY_NAME:-inconnu})." >&2

# Garde-fou : ne jamais couper SSH sans clé autorisée pour l'utilisateur de déploiement
if [[ $DRY_RUN -eq 0 && ! -s /root/.ssh/authorized_keys ]]; then
  echo "Aucune clé dans /root/.ssh/authorized_keys : déposez votre clé SSH publique avant (SCP netcup ou ssh-copy-id)." >&2
  exit 1
fi

log "Mises à jour du système"
run "export DEBIAN_FRONTEND=noninteractive; apt-get update -q && apt-get -y -q upgrade"
run "export DEBIAN_FRONTEND=noninteractive; apt-get -y -q install ca-certificates curl gnupg ufw fail2ban unattended-upgrades apt-listchanges age git"

log "Utilisateur de déploiement : $DEPLOY_USER"
if ! id "$DEPLOY_USER" >/dev/null 2>&1; then
  run "adduser --disabled-password --gecos '' '$DEPLOY_USER'"
fi
run "usermod -aG sudo '$DEPLOY_USER'"
run "install -d -m 700 -o '$DEPLOY_USER' -g '$DEPLOY_USER' '/home/$DEPLOY_USER/.ssh'"
run "touch '/home/$DEPLOY_USER/.ssh/authorized_keys'"
# Ajoute les clés de root manquantes sans dupliquer
run "while read -r k; do [ -n \"\$k\" ] && grep -qxF \"\$k\" '/home/$DEPLOY_USER/.ssh/authorized_keys' || echo \"\$k\" >> '/home/$DEPLOY_USER/.ssh/authorized_keys'; done < /root/.ssh/authorized_keys"
run "chown '$DEPLOY_USER:$DEPLOY_USER' '/home/$DEPLOY_USER/.ssh/authorized_keys' && chmod 600 '/home/$DEPLOY_USER/.ssh/authorized_keys'"
# sudo sans mot de passe (le compte n'a pas de mot de passe : connexion par clé uniquement)
run "printf '%s ALL=(ALL) NOPASSWD:ALL\n' '$DEPLOY_USER' > '/etc/sudoers.d/90-$DEPLOY_USER' && chmod 440 '/etc/sudoers.d/90-$DEPLOY_USER' && visudo -cf '/etc/sudoers.d/90-$DEPLOY_USER'"

log "SSH : clé uniquement, pas de connexion root"
# Audit sécurité 18/12 : seul l'utilisateur de déploiement, peu d'essais. Redirections LOCALES permises : elles servent
# au tunnel « ssh -L 3000:127.0.0.1:3000 » qui ouvre le panneau Dokploy avant la configuration de son domaine.
run "printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin no\nPubkeyAuthentication yes\nAllowUsers %s\nMaxAuthTries 3\nLoginGraceTime 30\nX11Forwarding no\nAllowAgentForwarding no\nAllowTcpForwarding local\nPermitEmptyPasswords no\n' '$DEPLOY_USER' > /etc/ssh/sshd_config.d/10-wisal.conf"
run "sshd -t && systemctl reload ssh"

log "Pare-feu ufw (en plus du pare-feu réseau netcup) : 22, 80, 443 (+ 443/udp pour HTTP/3)"
# Le port 3000 (panneau Dokploy) n'est PAS ouvert : on l'atteint par tunnel SSH jusqu'à ce que deploy.<domaine>
# fonctionne, puis on le désactive dans Dokploy (Web Server → Disable Port 3000).
# Attention : Docker publie ses ports sans passer par ufw. C'est le pare-feu réseau netcup (SCP → Firewall,
# 22/80/443 seulement) qui bloque réellement le 3000 tant qu'il est publié par Dokploy.
run "ufw default deny incoming && ufw default allow outgoing"
run "ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp && ufw allow 443/udp"
run "ufw --force enable"

log "fail2ban (protection SSH) et mises à jour de sécurité automatiques"
run "printf '[sshd]\nenabled = true\nmaxretry = 5\nbantime = 1h\n\n[recidive]\nenabled = true\nbantime = 1w\nfindtime = 1d\n' > /etc/fail2ban/jail.d/wisal.conf && systemctl enable --now fail2ban && systemctl restart fail2ban"
# Correctifs de sécurité Ubuntu chaque jour ; pas de redémarrage automatique (le faire après un instantané netcup)
run "printf 'APT::Periodic::Update-Package-Lists \"1\";\nAPT::Periodic::Unattended-Upgrade \"1\";\nAPT::Periodic::AutocleanInterval \"7\";\n' > /etc/apt/apt.conf.d/20auto-upgrades"
run "systemctl enable --now unattended-upgrades"

log "Docker Engine + plugin Compose (dépôt officiel Docker)"
# Installé ici depuis le dépôt signé de Docker ; l'installateur de Dokploy le détecte et ne le réinstalle pas.
if ! command -v docker >/dev/null 2>&1; then
  run "install -m 0755 -d /etc/apt/keyrings"
  run "curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc && chmod a+r /etc/apt/keyrings/docker.asc"
  run "echo \"deb [arch=\$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu \${UBUNTU_CODENAME:-\$VERSION_CODENAME} stable\" > /etc/apt/sources.list.d/docker.list"
  run "apt-get update -q && DEBIAN_FRONTEND=noninteractive apt-get -y -q install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin"
fi
run "usermod -aG docker '$DEPLOY_USER'"
# Journaux des conteneurs limités par défaut (le compose fixe aussi ses propres limites)
run "install -d /etc/docker && [ -s /etc/docker/daemon.json ] || printf '{\n  \"log-driver\": \"json-file\",\n  \"log-opts\": { \"max-size\": \"10m\", \"max-file\": \"5\" }\n}\n' > /etc/docker/daemon.json"
run "systemctl enable --now docker"

log "Fichier d'échange (swap)"
RAM_GB=$(awk '/MemTotal/ {printf "%d", ($2/1024/1024)+0.5}' /proc/meminfo)
# 4 Go de swap amortissent les pics (construction des images, mise à jour de ClamAV)
SWAP_GB="${SWAP_GB:-4}"
if ! grep -q '/swapfile' < <(swapon --show); then
  run "fallocate -l ${SWAP_GB}G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile"
  run "grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab"
fi
run "printf 'vm.swappiness=10\n' > /etc/sysctl.d/90-wisal.conf && sysctl -q --system"

log "Journaux système limités (journald)"
run "install -d /etc/systemd/journald.conf.d && printf '[Journal]\nSystemMaxUse=500M\nMaxRetentionSec=1month\n' > /etc/systemd/journald.conf.d/wisal.conf && systemctl restart systemd-journald"

log "Fuseau horaire : on garde UTC"
# Les dates sont stockées en UTC ; l'application affiche l'heure de Casablanca. Ne pas changer le fuseau du système.
run "timedatectl set-ntp true"

log "Dossiers de Wisal hors Dokploy"
# /srv/wisal/maps : carte de secours (deploy/maps/build-morocco.sh), montée en lecture seule par le service « statique »
# /srv/wisal/externe : point de montage de netcup Storage Space (sauvegardes), monté dans le service « sauvegarde »
run "install -d -m 755 -o '$DEPLOY_USER' -g '$DEPLOY_USER' /opt/wisal /srv/wisal /srv/wisal/maps /srv/wisal/maps/public"
run "install -d -m 750 -o 1000 -g 1000 /srv/wisal/externe"

if [[ -n "$NFS_SOURCE" ]]; then
  log "netcup Storage Space (NFS) sur /srv/wisal/externe : $NFS_SOURCE"
  # Le Storage Space n'accepte que l'IP principale du serveur activée dans le panneau client netcup (CCP → Produits →
  # serveur → onglet Storage). Options NFSv3 + nolock recommandées par netcup ; restic gère ses propres verrous.
  run "DEBIAN_FRONTEND=noninteractive apt-get -y -q install nfs-common"
  run "grep -qF ' /srv/wisal/externe ' /etc/fstab || echo '$NFS_SOURCE /srv/wisal/externe nfs nfsvers=3,nolock,_netdev,nofail,hard,timeo=600,retrans=2,noexec,nosuid,nodev 0 0' >> /etc/fstab"
  run "systemctl daemon-reload && (mountpoint -q /srv/wisal/externe || mount /srv/wisal/externe)"
  run "mountpoint -q /srv/wisal/externe"
  # Fichier témoin : le service « sauvegarde » n'y copie que s'il le trouve (jamais sur le disque local par erreur)
  run "install -d -o 1000 -g 1000 -m 750 /srv/wisal/externe/wisal && touch /srv/wisal/externe/.wisal-externe"
fi

if [[ $AVEC_DOKPLOY -eq 1 ]]; then
  log "Installation de Dokploy (commande officielle : curl -sSL https://dokploy.com/install.sh | sh)"
  if [[ $DRY_RUN -eq 0 ]] && grep -qx dokploy <<<"$(docker service ls --format '{{.Name}}' 2>/dev/null)"; then
    echo "Dokploy est déjà installé : rien à faire (mises à jour : panneau Dokploy → Web Server → Updates)."
  else
    # L'installateur exige les ports 80, 443 et 3000 libres
    for p in 80 443 3000; do
      if [[ $DRY_RUN -eq 0 ]] && [[ -n "$(ss -ltnH "sport = :$p")" ]]; then
        echo "Le port $p est déjà utilisé : arrêtez le service qui l'occupe avant d'installer Dokploy." >&2; exit 1
      fi
    done
    # Script téléchargé dans un fichier (lisible avant exécution) plutôt que passé directement à sh ; même résultat
    run "curl -fsSL https://dokploy.com/install.sh -o /root/dokploy-install.sh && sha256sum /root/dokploy-install.sh"
    run "sh /root/dokploy-install.sh"
  fi
fi

log "Terminé"
echo "RAM : ${RAM_GB} Go ; swap : ${SWAP_GB} Go ; utilisateur : $DEPLOY_USER"
echo "Avant de fermer cette session root, ouvrez une seconde session : ssh $DEPLOY_USER@<IP_DU_SERVEUR>"
if [[ $AVEC_DOKPLOY -eq 1 ]]; then
  echo "Panneau Dokploy (port 3000 fermé au public) : depuis votre poste, ssh -N -L 3000:127.0.0.1:3000 $DEPLOY_USER@<IP_DU_SERVEUR>"
  echo "puis ouvrez http://localhost:3000 et créez IMMÉDIATEMENT le compte administrateur (docs/09-deploiement.md, section 5)."
fi
