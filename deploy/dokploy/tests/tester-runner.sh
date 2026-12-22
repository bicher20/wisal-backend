#!/usr/bin/env bash
# Tests de deploy/installer-runner-github.sh et des workflows « runner conditionnel », sans serveur ni GitHub :
#  - simulation (--dry-run) : étapes attendues, jamais de groupe docker, archive vérifiée par empreinte, refus d'un dépôt public ;
#  - fichiers générés : unité systemd durcie et plafonnée, .env vers le Docker rootless, nettoyage réellement exécuté
#    (efface l'espace de travail, refuse tout chemin hors de _work, y compris par lien symbolique) ;
#  - workflows : runs-on = machines GitHub par défaut, runner « self-hosted + wisal » seulement si RUNNER=self-hosted,
#    jamais pour une PR de fork ; étape apt réservée aux machines GitHub.
# Usage : bash deploy/dokploy/tests/tester-runner.sh   → RUNNER_TEST_OK
# shellcheck disable=SC2319  # « [[ condition ]]; verifier $? » : code de la condition voulu
set -uo pipefail
ICI="$(cd "$(dirname "$0")" && pwd)"
RACINE_DEPOT="$(cd "$ICI/../../.." && pwd)"
SCRIPT="$RACINE_DEPOT/deploy/installer-runner-github.sh"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
echecs=0; total=0
verifier() { total=$((total + 1)); if [[ "$1" == 0 ]]; then printf '  ok  %s\n' "$2"; else printf '  KO  %s\n' "$2"; echecs=$((echecs + 1)); fi; }

echo "Simulation"
sortie=$(WISAL_TEST_VISIBILITE=404 bash "$SCRIPT" --depot wisal-backend --dry-run 2>&1); code=$?
[[ $code == 0 ]]; verifier $? "dry-run réussi (code $code)"
for attendu in "dépôt privé" "adduser --disabled-password" "loginctl enable-linger 'github-runner'" "dockerd-rootless-setuptool.sh install" \
  "systemctl --user enable --now docker" "sha256sum -c -" "actions-runner-linux-" "/etc/apparmor.d/usr.bin.rootlesskit" \
  "--labels wisal" "MemoryMax=" "ffmpeg qpdf poppler-utils jq shellcheck python3-yaml" "systemctl daemon-reload && systemctl enable --now 'github-runner-wisal-backend'"; do
  grep -qF -- "$attendu" <<<"$sortie" || { echo "    absent : $attendu"; false; }
  verifier $? "étape : $attendu"
done
! grep -qE 'usermod -aG (docker|sudo)' <<<"$sortie"; verifier $? "jamais ajouté aux groupes docker ou sudo"
grep -qF "gpasswd -d 'github-runner' docker" <<<"$sortie"; verifier $? "retiré du groupe docker s'il y était"
WISAL_TEST_VISIBILITE=200 bash "$SCRIPT" --depot wisal-front --dry-run >"$TMP/pub" 2>&1; code=$?
[[ $code == 1 ]] && grep -q 'PUBLIC' "$TMP/pub"; verifier $? "dépôt public refusé (code $code)"
bash "$SCRIPT" --depot autre-depot --dry-run >/dev/null 2>&1; [[ $? == 2 ]]; verifier $? "dépôt inconnu refusé (code 2)"
sortie=$(bash "$SCRIPT" --depot wisal-admin --desinstaller --dry-run 2>&1)
grep -qF "systemctl disable --now 'github-runner-wisal-admin'" <<<"$sortie" && grep -q 'Settings → Actions → Runners' <<<"$sortie"; verifier $? "désinstallation : service arrêté et marche à suivre dans GitHub"
grep -qE '^SHA256_X64="[0-9a-f]{64}"$' "$SCRIPT" && grep -qE '^SHA256_ARM64="[0-9a-f]{64}"$' "$SCRIPT"; verifier $? "empreintes SHA-256 épinglées (x64, arm64)"

