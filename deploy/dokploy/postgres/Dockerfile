# PostgreSQL 16 + PostGIS 3.5 (base Alpine, comme l'ancienne image postgres:16-alpine : mêmes collations).
# Le script d'initialisation (création de la base « openfga ») est copié dans l'image : Dokploy reclone le dépôt
# à chaque déploiement, on ne monte donc aucun fichier du dépôt dans un conteneur.
# Il ne s'exécute qu'au premier démarrage, sur un volume vide.
FROM postgis/postgis:16-3.5-alpine
COPY init.sql /docker-entrypoint-initdb.d/10-openfga.sql
