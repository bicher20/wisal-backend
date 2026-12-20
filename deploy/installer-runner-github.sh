#!/usr/bin/env bash
# Installe sur le serveur Wisal un « runner » GitHub Actions auto-hébergé : la CI tourne sur le serveur au lieu des
# minutes payantes de GitHub. Un runner par dépôt (les dépôts sont sous un compte personnel : pas de runner partagé).
#
#   sudo bash installer-runner-github.sh --depot wisal-backend      # puis wisal-front, puis wisal-admin
#   sudo bash installer-runner-github.sh --depot wisal-front --dry-run   # affiche ce qui serait fait
#   sudo bash installer-runner-github.sh --depot wisal-front --desinstaller
#
# Le jeton d'enregistrement est demandé à l'écran (il ne s'affiche pas) : GitHub → dépôt → Settings → Actions →
# Runners → New self-hosted runner → Linux → copier la valeur après « --token » (valable 1 heure, usage unique).
# Puis, dans GitHub → dépôt → Settings → Secrets and variables → Actions → Variables : RUNNER = self-hosted.
# Sans cette variable, les workflows restent sur les machines de GitHub (aucun changement).
#
# Sécurité (docs/09-deploiement.md section 19) :
# - utilisateur dédié « github-runner », sans sudo et HORS du groupe docker (ce groupe vaut root et donnerait la main
#   sur la production) ; il a son propre Docker « rootless », séparé du Docker de Dokploy ;
# - dépôts privés uniquement (refus si le dépôt est public) ; PR venant de forks : jamais sur ce runner (workflows) ;
# - espace de travail et conteneurs de test effacés avant et après chaque tâche ; CPU et mémoire plafonnés pour
#   protéger le site en production.
set -euo pipefail

DEPOT=""; DRY_RUN=0; DESINSTALLER=0; GENERER=""
PROPRIETAIRE="${GITHUB_PROPRIETAIRE:-bicher20}"
UTILISATEUR="github-runner"
RACINE="/opt/github-runner"
VERSION="2.338.0"
# Empreintes SHA-256 officielles (page de la version sur github.com/actions/runner/releases), vérifiées le 20/12/2026
SHA256_X64="af4b794c1bc41d73d40535e3fe092a39f9679cd8d965954c2aca25a05ca41d32"
SHA256_ARM64="628b4a7258487b80c1d3c221095a7ded349f5ae0175fd3dfab708d07428f041b"
MEMOIRE_MAX="${RUNNER_MEMOIRE_MAX:-6G}"
CPU_MAX="${RUNNER_CPU_MAX:-400%}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --depot) DEPOT="${2:-}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --desinstaller) DESINSTALLER=1; shift ;;
    --generer) GENERER="${2:-}"; shift 2 ;;   # écrit l'unité systemd, le nettoyage et .env dans un dossier (tests)
    -h|--help) sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Paramètre inconnu : $1 (voir --help)" >&2; exit 2 ;;
  esac
done
case "$DEPOT" in
  wisal-backend|wisal-front|wisal-admin) ;;
  *) echo "--depot attend wisal-backend, wisal-front ou wisal-admin" >&2; exit 2 ;;
esac
[[ "$PROPRIETAIRE" =~ ^[A-Za-z0-9-]+$ ]] || { echo "Propriétaire GitHub invalide" >&2; exit 2; }

DOSSIER="$RACINE/$DEPOT"
SERVICE="github-runner-$DEPOT"
NOM_RUNNER="wisal-$DEPOT-$(hostname -s 2>/dev/null || echo serveur)"

log() { printf '\n==> %s\n' "$*"; }
run() { if [[ $DRY_RUN -eq 1 ]]; then printf '[simulation] %s\n' "$*"; else bash -c "$*"; fi; }