echo "Fichiers générés"
bash "$SCRIPT" --depot wisal-front --generer "$TMP/gen" >/dev/null
u="$TMP/gen/github-runner-wisal-front.service"
for l in "User=github-runner" "ExecStart=/opt/github-runner/wisal-front/run.sh" "NoNewPrivileges=true" "ProtectSystem=full" "PrivateTmp=true" \
  "RestrictSUIDSGID=true" "MemoryMax=6G" "CPUQuota=400%" "Nice=10" "Environment=DOCKER_HOST=unix:///run/user/1001/docker.sock"; do
  grep -qxF "$l" "$u" || grep -qF "$l" "$u" || { echo "    absent : $l"; false; }; verifier $? "unité systemd : $l"
done
if command -v systemd-analyze >/dev/null 2>&1; then
  # Lignes ignorées : bruit attendu hors serveur, et avertissements sur les unités du système hôte (machines GitHub :
  # « /usr/lib/systemd/system/xfs_scrub_all.service: … CPUAccounting= has been removed ») ; même correctif que wisal-deploy
  out=$(systemd-analyze verify "$u" 2>&1 | grep -vE 'not executable|No such file|Failed to|Unit .* not found|run\.sh|^/(usr/)?lib/systemd/' || true)
  [[ -z "$out" ]] || printf '    %s\n' "$out"
  [[ -z "$out" ]]; verifier $? "systemd-analyze verify : aucune erreur de syntaxe"
fi
grep -qx 'DOCKER_HOST=unix:///run/user/1001/docker.sock' "$TMP/gen/runner.env" && grep -qx 'WISAL_RUNNER_TRAVAIL=/opt/github-runner/wisal-front/_work' "$TMP/gen/runner.env" \
  && grep -qx 'ACTIONS_RUNNER_HOOK_JOB_COMPLETED=/opt/github-runner/outils/nettoyage.sh' "$TMP/gen/runner.env" && grep -qx 'ACTIONS_RUNNER_HOOK_JOB_STARTED=/opt/github-runner/outils/nettoyage.sh' "$TMP/gen/runner.env"
verifier $? ".env : Docker rootless, dossier de travail, nettoyage avant et après chaque tâche"
shellcheck "$TMP/gen/nettoyage.sh"; verifier $? "script de nettoyage : shellcheck propre"

echo "Nettoyage (exécution réelle)"
N="$TMP/gen/nettoyage.sh"
mkdir -p "$TMP/r/_work/wisal-front/wisal-front/node_modules" "$TMP/r/_work/_temp/x" "$TMP/dehors/important"
touch "$TMP/r/_work/wisal-front/wisal-front/.env" "$TMP/r/_work/wisal-front/wisal-front/a.ts" "$TMP/dehors/important/garder"
ln -s "$TMP/dehors" "$TMP/r/_work/lien"
DOCKER_HOST=unix:///inexistant WISAL_RUNNER_TRAVAIL="$TMP/r/_work" GITHUB_WORKSPACE="$TMP/r/_work/wisal-front/wisal-front" bash "$N"
[[ -d "$TMP/r/_work/wisal-front/wisal-front" && -z "$(ls -A "$TMP/r/_work/wisal-front/wisal-front")" && -z "$(ls -A "$TMP/r/_work/_temp")" ]]; verifier $? "espace de travail et _temp vidés (fichiers cachés compris)"
DOCKER_HOST=unix:///inexistant WISAL_RUNNER_TRAVAIL="$TMP/r/_work" GITHUB_WORKSPACE="$TMP/dehors" bash "$N" 2>/dev/null
[[ -f "$TMP/dehors/important/garder" ]]; verifier $? "chemin hors de _work : rien effacé"
DOCKER_HOST=unix:///inexistant WISAL_RUNNER_TRAVAIL="$TMP/r/_work" GITHUB_WORKSPACE="$TMP/r/_work/lien" bash "$N" 2>/dev/null
[[ -f "$TMP/dehors/important/garder" ]]; verifier $? "lien symbolique vers l'extérieur : rien effacé"
DOCKER_HOST=unix:///inexistant WISAL_RUNNER_TRAVAIL="$TMP/r/_work" GITHUB_WORKSPACE="$TMP/r/_work" bash "$N" 2>/dev/null
[[ -L "$TMP/r/_work/lien" ]]; verifier $? "_work lui-même n'est jamais vidé"
touch "$TMP/r/_work/wisal-front/wisal-front/b"
DOCKER_HOST=unix:///inexistant GITHUB_WORKSPACE="$TMP/r/_work/wisal-front/wisal-front" bash "$N" 2>/dev/null
[[ -f "$TMP/r/_work/wisal-front/wisal-front/b" ]]; verifier $? "sans WISAL_RUNNER_TRAVAIL : rien effacé"
grep -q 'DOCKER_HOST:-}" == unix:///run/user/' "$N"; verifier $? "conteneurs effacés seulement sur le Docker rootless du runner"

