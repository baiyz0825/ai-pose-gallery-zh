#!/bin/sh
set -eu

# Render only application variables so Nginx runtime variables such as $host
# and $uri remain intact in the generated configuration.
envsubst '${COMFYUI_URL} ${BUSINESS_API_URL}' \
  < /etc/nginx/templates/default.conf.template \
  > /etc/nginx/http.d/default.conf
nginx -t

stopping=0
business_pid=
nginx_pid=

shutdown() {
  if [ "$stopping" -eq 1 ]; then
    return
  fi
  stopping=1
  [ -z "$business_pid" ] || kill -TERM "$business_pid" 2>/dev/null || true
  [ -z "$nginx_pid" ] || kill -TERM "$nginx_pid" 2>/dev/null || true
}

trap shutdown TERM INT QUIT

node /app/server/dist/main.js &
business_pid=$!
nginx -g 'daemon off;' &
nginx_pid=$!

set +e
wait -n "$business_pid" "$nginx_pid"
status=$?
set -e

shutdown
wait "$business_pid" 2>/dev/null || true
wait "$nginx_pid" 2>/dev/null || true

[ "$stopping" -eq 1 ] && exit 0
exit "$status"
