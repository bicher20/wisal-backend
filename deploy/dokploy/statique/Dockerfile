# Serveur de fichiers statiques interne (HTTP seul, derrière Traefik de Dokploy) :
#   :8080 → media.<domaine> (photos publiques)   :8081 → tiles.<domaine> (carte PMTiles)   :8082 → santé (interne)
FROM caddy:2.10-alpine
COPY Caddyfile /etc/caddy/Caddyfile
# Vérification de la syntaxe dès la construction : un Caddyfile invalide fait échouer le déploiement, pas le site
RUN WISAL_DOMAIN=exemple.ma caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
EXPOSE 8080 8081
