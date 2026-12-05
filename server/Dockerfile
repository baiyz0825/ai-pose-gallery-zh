# syntax=docker/dockerfile:1
FROM node:22-alpine
WORKDIR /app

COPY server/package.json server/pnpm-lock.yaml server/pnpm-workspace.yaml server/tsconfig.json ./
# better-sqlite3 needs the native build toolchain when no prebuilt Alpine binary is available.
RUN apk add --no-cache python3 make g++ \
  && corepack enable \
  && pnpm install --frozen-lockfile
COPY server/src ./src
COPY catalog/manifest.json ./catalog/manifest.json
COPY data ./catalog/data
COPY img ./catalog/img
COPY skills ./catalog/skills
RUN pnpm typecheck

ENV BUSINESS_HOST=0.0.0.0
ENV BUSINESS_PORT=8787
ENV BUSINESS_DB_PATH=/data/business.sqlite
ENV BUSINESS_ASSETS_ROOT=/data/assets
ENV BUSINESS_CATALOG_ROOT=/app/catalog
VOLUME ["/data"]
EXPOSE 8787
CMD ["pnpm", "start"]
