#!/usr/bin/env bash
# Runs on the OVH server (piped in by the GitHub workflow): builds the API image from the uploaded source, switches the
# production compose file to it and waits for "healthy". If the new container does not become healthy the previous
# image is restored. With --build-only it only builds and checks that the image loads (used to test the pipeline).
set -euo pipefail
SHA=${1:?commit sha}; MODE=${2:-}
ROOT=/srv/rh/khalil-security
CTX=$ROOT/ci/api/$SHA
COMPOSE=$ROOT/api-compose.private.json
TAG=rh-khalil-api:git-${SHA:0:12}
CONTAINER=deploy-rh-khalil-api-1
[ -f "$CTX/Dockerfile" ] || { echo "missing upload $CTX"; exit 1; }
docker build -q -t "$TAG" "$CTX" >/dev/null
docker run --rm --entrypoint node "$TAG" -e "require('./src/live-recordings');require('./src/live-broadcast');require('./src/live-comments');console.log('image loads')"
[ "$MODE" = "--build-only" ] && { echo "built $TAG"; exit 0; }
OLD=$(sudo grep -o 'rh-khalil-api:[A-Za-z0-9._-]*' "$COMPOSE" | head -1)
[ -n "$OLD" ] || { echo "cannot find the current image in $COMPOSE"; exit 1; }
[ "$OLD" = "$TAG" ] && { echo "already running $TAG"; exit 0; }
# Check the candidate application's growth before replacing the running API.
if [ "$(docker exec "$CONTAINER" node -e 'console.log(Number(process.env.ECHO_STORAGE_LIMIT_BYTES)>0)')" = true ]; then
 image_bytes() {
  docker run --rm --entrypoint node "$1" -e 'const fs=require("fs"),path=require("path");let n=0;function walk(p){for(const e of fs.readdirSync(p,{withFileTypes:true})){const f=path.join(p,e.name);if(e.isDirectory())walk(f);else if(e.isFile())n+=fs.statSync(f).size;}}walk("/app");if(fs.existsSync("/opt/yt-dlp"))walk("/opt/yt-dlp");console.log(n);'
 }
 CANDIDATE_BYTES=$(image_bytes "$TAG")
 CURRENT_BYTES=$(image_bytes "$OLD")
 GROWTH=$((CANDIDATE_BYTES-CURRENT_BYTES)); [ "$GROWTH" -ge 0 ] || GROWTH=0
 STORAGE_LEASE=$(docker exec "$CONTAINER" node scripts/storage-deployment.cjs reserve "$GROWTH")
 trap 'docker exec "$CONTAINER" node scripts/storage-deployment.cjs release "$STORAGE_LEASE" >/dev/null 2>&1 || true' EXIT
fi
BACKUP=$ROOT/ci/api-compose.before-${SHA:0:12}.json
sudo cp -p "$COMPOSE" "$BACKUP"
up() {
  sudo docker compose -p khalil-api -f "$COMPOSE" up -d --no-deps rh-khalil-api || return 1
  for i in $(seq 1 40); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' "$CONTAINER" 2>/dev/null || echo none)" = healthy ] && return 0
    sleep 3
  done
  return 1
}
sudo sed -i "s#$OLD#$TAG#" "$COMPOSE"
if up && docker exec "$CONTAINER" node scripts/record-deployment.cjs "$SHA"; then
  echo "deployed $TAG (was $OLD)"
else
  echo "deployment verification failed, rolling back to $OLD"
  docker logs --tail 20 "$CONTAINER" 2>&1 | cut -c1-200 || true
  sudo cp -p "$BACKUP" "$COMPOSE"; up || true
  exit 1
fi
ls -dt "$ROOT"/ci/api/*/ | tail -n +4 | xargs -r rm -rf
docker images --format '{{.Repository}}:{{.Tag}}' rh-khalil-api | grep ':git-' | tail -n +4 | xargs -r docker rmi >/dev/null 2>&1 || true
