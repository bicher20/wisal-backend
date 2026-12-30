# ---- Dépendances et compilation
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
COPY scripts ./scripts
RUN npm run build && npm prune --omit=dev
# Commit construit, lu par wisal-doctor (A12-10) : --build-arg WISAL_COMMIT, sinon références Git du contexte.
# « .gi[t] » : facultatif, la construction continue sans dépôt Git ; package.json garde une source toujours présente.
COPY package.json .gi[t] ./version/.git/
ARG WISAL_COMMIT=
RUN cd version && node ../scripts/version-image.mjs > ../VERSION

# ---- Image d'exécution : légère, utilisateur non root
FROM node:22-bookworm-slim
ENV NODE_ENV=production
# Photos (sharp, libvips) : par défaut, glibc garde une réserve de mémoire par fil et ne la rend pas. Quarante photos d'annonces laissaient l'API à
# 800 Mo pour 1 Go permis ; 430 Mo avec deux réserves, à vitesse égale (mesures du 26/12/2026, docs/00-decisions.md)
ENV MALLOC_ARENA_MAX=2
# Même motif : un bloc de plus de 256 Ko est rendu dès qu'il est libéré. Sans cela, glibc relève ce seuil toute seule jusqu'à 32 Mo et gardait
# 400 Mo après quatre-vingts photos ; l'API seule dans 1 Go était alors tuée par une vidéo et des PDF (e2e/pannes, 26/12/2026)
ENV MALLOC_MMAP_THRESHOLD_=262144
ENV MALLOC_TRIM_THRESHOLD_=1048576
WORKDIR /app
# ffmpeg : compression des vidéos courtes de la médiathèque (H.264, affiche)
# qpdf : optimisation sans perte des PDF envoyés (CV, data room, devis) — paquet Debian officiel, licence Apache 2.0
RUN apt-get update && apt-get install -y --no-install-recommends tini ffmpeg qpdf && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/VERSION ./VERSION
COPY package.json ./
COPY drizzle ./drizzle
COPY authz ./authz
# Photos des articles rédigés (scripts/seed-articles.ts)
COPY assets ./assets
RUN mkdir -p /app/storage && chown -R node:node /app/storage
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4000/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
# Migrations appliquées avant chaque démarrage (idempotent)
CMD ["sh", "-c", "node dist/src/db/migrate.js && node dist/src/server.js"]
