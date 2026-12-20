# Kit de déploiement (agent KIT-DEPLOIEMENT, 20/12/2026)

Objectif : que Marouane, non spécialiste serveur, mette Wisal en ligne en suivant des étapes simples, chacune vérifiable
automatiquement. Procédure : **docs/09-deploiement.md, « Mise en ligne en 10 étapes »** ; détails § 18 à 21.

## Livrables
- `deploy/wisal-doctor.sh` : vérification ✔/✘ avec correction, sur le serveur ou `--depuis-mon-poste` ; « WISAL PRÊT » sinon liste.
  Jamais de valeur secrète affichée. Groupes : dns, mail, tls, entetes, ports, acces, api, services, env, cmi, google, sauvegarde, systeme.
- `deploy/generer-secrets.sh` (+ équivalent PowerShell dans docs/09 § 21) : secrets internes en local, droits 600, 2 blocs à coller.
- `deploy/installer-runner-github.sh` + workflows des 3 dépôts : runner auto-hébergé activé par la variable `RUNNER=self-hosted`.
- Recette `test.wisal.ma` : même compose (variables `WISAL_SUFFIXE`, `WEB_URL`…), `deploy/dokploy/recette/`, `traefik/wisal-recette.yml`.
- API : `EMAIL_REDIRECT_TO` (src/shared/email/redirect.ts) — tous les e-mails de la recette vers une adresse ; `DEMO_DATA_ALLOWED`
  et `DEMO_ACCOUNTS_FILE=/tmp/…` passés par le compose.

## Décisions (tranchées par prudence, à valider par Marouane)
1. **Runner : Docker rootless, pas le groupe docker.** Le groupe docker vaut root : un workflow aurait la main sur la production.
   Rootless sépare totalement les conteneurs de test de ceux de Dokploy. Coût : profil AppArmor (Ubuntu 24.04) et outils préinstallés
   (le runner n'a pas sudo). Plafond 6 Go / 4 cœurs, priorité basse. Un runner par dépôt (compte personnel GitHub).
2. **Forks exclus** dans `runs-on` (une PR de fork retombe sur les machines GitHub) ; dépôt public refusé par le script.
3. **Recette sur le même serveur** (demande) ; noms à un seul niveau (`api-test.wisal.ma`) car le certificat gratuit Cloudflare
   ne couvre pas `*.test.wisal.ma`. Access sur test. et admin-test. ; **api-test. et media-test. restent publics** (appelés par le
   navigateur ; une API derrière Access casserait les appels). Protection : données d'exemple seulement, e-mails redirigés (un
   inconnu ne reçoit jamais de code), Google désactivé, CMI test, noindex.
4. **Sauvegarde de la recette** sur le Storage Space dans un dépôt séparé (`/srv/wisal/externe/recette`, rotation 3/2/1) plutôt que
   désactivée : la recette teste aussi la chaîne de sauvegarde.
5. **Cloudflare Access + renouvellement Let's Encrypt** : application « Bypass » sur `/.well-known/acme-challenge/` et
   « Always Use HTTPS » désactivé, sinon le certificat du panneau expire au bout de 90 jours (non documenté avant).
6. **NFS Storage Space en NFSv3 `nolock`** (recommandation netcup) dans `bootstrap-ubuntu.sh`.
7. Clé Google serveur : l'appel de test part du conteneur (depuis l'IP du serveur, la clé ne sort pas) ; la restriction IP elle-même
   n'est pas observable par un appel autorisé : rappel ℹ.

## Non testé ici (à confirmer sur le serveur réel)
- Installation réelle du runner (rootless, AppArmor, systemd) : testée en simulation, fichiers générés et nettoyage exécutés.
- Bloc PowerShell (pas de PowerShell dans l'environnement de test).
- wisal-doctor contre de vrais services Docker/Dokploy : sondes testées sur serveurs HTTP/TLS locaux et en mode simulé.
