# Sauvegardes chiffrées de Wisal : pg_dump 16 (même version que le serveur), age (chiffrement), rclone (copie S3).
FROM postgres:16-alpine
RUN apk add --no-cache bash age rclone curl tini tar gzip \
 && install -d -o 1000 -g 1000 -m 700 /sauvegardes \
 && install -d -o 1000 -g 1000 -m 755 /externe
COPY sauvegarde.sh /usr/local/bin/wisal-sauvegarde
COPY planificateur.sh /usr/local/bin/wisal-planificateur
COPY sante.sh /usr/local/bin/wisal-sauvegarde-sante
RUN chmod 755 /usr/local/bin/wisal-sauvegarde /usr/local/bin/wisal-planificateur /usr/local/bin/wisal-sauvegarde-sante
USER 1000:1000
ENV HOME=/tmp
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["wisal-planificateur"]
