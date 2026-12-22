# Sauvegardes — déplacé dans le dépôt wisal-deploy

Décisions et tests des sauvegardes restic (#65) : **[wisal-deploy → docs/sauvegardes.md](https://github.com/bicher20/wisal-deploy/blob/main/docs/sauvegardes.md)** ;
procédures (mise en place, restauration, perte du serveur) : wisal-deploy, `docs/09-deploiement.md` § 13.

Restent dans ce dépôt : la corbeille réglable (#66, réglage `trash.retentionDays`, `tests/sauvegardes.test.ts`) et
l'automatisation « Contrôle des sauvegardes » du worker (fichier témoin `BACKUP_STATUS_FILE`).
