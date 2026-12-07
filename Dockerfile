# syntax=docker/dockerfile:1

FROM node:22-alpine AS frontend-build
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig*.json vite.config.ts index.html ./
COPY public ./public
COPY src ./src
COPY functions ./functions

ARG VITE_COMFYUI_BASE_URL=/comfy
ENV VITE_COMFYUI_BASE_URL=${VITE_COMFYUI_BASE_URL}

RUN corepack enable && pnpm install --frozen-lockfile && pnpm build

FROM node:22-alpine AS business-build
WORKDIR /app/server

COPY server/package.json server/pnpm-lock.yaml server/pnpm-workspace.yaml server/tsconfig.json server/tsconfig.build.json ./
RUN apk add --no-cache python3 make g++ \
  && corepack enable \
  && pnpm install --frozen-lockfile

COPY server/src ./src
COPY catalog/manifest.json ./catalog/manifest.json
COPY data ./catalog/data
COPY img ./catalog/img
COPY skills ./catalog/skills

RUN pnpm exec tsc -p tsconfig.build.json \
  && cp src/db/schema.sql dist/db/schema.sql \
  && pnpm prune --prod

FROM node:22-alpine AS runtime

RUN apk add --no-cache dumb-init gettext nginx

WORKDIR /app

COPY --from=business-build /app/server/node_modules ./server/node_modules
COPY --from=business-build /app/server/dist ./server/dist
COPY --from=business-build /app/server/catalog ./catalog
COPY src/workflows ./src/workflows
COPY --from=frontend-build /app/dist /usr/share/nginx/html
COPY docker/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY docker/start.sh /usr/local/bin/start.sh

RUN chmod 0755 /usr/local/bin/start.sh \
  && rm -f /etc/nginx/conf.d/default.conf

ENV BUSINESS_HOST=0.0.0.0 \
    BUSINESS_PORT=8787 \
    BUSINESS_DB_PATH=/data/business.sqlite \
    BUSINESS_ASSETS_ROOT=/data/assets \
    BUSINESS_CATALOG_ROOT=/app/catalog \
    BUSINESS_API_URL=http://127.0.0.1:8787 \
    COMFYUI_URL=''

VOLUME ["/data"]
EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:8787/healthz').then((response) => process.exit(response.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["dumb-init", "--"]
CMD ["/usr/local/bin/start.sh"]
