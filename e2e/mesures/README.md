# Mesures de performance

Mesurer d'abord, corriger ensuite ce que la mesure prouve. Données fictives, services aux limites de mémoire de la production, aucun secret, rien n'est envoyé.

## Lancer

GitHub → Actions → « Mesures » → « Run workflow », ou `gh workflow run mesures.yml --ref <branche>`. GitHub ne propose le lancement que si le fichier est aussi dans `main`.
Six jobs en parallèle : API, plans, worker, recherche, site, admin ; ou un seul, avec l'entrée « mesure ». Résultats : résumé de chaque job, et pièces jointes `mesures-<job>` (tableaux, chiffres en JSON, plans complets, journaux masqués). Un résultat lent n'est jamais un
échec ; une réponse en erreur en est un, car les temps ne veulent alors plus rien dire.

**Comparer deux versions de l'API** : `gh workflow run mesures.yml -f mesure=comparer -f comparer=<branche ou commit> -f avec=main -f 'routes=texte|Suggestions'`. Même machine, même base, passages A, B, B, A ; les réponses
sont aussi comparées à l'octet près. Ne jamais comparer deux exécutions : les machines GitHub vont du simple au double. Les deux versions doivent avoir les mêmes migrations.

Sur un poste, seulement pour essayer les scripts (les temps n'y valent rien), avec une base migrée et vide dont le nom contient « mesures », Redis et OpenFGA :

```bash
export DATABASE_URL=postgresql://postgres@127.0.0.1:5432/wisal_mesures_essai REDIS_URL=redis://127.0.0.1:6379/11 OPENFGA_API_URL=http://127.0.0.1:8080
node e2e/mesures/remplir.mjs 0.02
MESURES_DUREE_S=10 MESURES_PAR_ROUTE=3 node e2e/mesures/api.mjs     # API : adresse et port choisis par API, SITE et ADMIN_URL
node --import tsx e2e/mesures/plans.mts
```

| Fichier | Rôle |
|---|---|
| `donnees.sql`, `remplir.mjs` | données synthétiques ; refusées si la base n'est pas locale, si son nom ne contient pas « mesures » ou si elle a déjà des comptes |
| `routes.mjs` | routes mesurées et leur part dans le mélange |
| `api.mjs`, `charge.mjs`, `pile.mjs` | temps de réponse, mémoire, connexions ; API et worker dans des conteneurs limités |
| `montee.mjs` | montée de 50 à 400 utilisateurs, ou une heure à 50 utilisateurs (« endurance ») : erreurs, temps, mémoire minute par minute ; échec sur une erreur ou une mémoire qui grimpe sans fin |
| `comparer.mjs` | deux versions de l'API, en alternant |
| `recherche.mjs` | recherche texte : temps de chaque morceau par saisie, variantes et leur écart avec la recherche exacte |
| `plans.mts` | plans réels des requêtes envoyées par l'API ; index retirés ou essayés dans une transaction annulée |
| `worker.mjs`, `file-emails.mts` | débit des e-mails (faux envoi) et de l'outbox, reprise de 5 000 tâches après un arrêt brutal, attente d'un code de connexion pendant un envoi de masse |
| `ecrans.mjs`, `ecrans.outils.mjs` | site et admin construits comme en production, dans Chrome : LCP, CLS, temps bloquant, INP simulé, poids par type, avertissements de construction |
| `objectifs.mjs` | objectifs proposés et leur source |
| `services.sh` | PostgreSQL, Redis et OpenFGA sur la machine GitHub |

## Volumes

Aucun trafic réel n'existe : ces volumes sont une hypothèse haute, choisie pour qu'un index utile se voie. L'échelle 0.1 donne une idée de la première année.

| Données | Volume | Pourquoi |
|---|---|---|
| Annonces | 50 000, dont 70 % en ligne : 56 % immobilier, 32 % emploi, 12 % cession | au-delà de ce qu'un marché de niche atteint vite ; les expirées et archivées restent en base |
| Produits | 20 000 : 14 000 fournitures (1 à 3 variantes), 6 000 équipements | taille d'un catalogue de distributeur importé |
| Demandes | 30 000 sur 700 jours, de plus en plus nombreuses, et leurs événements (environ 85 000) | la date et l'étape pèsent sur le CRM |
| Comptes | 20 000, dont 6 000 avec une structure | |
| E-mails | 110 000 sur un an, contenu gardé 30 jours | avec les événements des demandes : environ 200 000 lignes |
| Autres | photos, 40 000 notifications, 40 000 lignes de journal, 30 000 messages d'outbox, 8 000 avis, 5 000 commandes, 300 articles, 80 quartiers | tables jointes par les écrans mesurés |

Chaque valeur est tirée d'un hachage du numéro de ligne : deux remplissages donnent les mêmes données. Les dates suivent le jour du remplissage.

## Limites

- Les machines GitHub n'ont ni le processeur ni le disque du serveur prévu (VPS de 8 cœurs) : comparer deux passages entre eux, ne pas lire un temps comme celui de la production.
- La charge, la base et l'API partagent la machine. Ni HTTPS, ni proxy, ni réseau : à ajouter au temps vu par un visiteur.
- La part de chaque route est estimée. OpenFGA garde ses droits en mémoire. Les écrans qui demandent Umami répondent « non connecté ».
- Écrans : Chrome sur une machine GitHub, réseau et processeur ralentis par Chrome. Ni Safari, ni vrai téléphone, ni CDN, ni compression du proxy. L'INP vient de quelques gestes simulés : les visiteurs réels feront foi (écran Statistiques de l'admin).
- Worker : le temps de réponse de Resend n'est pas compté.
- Non mesurés : espace personnel, formations, laboratoires, envoi de fichiers.
