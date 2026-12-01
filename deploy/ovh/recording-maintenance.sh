#!/usr/bin/env bash
set -euo pipefail
exec 9>/run/lock/khalil-recording-maintenance.lock
flock -n 9 || exit 0
# Dangling images only: never remove tagged rollback images, containers or volumes.
docker image prune --force --filter until=24h | tail -n 1
# Low space (the API refuses uploads under 3 GiB free): also drop week-old unused images, stopped containers and unused volumes.
if [ "$(df --output=avail -BG / | tail -1 | tr -dc 0-9)" -lt 8 ]; then
  docker image prune -af --filter until=168h | tail -n 1
  docker container prune -f --filter until=168h | tail -n 1
  docker volume prune -f | tail -n 1
  journalctl --vacuum-size=200M 2>&1 | tail -n 1
fi
if [ "$(docker inspect -f '{{.State.Health.Status}}' deploy-rh-khalil-api-1 2>/dev/null || true)" = healthy ]; then
  timeout 240 docker exec -i deploy-rh-khalil-api-1 node < /usr/local/lib/khalil/recording-maintenance.cjs
fi
df -h /
