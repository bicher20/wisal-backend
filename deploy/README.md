# Déploiement Wisal (VPS)

Le guide complet, d'un VPS vierge à la mise en ligne de **wisal.ma** (serveur netcup, script de durcissement `bootstrap-ubuntu.sh`, pare-feu, DNS chez Capconnect, emails Resend, Google, premier démarrage, sauvegardes, mise à jour, retour arrière, checklist) est dans **[docs/09-deploiement.md](../docs/09-deploiement.md)**.

Fichiers de ce dossier :
- `docker-compose.yml` : caddy, front (construit sur le VPS depuis wisal-front), api, worker, postgres, redis, openfga, clamav. Seul Caddy expose des ports (80/443).
- `Caddyfile` : HTTPS automatique ; `wisal.ma` (canonique), `www` → redirection, `api.`, `media.` (fichiers publics uniquement), `admin.` (réservé).
- `postgres-init.sql` : crée la base `openfga` au premier démarrage.
- `backup.sh` : sauvegarde nocturne des bases et des fichiers, copie externe optionnelle (rclone).
