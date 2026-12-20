# Environnement de recette — test.wisal.ma

Copie de Wisal **sur le même serveur** que la production, pour tester une version avant de la publier, avec des
données d'exemple. Guide pas à pas : **[docs/09-deploiement.md, section 18](../../../docs/09-deploiement.md)**.

| Élément | Production | Recette |
|---|---|---|
| Compose Dokploy | `wisal` | `wisal-recette` (même fichier `deploy/dokploy/docker-compose.yml`, variables de `recette/env.exemple`) |
| Site / admin (Applications) | `wisal-front`, `wisal-admin` | `wisal-front-test`, `wisal-admin-test` |
| Adresses | wisal.ma, admin., api., media. | test.wisal.ma, admin-test., api-test., media-test. |
| Base, Redis, fichiers | volumes du projet `wisal` | volumes séparés (autre projet Compose) |
| Alias réseau | `wisal-api`, `wisal-statique` | `wisal-api-test`, `wisal-statique-test` (`WISAL_SUFFIXE=-test`) |
| E-mails | vrais destinataires | **tous redirigés** vers `EMAIL_REDIRECT_TO` (objet « [Recette → adresse d'origine] ») |
| Paiement CMI | test puis production | **test uniquement** |
| Indexation | site indexé | `X-Robots-Tag: noindex` partout |
| Accès | public | **Cloudflare Access** sur test. et admin-test. |
| Sauvegardes | `/srv/wisal/externe/wisal-restic` | `/srv/wisal/externe/recette/wisal-restic` (rotation 3/2/1) |
| Routage Traefik | `traefik/wisal.yml` | `traefik/wisal-recette.yml` (en plus) |

Vérification : `bash deploy/wisal-doctor.sh --recette` (serveur) ou `--depuis-mon-poste https://test.wisal.ma`.
Mémoire : ~5 Go de plus (ClamAV compris). Arrêter la recette (Dokploy → Stop) en dehors des séances de test.
