# Photon (géocodeur OpenStreetMap, projet komoot/photon) — aucune image Docker officielle n'existe :
# on construit depuis le jar officiel publié sur GitHub, version épinglée.
# Photon 1.x exige Java 21 minimum (moteur OpenSearch embarqué).
FROM eclipse-temurin:21-jre-noble

# Version épinglée : vérifier la dernière publication sur https://github.com/komoot/photon/releases
# et que les extraits GraphHopper sont produits pour cette version avant de changer.
ARG PHOTON_VERSION=1.3.0

RUN apt-get update \
 && apt-get install -y --no-install-recommends curl zstd bzip2 ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --uid 10001 --home /photon photon \
 && mkdir -p /opt/photon /photon \
 && curl -fsSL -o /opt/photon/photon.jar "https://github.com/komoot/photon/releases/download/${PHOTON_VERSION}/photon-${PHOTON_VERSION}.jar" \
 && chown -R photon:photon /photon

USER photon
WORKDIR /photon
EXPOSE 2322

# Mémoire Java réglable (à ajuster après mesure réelle sur le serveur, voir deploy/photon/README.md)
ENV JAVA_OPTS="-Xmx1g -Xms512m"

HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=3 \
  CMD curl -fsS http://127.0.0.1:2322/status >/dev/null || exit 1

# Écoute sur toutes les interfaces DU CONTENEUR : le service n'est publié sur aucun port de l'hôte (voir compose)
CMD ["sh", "-c", "exec java $JAVA_OPTS -jar /opt/photon/photon.jar serve -data-dir /photon -listen-ip 0.0.0.0 -listen-port 2322"]
