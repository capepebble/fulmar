# Image de la console : construite depuis les sources de console/ (docker build -f
# deploy/Dockerfile .), pour le projet du moteur (deploy/compose.yaml) comme pour une console seule.
# Construction Next.js autonome, sans les dépendances de développement dans l'image finale.
# Images de base épinglées à leur empreinte (chaîne d'approvisionnement) : une étiquette se
# déplace, une empreinte non ; Dependabot propose les nouvelles empreintes, après sept jours.
# Construction en Node 24 (maintenu jusqu'en avril 2028) : Node 25 et suivants ne livrent plus
# corepack, qui installe ici pnpm vérifié par l'empreinte de `packageManager`. L'image qui
# tourne passe en Node 26, LTS depuis octobre 2026 (2026-11-30) : le code construit est du
# JavaScript, sans aucune pièce propre à un processeur (sharp écarté, voir next.config.ts).
# Il se construit donc une seule fois, sur le processeur de la machine qui construit, pour x86 et
# ARM : `next build` plantait par moments sous l'émulateur ARM (2026-12-22). Le contrôle qui suit
# la construction refuse toute bibliothèque compilée, qui ne tournerait que sur l'un des deux.
FROM --platform=$BUILDPLATFORM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS build
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm build
RUN ! find .next/standalone -type f \( -name '*.node' -o -name '*.so' -o -name '*.so.*' \) | grep .

FROM node:26-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5
RUN addgroup -S -g 10001 console \
    && adduser -S -D -u 10001 -G console -H -h /nonexistent console \
    && mkdir -p /data /shared /deposit && chown 10001:10001 /data /shared /deposit
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=127.0.0.1 \
    PORT=3000
COPY --from=build --chown=10001:10001 /app/.next/standalone ./
COPY --from=build --chown=10001:10001 /app/.next/static ./.next/static
COPY --from=build --chown=10001:10001 /app/public ./public
# Frontal HTTPS (NAS_CONSOLE_TLS=1, projet du moteur) ; sans lui, Next.js démarre seul.
COPY --chown=10001:10001 front/cert.mjs front/front.mjs ./front/
USER 10001
VOLUME ["/data"]
CMD ["node", "front/front.mjs"]
