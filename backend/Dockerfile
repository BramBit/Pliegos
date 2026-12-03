# Multi-stage Dockerfile for Pliegos API and Worker
FROM node:24-alpine AS workspace
WORKDIR /app
RUN npm install -g pnpm@12.4.2
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY backend/package.json ./backend/
COPY frontend/package.json ./frontend/

FROM workspace AS build
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY backend/tsconfig.json ./backend/
COPY backend/src ./backend/src
COPY backend/scripts ./backend/scripts
RUN pnpm build

FROM workspace AS runtime
RUN apk add --no-cache curl \
  && pnpm --filter pliegos-backend install --prod --frozen-lockfile --ignore-scripts
COPY --from=build /app/backend/dist ./backend/dist
COPY backend/migrations ./backend/migrations
COPY backend/src/modules/opportunity/infrastructure/adapters/secop/fixtures ./backend/src/modules/opportunity/infrastructure/adapters/secop/fixtures

WORKDIR /app/backend
USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -f http://localhost:3000/health/live || exit 1

CMD ["node", "dist/src/main.js"]
