# syntax=docker/dockerfile:1

FROM node:26-bookworm-slim AS deps

WORKDIR /app

COPY package.json package-lock.json ./
COPY server/package.json ./server/package.json
COPY sdk/package.json ./sdk/package.json
COPY demo/package.json ./demo/package.json

RUN npm ci --omit=dev --ignore-scripts

FROM deps AS builder

RUN npm ci --ignore-scripts

COPY tsconfig.base.json ./
COPY server/tsconfig.json ./server/tsconfig.json
COPY server/src ./server/src

RUN npm run build -w server

FROM node:26-bookworm-slim AS runtime

ENV NODE_ENV=production \
  HOST=0.0.0.0 \
  PORT=3000 \
  DB_PATH=/data/pairmyapp.db

WORKDIR /app

COPY --from=deps /app/package.json ./package.json
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/server/package.json ./server/package.json
COPY --from=builder /app/server/dist ./server/dist
COPY scripts/backup-sqlite.mjs ./scripts/backup-sqlite.mjs

RUN mkdir -p /data && chown -R node:node /app /data

USER node

EXPOSE 3000

VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || '3000') + '/healthz').then((res) => process.exit(res.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "server/dist/main.js"]
