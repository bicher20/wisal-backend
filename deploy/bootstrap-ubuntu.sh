#!/usr/bin/env bash
# Durcissement initial d'un VPS Ubuntu 24.04 neuf pour Wisal (netcup ou autre).
# Idempotent : peut être relancé sans danger. À lancer en root, connecté par clé SSH.
#   bash bootstrap-ubuntu.sh --dry-run   # affiche les actions sans rien changer
#   bash bootstrap-ubuntu.sh             # applique
# Variables facultatives : DEPLOY_USER (défaut wisal), SWAP_GB (défaut : selon la RAM)
set -euo pipefail

DRY_RUN=0
[[ "${1:-}" == "--dry-run" ]] && DRY_RUN=1
DEPLOY_USER="${DEPLOY_USER:-wisal}"

log() { printf '\n==> %s\n' "$*"; }
run() {
  if [[ $DRY_RUN -eq 1 ]]; then printf '[simulation] %s\n' "$*"; else bash -c "$*"; fi
}

[[ $EUID -eq 0 ]] || { echo "À lancer en root (sudo -i)." >&2; exit 1; }
# shellcheck disable=SC1091
. /etc/os-release
[[ "${ID:-}" == "ubuntu" && "${VERSION_ID:-}" == "24.04" ]] || echo "Attention : prévu pour Ubuntu 24.04 (détecté : ${PRETTY_NAME:-inconnu})." >&2

# Garde-fou : ne jamais couper SSH sans clé autorisée pour l'utilisateur de déploiement
if [[ ! -s /root/.ssh/authorized_keys ]]; then
  echo "Aucune clé dans /root/.ssh/authorized_keys : déposez votre clé SSH publique avant (SCP netcup ou ssh-copy-id)." >&2
  exit 1
fi

log "Mises à jour du système"
run "export DEBIAN_FRONTEND=noninteractive; apt-get update -q && apt-get -y -q upgrade"
run "export DEBIAN_FRONTEND=noninteractive; apt-get -y -q install ca-certificates curl gnupg ufw fail2ban unattended-upgrades age"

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
# Durcissement complémentaire (audit sécurité 18/12) : seul l'utilisateur de déploiement, peu d'essais, pas de redirections
run "printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin no\nPubkeyAuthentication yes\nAllowUsers %s\nMaxAuthTries 3\nLoginGraceTime 30\nX11Forwarding no\nAllowAgentForwarding no\nAllowTcpForwarding local\nPermitEmptyPasswords no\n' '$DEPLOY_USER' > /etc/ssh/sshd_config.d/10-wisal.conf"
run "sshd -t && systemctl reload ssh"

log "Pare-feu ufw (en plus du pare-feu réseau netcup)"
run "ufw default deny incoming && ufw default allow outgoing"
run "ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp && ufw allow 443/udp"
run "ufw --force enable"

log "fail2ban (protection SSH) et mises à jour de sécurité automatiques"
run "printf '[sshd]\nenabled = true\nmaxretry = 5\nbantime = 1h\n' > /etc/fail2ban/jail.d/wisal.conf && systemctl enable --now fail2ban && systemctl restart fail2ban"
run "printf 'APT::Periodic::Update-Package-Lists \"1\";\nAPT::Periodic::Unattended-Upgrade \"1\";\n' > /etc/apt/apt.conf.d/20auto-upgrades"

log "Docker Engine + plugin Compose (dépôt officiel Docker)"
if ! command -v docker >/dev/null 2>&1; then
  run "install -m 0755 -d /etc/apt/keyrings"
  run "curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc && chmod a+r /etc/apt/keyrings/docker.asc"
  run "echo \"deb [arch=\$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu \${UBUNTU_CODENAME:-\$VERSION_CODENAME} stable\" > /etc/apt/sources.list.d/docker.list"
  run "apt-get update -q && DEBIAN_FRONTEND=noninteractive apt-get -y -q install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin"
fi
run "usermod -aG docker '$DEPLOY_USER'"
# Journaux des conteneurs limités par défaut (le compose fixe aussi ses propres limites)
run "install -d /etc/docker && [ -s /etc/docker/daemon.json ] || printf '{\n  \"log-driver\": \"json-file\",\n  \"log-opts\": { \"max-size\": \"10m\", \"max-file\": \"5\" }\n}\n' > /etc/docker/daemon.json"
run "systemctl enable --now docker && systemctl restart docker"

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

log "Dossiers de l'application"
run "install -d -o '$DEPLOY_USER' -g '$DEPLOY_USER' /opt/wisal /var/backups/wisal"

log "Terminé"
echo "RAM : ${RAM_GB} Go ; swap : ${SWAP_GB} Go ; utilisateur : $DEPLOY_USER"
echo "Avant de fermer cette session root, ouvrez une seconde session : ssh $DEPLOY_USER@<IP_DU_SERVEUR>"
