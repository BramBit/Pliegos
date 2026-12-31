# Multi-stage Dockerfile for Pliegos API and Worker
FROM node:24-alpine@sha256:da569d43a16b0fb87cfd57abdbf55e8bf7175a19683ebca4328bbddb68061a4c AS base

FROM base AS pdf-sandbox-build
RUN apk add --no-cache build-base linux-headers libseccomp-dev=2.6.2-r0
COPY backend/scripts/pdf-sandbox/launcher.c /tmp/launcher.c
RUN cc -std=c11 -O2 -Wall -Wextra -Werror -fstack-protector-strong \
      -D_FORTIFY_SOURCE=2 -Wl,-z,relro,-z,now -s \
      -o /usr/local/bin/pliegos-pdf-sandbox /tmp/launcher.c -lseccomp

FROM base AS workspace
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN npm install --global "$(node -p "require('./package.json').packageManager")"
COPY backend/package.json ./backend/
COPY frontend/package.json ./frontend/

FROM workspace AS build
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY backend/tsconfig.json ./backend/
COPY backend/src ./backend/src
COPY backend/scripts ./backend/scripts
RUN pnpm build

FROM workspace AS document-runtime
RUN apk add --no-cache curl font-dejavu=2.37-r6 libseccomp=2.6.2-r0 \
      poppler-utils=25.12.0-r1 tesseract-ocr=5.5.2-r0 tesseract-ocr-data-spa=5.5.2-r0
COPY --from=pdf-sandbox-build /usr/local/bin/pliegos-pdf-sandbox /usr/local/bin/pliegos-pdf-sandbox

FROM document-runtime AS runtime
RUN pnpm --filter pliegos-backend install --prod --frozen-lockfile --ignore-scripts
COPY --from=build /app/backend/dist ./backend/dist
COPY backend/migrations ./backend/migrations
COPY backend/src/modules/opportunity/infrastructure/adapters/secop/fixtures ./backend/src/modules/opportunity/infrastructure/adapters/secop/fixtures

COPY --chmod=755 backend/scripts/pdf-sandbox/entrypoint.sh /usr/local/bin/pliegos-entrypoint
WORKDIR /app/backend
USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -f http://localhost:3000/health/live || exit 1

ENTRYPOINT ["/usr/local/bin/pliegos-entrypoint"]
CMD ["node", "dist/src/main.js"]