echo "Workflows"
python3 - "$RACINE_DEPOT" <<'PY'
import os, sys, yaml
racine = sys.argv[1]
ATTENDU = ("${{ vars.RUNNER == 'self-hosted' && (github.event_name != 'pull_request' || "
           "github.event.pull_request.head.repo.full_name == github.repository) && fromJSON('[\"self-hosted\",\"wisal\"]') || 'ubuntu-latest' }}")

def evaluer(runner_var, evenement, depot_pr):
    """Sémantique GitHub de l'expression ci-dessus (&& / || renvoient un opérande, tableau non vide = vrai)."""
    a = runner_var == 'self-hosted' and (evenement != 'pull_request' or depot_pr == 'bicher20/x') and ["self-hosted", "wisal"]
    return a or 'ubuntu-latest'

cas = [((None, 'push', None), 'ubuntu-latest'), ((None, 'pull_request', 'bicher20/x'), 'ubuntu-latest'),
       (('self-hosted', 'push', None), ["self-hosted", "wisal"]), (('self-hosted', 'pull_request', 'bicher20/x'), ["self-hosted", "wisal"]),
       (('self-hosted', 'pull_request', 'pirate/x'), 'ubuntu-latest'), (('github', 'push', None), 'ubuntu-latest'),
       (('self-hosted', 'workflow_dispatch', None), ["self-hosted", "wisal"])]
erreurs = 0
for entree, attendu in cas:
    ok = evaluer(*entree) == attendu
    erreurs += not ok
    print(("  ok  " if ok else "  KO  ") + f"RUNNER={entree[0]} {entree[1]} {entree[2] or ''} → {attendu}")

fichiers = [os.path.join(racine, '.github/workflows', f) for f in ('ci.yml', 'email-test.yml')]
for frere in ('wisal-front', 'wisal-admin'):
    f = os.path.join(racine, '..', frere, '.github/workflows/ci.yml')
    if os.path.exists(f): fichiers.append(f)
for f in fichiers:
    w = yaml.safe_load(open(f, encoding='utf-8'))
    nom = os.path.relpath(f, os.path.join(racine, '..'))
    for job, j in w['jobs'].items():
        ok = j.get('runs-on') == ATTENDU
        erreurs += not ok
        print(("  ok  " if ok else "  KO  ") + f"{nom} : job {job} sur runner conditionnel")
    for job, j in w['jobs'].items():
        for e in j.get('steps', []):
            if 'sudo ' in str(e.get('run', '')):
                ok = e.get('if') == "runner.environment == 'github-hosted'"
                erreurs += not ok
                print(("  ok  " if ok else "  KO  ") + f"{nom} : étape avec sudo réservée aux machines GitHub ({e.get('name', '')[:40]})")
print("WORKFLOWS_OK" if erreurs == 0 else f"{erreurs} erreur(s)")
sys.exit(1 if erreurs else 0)
PY
verifier $? "workflows : défaut inchangé, self-hosted sur demande, forks exclus"

echo "$((total - echecs))/$total contrôles réussis"
[[ $echecs == 0 ]] || { echo "$echecs échec(s)"; exit 1; }
echo RUNNER_TEST_OK
