#!/usr/bin/env bash
# Build de production : code validé (HEAD de wisal-front) + fichiers de la rubrique Finance, dans une copie isolée
# (n'inclut pas les travaux en cours des autres agents et n'écrase pas le .next d'un serveur lancé sur :3000).
set -euo pipefail
SRC=/home/claude/wisal-front; DST=/tmp/wf-build
NM="$DST/node_modules"; [ -d "$NM" ] && mv "$NM" /tmp/wf-nm-keep
rm -rf "$DST" && mkdir -p "$DST"
(cd "$SRC" && git archive HEAD) | tar -xf - -C "$DST"
(cd "$SRC" && tar -cf - src/app/finance src/components/finance src/lib/finance) | tar -xf - -C "$DST"
[ -d /tmp/wf-nm-keep ] && mv /tmp/wf-nm-keep "$NM"
cd "$DST"
[ -d node_modules ] || npm ci --no-audit --no-fund --loglevel=error
NEXT_PUBLIC_API_URL=http://127.0.0.1:9 NEXT_PUBLIC_SITE_URL=https://www.example.ma NEXT_PUBLIC_MEDIA_URL=https://media.example.ma npx next build