# ------------------------------------------------------------------ Fichiers générés
# Nettoyage avant/après chaque tâche (crochets ACTIONS_RUNNER_HOOK_JOB_STARTED / _COMPLETED du runner)
contenu_nettoyage() {
  cat <<'SH'
#!/usr/bin/env bash
# Efface l'espace de travail et les conteneurs de test du runner (Docker rootless de l'utilisateur github-runner).
# Appelé par le runner avant et après chaque tâche ; n'efface jamais en dehors de son dossier _work.
set -uo pipefail
# Dossier de travail du runner appelant (variable posée par son fichier .env) ; sans elle, rien n'est effacé
travail="${WISAL_RUNNER_TRAVAIL:-}"
[[ -n "$travail" && -d "$travail" ]] || { echo "nettoyage : WISAL_RUNNER_TRAVAIL absent, rien n'est effacé" >&2; exit 0; }
travail="$(cd "$travail" && pwd -P)"
ws="${GITHUB_WORKSPACE:-}"
if [[ -n "$ws" ]]; then
  ws_reel="$(cd "$ws" 2>/dev/null && pwd -P || true)"
  case "$ws_reel" in
    "$travail"/?*) find "$ws_reel" -mindepth 1 -maxdepth 1 -exec rm -rf {} + ;;
    *) echo "nettoyage : espace de travail hors de $travail, ignoré" >&2 ;;
  esac
fi
[[ -d "$travail/_temp" ]] && find "$travail/_temp" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
# Uniquement le Docker rootless du runner (jamais le Docker de production de /var/run/docker.sock)
if [[ "${DOCKER_HOST:-}" == unix:///run/user/* ]] && command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  docker ps -aq | xargs -r docker rm -f >/dev/null 2>&1
  docker volume prune -af >/dev/null 2>&1
  docker network prune -f >/dev/null 2>&1
  docker image prune -f --filter "until=168h" >/dev/null 2>&1
fi
exit 0
SH
}
contenu_env() {  # contenu_env UID
  cat <<EOF
DOCKER_HOST=unix:///run/user/$1/docker.sock
XDG_RUNTIME_DIR=/run/user/$1
WISAL_RUNNER_TRAVAIL=$DOSSIER/_work
ACTIONS_RUNNER_HOOK_JOB_STARTED=$RACINE/outils/nettoyage.sh
ACTIONS_RUNNER_HOOK_JOB_COMPLETED=$RACINE/outils/nettoyage.sh
LANG=C.UTF-8
EOF
}
contenu_unite() {  # contenu_unite UID
  cat <<EOF
[Unit]
Description=Runner GitHub Actions de Wisal ($DEPOT)
After=network-online.target user@$1.service
Wants=network-online.target user@$1.service

[Service]
User=$UTILISATEUR
WorkingDirectory=$DOSSIER
ExecStart=$DOSSIER/run.sh
Environment=DOCKER_HOST=unix:///run/user/$1/docker.sock XDG_RUNTIME_DIR=/run/user/$1
Restart=always
RestartSec=15
KillMode=process
KillSignal=SIGTERM
TimeoutStopSec=5min
# Le site en production reste prioritaire : CPU et mémoire plafonnés, priorité basse
Nice=10
CPUQuota=$CPU_MAX
MemoryMax=$MEMOIRE_MAX
# Durcissement : aucun gain de privilèges, système en lecture seule, /tmp privé
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true

[Install]
WantedBy=multi-user.target
EOF
}

if [[ -n "$GENERER" ]]; then
  mkdir -p "$GENERER"
  contenu_nettoyage >"$GENERER/nettoyage.sh"; chmod 755 "$GENERER/nettoyage.sh"
  contenu_env 1001 >"$GENERER/runner.env"
  contenu_unite 1001 >"$GENERER/$SERVICE.service"
  echo "Fichiers écrits dans $GENERER"
  exit 0
fi

[[ $EUID -eq 0 || $DRY_RUN -eq 1 ]] || { echo "À lancer en root (sudo bash $0 …)." >&2; exit 1; }

# ------------------------------------------------------------------ Désinstallation
if [[ $DESINSTALLER -eq 1 ]]; then
  log "Désinstallation du runner $DEPOT"
  run "systemctl disable --now '$SERVICE' 2>/dev/null || true"
  run "rm -f '/etc/systemd/system/$SERVICE.service' && systemctl daemon-reload"
  run "rm -rf '$DOSSIER'"
  echo "Supprimez aussi le runner « $NOM_RUNNER » dans GitHub → $DEPOT → Settings → Actions → Runners (bouton Remove),"
  echo "et la variable RUNNER du dépôt pour revenir aux machines de GitHub."
  exit 0
fi

# ------------------------------------------------------------------ Contrôles
case "$(uname -m)" in
  x86_64) ARCH=x64; SHA256="$SHA256_X64" ;;
  aarch64) ARCH=arm64; SHA256="$SHA256_ARM64" ;;
  *) echo "Architecture non prise en charge : $(uname -m)" >&2; exit 1 ;;
