# syntax=docker/dockerfile:1
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig*.json vite.config.ts index.html ./
COPY src ./src
COPY functions ./functions
# Optional build-time copy of the same user-provided COMFYUI_URL. Empty means
# the UI starts unconfigured and the /comfy proxy remains optional.
ARG VITE_COMFYUI_BASE_URL=
ENV VITE_COMFYUI_BASE_URL=${VITE_COMFYUI_BASE_URL}
RUN corepack enable && pnpm install --frozen-lockfile && pnpm build

FROM nginx:1.29-alpine
# Substitute only upstream URLs; preserve Nginx runtime variables such as $uri and $host.
# Nginx keeps /comfy as an optional proxy. The empty value is a configuration
# placeholder; set COMFYUI_URL at container runtime to enable it.
ENV COMFYUI_URL=''
ENV BUSINESS_API_URL='http://business:8787'
ENV NGINX_ENVSUBST_VARS='${COMFYUI_URL} ${BUSINESS_API_URL}'
COPY docker/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/dist /usr/share/nginx/html
# Gallery data and images remain served by the ComfyUI calculation node.
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1
