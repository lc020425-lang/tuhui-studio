#!/usr/bin/env bash
# Dedicated Docker-internal network, no production env/data, no host ports.
set -euo pipefail
cd "$(dirname "$0")/.."
image="${RELEASE_IMAGE:?set RELEASE_IMAGE to the immutable candidate ID}"
run="draw-final-worker-$(date +%s)-$RANDOM"
net="$run-net"; db="$run-db"; redis="$run-redis"; app="$run-test"
cleanup(){ docker rm -fv "$app" "$db" "$redis" >/dev/null 2>&1 || true; docker network rm "$net" >/dev/null 2>&1 || true; }
trap cleanup EXIT
trap 'exit 130' INT TERM
docker network create --internal "$net" >/dev/null
docker run -d --pull=never --name "$db" --network "$net" --network-alias fixture-db --memory 384m --cpus .5 -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=fixture postgres:16-alpine >/dev/null
docker run -d --pull=never --name "$redis" --network "$net" --network-alias fixture-redis --memory 128m --cpus .5 redis:7-alpine redis-server --save '' >/dev/null
for i in $(seq 1 90); do docker logs "$db" 2>&1 | grep -q 'init process complete' && docker exec "$db" pg_isready -U postgres -d fixture >/dev/null 2>&1 && break; sleep 1; done
secret="$(openssl rand -hex 32)"
docker create --name "$app" --network "$net" --memory 1g --cpus 1 --security-opt no-new-privileges:true \
 -e RELEASE_FIXTURE=true -e NODE_ENV=test -e LOG_TO_FILES=false -e RAYON_NUM_THREADS=1 -e UV_THREADPOOL_SIZE=1 \
 -e DATABASE_URL='postgresql://postgres@fixture-db:5432/fixture?connection_limit=4' -e REDIS_URL=redis://fixture-redis:6379 \
 -e JWT_SECRET="$secret" -e API_CONFIG_ENCRYPTION_KEY="$secret" -e ADMIN_PASSWORD=fixture-testing-only \
 -e PAID_IMAGE_PROTECTION=true -e IMAGE_ADMISSION_LIMITS=true -e CHANNEL_SNAPSHOT_KEY_FILE=/data/channel.key \
 -e MEDIA_SIGNING_KEY_FILE=/data/media.key -e MEDIA_PERSISTENT_ROOT=/data -e SKIP_DB_MIGRATIONS=true \
 -e VIDEO_CHANNEL_PINNING=true -e VIDEO_CHANNEL_PINNING_SINCE=2026-11-13T00:00:00.000Z \
 "$image" sh -c 'node -e "const c=require(\"crypto\"),f=require(\"fs\");for(const n of [\"channel\",\"media\"])f.writeFileSync(\"/data/\"+n+\".key\",c.randomBytes(32).toString(\"hex\"),{mode:384})" && ./node_modules/.bin/prisma migrate deploy && node /app/backend/fixture.cjs' >/dev/null
docker cp tests/release-worker-fixture.cjs "$app":/app/backend/fixture.cjs
docker start "$app" >/dev/null
for i in $(seq 1 240); do
 running="$(docker inspect --format '{{.State.Running}}' "$app")"
 [ "$running" = false ] && break
 sleep 1
done
[ "$(docker inspect --format '{{.State.Running}}' "$app")" = false ] || { echo 'fixture deadline exceeded'; exit 1; }
docker logs "$app" 2>&1
[ "$(docker inspect --format '{{.State.ExitCode}}' "$app")" = 0 ]
docker logs "$app" 2>&1 | grep -q 'FIXTURE_RESULT.*"passed":true'