esac
log "Le dépôt $PROPRIETAIRE/$DEPOT doit être privé"
# Sans authentification, GitHub répond 404 pour un dépôt privé et 200 pour un dépôt public.
if [[ $DRY_RUN -eq 1 && -n "${WISAL_TEST_VISIBILITE:-}" ]]; then visibilite="$WISAL_TEST_VISIBILITE"   # tests uniquement
else visibilite=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "https://api.github.com/repos/$PROPRIETAIRE/$DEPOT" || echo 000); fi
case "$visibilite" in
  404) echo "OK : dépôt privé (invisible sans connexion)." ;;
  200) echo "REFUS : $PROPRIETAIRE/$DEPOT est PUBLIC. Un runner sur le serveur de production ne doit servir qu'à des dépôts privés." >&2; exit 1 ;;
  *) echo "Impossible de vérifier la visibilité du dépôt (réponse $visibilite) : réessayez." >&2; [[ $DRY_RUN -eq 1 ]] || exit 1 ;;
esac

# ------------------------------------------------------------------ Paquets
log "Outils nécessaires aux workflows (préinstallés : le runner n'a pas sudo)"
# Docker rootless (dépôt officiel Docker, déjà configuré par bootstrap-ubuntu.sh) + outils des tests (ffmpeg, qpdf,
# pdftotext, jq, shellcheck, PyYAML)
run "export DEBIAN_FRONTEND=noninteractive; apt-get update -q && apt-get -y -q install uidmap dbus-user-session slirp4netns docker-ce-rootless-extras ffmpeg qpdf poppler-utils jq shellcheck python3-yaml git curl ca-certificates"
# Ubuntu 24.04 restreint les espaces de noms utilisateur non privilégiés : profil AppArmor pour rootlesskit
# (procédure de la documentation Docker « Rootless mode »)
run "printf 'abi <abi/4.0>,\ninclude <tunables/global>\n\n/usr/bin/rootlesskit flags=(unconfined) {\n  userns,\n  include if exists <local/usr.bin.rootlesskit>\n}\n' > /etc/apparmor.d/usr.bin.rootlesskit && (systemctl reload apparmor 2>/dev/null || systemctl restart apparmor 2>/dev/null || true)"

# ------------------------------------------------------------------ Utilisateur dédié
log "Utilisateur dédié $UTILISATEUR (sans sudo, hors du groupe docker)"
if ! id "$UTILISATEUR" >/dev/null 2>&1; then
  run "adduser --disabled-password --gecos 'Runner GitHub Actions Wisal' '$UTILISATEUR'"
fi
# Garde-fou : jamais dans les groupes sudo/docker (le groupe docker donnerait la main sur les conteneurs de production)
run "gpasswd -d '$UTILISATEUR' docker 2>/dev/null || true; gpasswd -d '$UTILISATEUR' sudo 2>/dev/null || true"
run "grep -q '^$UTILISATEUR:' /etc/subuid || usermod --add-subuids 300000-365535 --add-subgids 300000-365535 '$UTILISATEUR'"
run "loginctl enable-linger '$UTILISATEUR'"
UID_R=$(id -u "$UTILISATEUR" 2>/dev/null || echo 1001)

log "Docker rootless pour $UTILISATEUR (séparé du Docker de Dokploy)"
ENV_UTIL="XDG_RUNTIME_DIR=/run/user/$UID_R DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$UID_R/bus"
run "for i in 1 2 3 4 5 6 7 8 9 10; do [ -d /run/user/$UID_R ] && break; sleep 1; done"
run "runuser -u '$UTILISATEUR' -- env $ENV_UTIL dockerd-rootless-setuptool.sh install >/dev/null"
run "runuser -u '$UTILISATEUR' -- env $ENV_UTIL systemctl --user enable --now docker"
# Plafond aussi pour les conteneurs de test (ils tournent dans la session de l'utilisateur, pas dans le service)
run "systemctl set-property 'user-$UID_R.slice' MemoryMax=$MEMOIRE_MAX CPUQuota=$CPU_MAX"
run "runuser -u '$UTILISATEUR' -- env $ENV_UTIL DOCKER_HOST=unix:///run/user/$UID_R/docker.sock docker info --format 'Docker rootless {{.ServerVersion}} prêt' "

