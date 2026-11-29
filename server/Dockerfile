# syntax=docker/dockerfile:1
FROM node:22-alpine
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json ./
# better-sqlite3 needs the native build toolchain when no prebuilt Alpine binary is available.
RUN apk add --no-cache python3 make g++ \
  && corepack enable \
  && pnpm install --frozen-lockfile
COPY src ./src
RUN pnpm typecheck

ENV BUSINESS_HOST=0.0.0.0
ENV BUSINESS_PORT=8787
ENV BUSINESS_DB_PATH=/data/business.sqlite
ENV BUSINESS_ASSETS_ROOT=/data/assets
VOLUME ["/data"]
EXPOSE 8787
CMD ["pnpm", "start"]
