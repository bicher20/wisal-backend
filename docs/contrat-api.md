# Contrat de l'API

`api.contrat.json` décrit au format OpenAPI 3.1 toutes les routes de l'API : méthode, chemin, paramètres, corps, garde d'accès.
Il est **généré** depuis l'application (routes d'Express, schémas Zod des `validate`, gardes) : ne pas le modifier à la main.

| Besoin | Commande |
| --- | --- |
| Régénérer après un changement de route ou de schéma | `npm run api:contrat` |
| Vérifier qu'il est à jour | `npx tsx scripts/api-contrat.ts` (et `tests/api-contrat.test.ts`) |
| Lister les ruptures avec une autre version | `npx tsx scripts/api-contrat.ts --ruptures <ancien.json>` |
| Vérifier les appels du site ou de l'admin | `node scripts/contrat-consommateurs.mjs api.contrat.json <dossier du dépôt> [--detail]` |

Conflit de fusion sur `api.contrat.json` : prendre l'une des deux versions, puis régénérer.

## Ce que la CI bloque
1. **Contrat pas à jour** (job « qualite », tests).
2. **Rupture** (job « contrat »), par rapport à `main` : route retirée, champ, valeur ou corps retiré, champ devenu obligatoire, type refusé,
   limite durcie (longueur, montant, nombre d'éléments, format), champs en plus refusés, accès restreint, jeton CSRF devenu exigé, champ retiré
   d'une réponse vérifiée. Les choix imbriqués sont comparés à toute profondeur ; une forme que le script ne sait pas lire est signalée dès qu'elle change.
   Une **garde affaiblie** (compte ou droit plus exigé) est signalée de la même façon : à relire avant de la déclarer.
3. **Appel sans route** (job « contrat ») : un chemin et une méthode utilisés par la branche `main` du site ou de l'admin n'existent pas.

Rupture voulue (plus aucun site ni admin en ligne ne s'en sert) : l'écrire dans `api.ruptures.json`, à la racine, avec le texte exact
affiché par la CI : `{ "DELETE /api/x/{id} : route retirée": "24/12/2026, plus appelée depuis l'admin 1a2b3c4" }`. À retirer dès
la PR suivante : une dérogation qui ne sert plus fait échouer la CI.

L'image n'est publiée que si les jobs « qualite » et « contrat » réussissent.

## Réponses
Seules les réponses des parcours essentiels ont un schéma (`scripts/contrat/reponses.ts`). `tests/api-reponses.test.ts` joue ces parcours par
les vraies routes et compare chaque réponse. Un schéma liste les champs garantis ; une réponse peut en contenir d'autres. Les autres
réponses sont marquées « sans schéma vérifié » : rien ne les protège encore.

Un champ renvoyé sans être déclaré fait échouer ce test, sauf ceux de `tests/api-reponses.non-declares.json` (déjà renvoyés le 24/12/2026).
Un nom sensible (mot de passe, jeton, adresse IP…) est refusé dans tous les cas.

## Limites
- Un contrôle fait dans le service (propriétaire, membre d'une structure) n'apparaît pas dans la garde d'accès du contrat.
- Le générateur ne voit pas : une garde écrite à la main dans une route (seules `requireAuth`, `optionalAuth` et `requireRelation` sont lues), ni
  `req.body` ou `req.query` lu par une fonction appelée par la route. Il refuse une route masquée par une autre.
- Un champ non déclaré mais toléré n'est pas détaillé : un champ ajouté à l'intérieur ne se voit que si son nom est sensible.
- Contrôle des appels : le corps et les paramètres envoyés ne sont pas comparés ; un chemin que le script ne sait pas lire est compté à part.
- Entrées lues à la main par une route : décrites dans `scripts/contrat/complements.ts`. La génération s'arrête si une route lit
  `req.body` ou `req.query` sans schéma et sans entrée dans ce fichier.

## À brancher dans le site et l'admin
Le job « contrat » de l'API voit une rupture venue de l'API. Une page du site qui appelle une route absente ne se voit qu'à la prochaine CI de
l'API : ajouter ces deux étapes à la CI de `wisal-front` et de `wisal-admin`, après `npm ci` et **après** Lint et Tests (le dossier ajouté
n'a pas à être analysé) :

```yaml
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          repository: bicher20/wisal-backend
          ref: main
          path: contrat-api
          persist-credentials: false
          sparse-checkout-cone-mode: false
          sparse-checkout: |
            /api.contrat.json
            /scripts/contrat-consommateurs.mjs
      - run: node contrat-api/scripts/contrat-consommateurs.mjs contrat-api/api.contrat.json .
```