# ------------------------------------------------------------------ Runner
log "Runner GitHub Actions $VERSION ($ARCH), empreinte SHA-256 vérifiée"
ARCHIVE="actions-runner-linux-$ARCH-$VERSION.tar.gz"
run "install -d -m 755 -o '$UTILISATEUR' -g '$UTILISATEUR' '$RACINE' '$RACINE/outils' '$DOSSIER'"
run "cd /tmp && curl -fsSL -o '$ARCHIVE' 'https://github.com/actions/runner/releases/download/v$VERSION/$ARCHIVE' && echo '$SHA256  $ARCHIVE' | sha256sum -c -"
run "tar xzf '/tmp/$ARCHIVE' -C '$DOSSIER' && chown -R '$UTILISATEUR:$UTILISATEUR' '$DOSSIER' && rm -f '/tmp/$ARCHIVE'"

if [[ $DRY_RUN -eq 1 ]]; then
  printf '[simulation] écrire %s/outils/nettoyage.sh, %s/.env et /etc/systemd/system/%s.service\n' "$RACINE" "$DOSSIER" "$SERVICE"
else
  contenu_nettoyage >"$RACINE/outils/nettoyage.sh"; chmod 755 "$RACINE/outils/nettoyage.sh"; chown root:root "$RACINE/outils/nettoyage.sh"
  contenu_env "$UID_R" >"$DOSSIER/.env"; chown "$UTILISATEUR:$UTILISATEUR" "$DOSSIER/.env"
  contenu_unite "$UID_R" >"/etc/systemd/system/$SERVICE.service"
fi

log "Enregistrement auprès de GitHub ($PROPRIETAIRE/$DEPOT, étiquette « wisal »)"
if [[ $DRY_RUN -eq 1 ]]; then
  echo "[simulation] demande du jeton d'enregistrement, puis config.sh --unattended --url https://github.com/$PROPRIETAIRE/$DEPOT --labels wisal --name $NOM_RUNNER"
else
  if [[ -f "$DOSSIER/.runner" ]]; then
    echo "Déjà enregistré (fichier .runner présent) : étape sautée."
  else
    echo "GitHub → $PROPRIETAIRE/$DEPOT → Settings → Actions → Runners → New self-hosted runner → Linux :"
    echo "copiez la valeur qui suit « --token » dans la commande « ./config.sh » affichée par GitHub."
    read -rs -p "Jeton d'enregistrement (ne s'affiche pas) : " JETON; echo
    [[ "$JETON" =~ ^[A-Z0-9]{20,}$ ]] || { echo "Jeton inattendu (lettres majuscules et chiffres). Rien n'a été enregistré." >&2; exit 1; }
    # Le jeton est à usage unique et expire en 1 heure ; il n'est écrit dans aucun fichier
    runuser -u "$UTILISATEUR" -- "$DOSSIER/config.sh" --unattended --url "https://github.com/$PROPRIETAIRE/$DEPOT" \
      --token "$JETON" --name "$NOM_RUNNER" --labels wisal --work _work --replace
    unset JETON
  fi
fi

run "systemctl daemon-reload && systemctl enable --now '$SERVICE'"
run "systemctl is-active '$SERVICE'"

log "Terminé"
cat <<EOF
Runner « $NOM_RUNNER » installé (service $SERVICE, utilisateur $UTILISATEUR, étiquettes self-hosted + wisal).
Dernière étape, dans GitHub : $PROPRIETAIRE/$DEPOT → Settings → Secrets and variables → Actions → onglet Variables →
New repository variable : Name RUNNER, Value self-hosted. Les prochains workflows tourneront sur ce serveur.
Pour revenir aux machines de GitHub : supprimer la variable RUNNER (rien d'autre à faire).
Suivi : sudo journalctl -u $SERVICE -f
EOF
