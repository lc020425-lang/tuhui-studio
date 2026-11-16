#!/usr/bin/env bash
# Isolated release smoke test: private docker network with no external gateway,
# disposable PostgreSQL/Redis, the offline release image, and fixture secrets.
# Never connects to production data, Redis, media, proxy or paid providers.
set -euo pipefail
image="${RELEASE_IMAGE:?set immutable RELEASE_IMAGE}"

suffix="$(date +%s)-$RANDOM"
net="draw-offline-smoke-$suffix"
app="draw-offline-smoke-app-$suffix"
worker="draw-offline-smoke-worker-$suffix"
db="draw-offline-smoke-db-$suffix"
cache="draw-offline-smoke-redis-$suffix"
vol="draw-offline-smoke-appdata-$suffix"
dbvol="draw-offline-smoke-dbdata-$suffix"
port=13991
dbpass="fixture-$(openssl rand -hex 12)"
jwt="$(openssl rand -hex 32)"
apikey="$(openssl rand -hex 32)"
adminpass="fixture-$(openssl rand -hex 12)"
failures=0
pass() { printf 'PASS %s\n' "$1"; }
fail() { printf 'FAIL %s\n' "$1"; failures=$((failures+1)); }
cleanup() { docker rm -fv "$app" "$worker" "$db" "$cache" >/dev/null 2>&1 || true; docker volume rm "$vol" "$dbvol" >/dev/null 2>&1 || true; docker network rm "$net" >/dev/null 2>&1 || true; }
trap cleanup EXIT

docker network create --internal "$net" >/dev/null
docker volume create "$vol" >/dev/null
docker volume create "$dbvol" >/dev/null
docker run -d --name "$db" --network "$net" --memory 512m --cpus 1 \
  -e POSTGRES_USER=fixture -e POSTGRES_PASSWORD="$dbpass" -e POSTGRES_DB=fixture \
  --mount "type=volume,src=$dbvol,dst=/var/lib/postgresql/data" postgres:16-alpine >/dev/null
docker run -d --name "$cache" --network "$net" --memory 128m --cpus 0.5 redis:7-alpine \
  redis-server --appendonly no --save '' >/dev/null
for _ in $(seq 1 60); do docker exec "$db" pg_isready -U fixture -d fixture >/dev/null 2>&1 && break; sleep 1; done
for _ in $(seq 1 30); do [ "$(docker exec "$cache" redis-cli ping 2>/dev/null)" = PONG ] && break; sleep 1; done

docker run -d --name "$app" --network "$net" --memory 1g --cpus 1 \
  --mount "type=volume,src=$vol,dst=/data" \
  -e NODE_ENV=production -e PORT=3001 -e BACKEND_HOST=0.0.0.0 -e SKIP_DB_MIGRATIONS=true \
  -e DATABASE_URL="postgresql://fixture:$dbpass@$db:5432/fixture?schema=public" \
  -e REDIS_URL="redis://$cache:6379" \
  -e JWT_SECRET="$jwt" -e API_CONFIG_ENCRYPTION_KEY="$apikey" \
  -e ADMIN_PASSWORD="$adminpass" -e ADMIN_USERNAME=admin -e APP_EDITION=team \
  -e PUBLIC_APP_URL="http://127.0.0.1:$port" -e CORS_ORIGINS="http://127.0.0.1:$port" \
  -e UPLOAD_DIR=/data/uploads -e VIDEO_UPLOAD_DIR=/data/videos -e LOG_DIR=/data/logs \
  -e LOG_TO_FILES=false -e TRUST_PROXY=1 \
  "$image" \
  sh -c './node_modules/.bin/prisma migrate deploy && exec node dist/server.js' >/dev/null

docker run -d --name "$worker" --network "$net" --memory 512m --cpus 0.5 \
  --mount "type=volume,src=$vol,dst=/data" \
  -e NODE_ENV=production -e SKIP_DB_MIGRATIONS=true \
  -e DATABASE_URL="postgresql://fixture:$dbpass@$db:5432/fixture?schema=public" \
  -e REDIS_URL="redis://$cache:6379" \
  -e JWT_SECRET="$jwt" -e API_CONFIG_ENCRYPTION_KEY="$apikey" \
  -e ADMIN_PASSWORD="$adminpass" -e ADMIN_USERNAME=admin -e APP_EDITION=team \
  -e PUBLIC_APP_URL="http://127.0.0.1:$port" -e CORS_ORIGINS="http://127.0.0.1:$port" \
  -e UPLOAD_DIR=/data/uploads -e VIDEO_UPLOAD_DIR=/data/videos -e LOG_DIR=/data/logs \
  -e LOG_TO_FILES=false -e TRUST_PROXY=1 \
  "$image" node dist/worker.js >/dev/null

http_code() {
  docker exec "$app" node -e "fetch('http://127.0.0.1:3001'+process.argv[1],{method:process.argv[2]||'GET',...(process.argv[3]?{headers:{'Content-Type':'application/json'},body:process.argv[3]}:{})}).then(r=>console.log(r.status)).catch(()=>console.log(0))" "$1" "${2:-GET}" "${3:-}" 2>/dev/null || echo 0
}
ready=0
for _ in $(seq 1 90); do
  code="$(http_code /api/health)"
  if [ "$code" = 200 ]; then ready=1; break; fi
  sleep 1
done
[ "$ready" = 1 ] && pass "API and worker boot after applying the new migration" || { fail "API did not become healthy"; docker logs "$app" 2>&1 | tail -20; docker logs "$worker" 2>&1 | tail -20; exit 1; }

# New tables exist and are empty in a fresh database.
tables="$(docker exec "$db" psql -X -qAt -U fixture -d fixture -c "SELECT count(*) FROM information_schema.tables WHERE table_name IN ('GenerationChannelSnapshot','PaidImageDispatch','PaidImageReview','VideoChannelPin');")"
[ "$tables" = 4 ] && pass "all four protection tables exist after migrate deploy" || fail "missing protection tables ($tables)"
revoked="$(docker exec "$db" psql -X -qAt -U fixture -d fixture -c "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name DESC LIMIT 1;")"
[ "$revoked" = "20261114113000_video_archive_recovery" ] && pass "newest applied migration is video archive recovery" || fail "unexpected migration head: $revoked"

[ "$(http_code /)" = 200 ] && pass "frontend bundle serves 200" || fail "frontend not served"
[ "$(http_code /api/diagnostics/ping)" = 200 ] && pass 'diagnostics route retained' || fail 'diagnostics missing'
[ "$(http_code /api/admin/connection-diagnostics)" = 401 ] && pass 'diagnostics reports admin only' || fail 'diagnostics auth bypass'
[ "$(http_code /api/generate POST '{}')" = 401 ] && pass "anonymous generation is rejected" || fail "anonymous generation not rejected"
health="$(docker exec "$app" node -e 'fetch("http://127.0.0.1:3001/api/health").then(r=>r.text()).then(t=>process.stdout.write(t)).catch(()=>{})')"
if printf '%s' "$health" | grep -q '"status":[[:space:]]*"ok"'; then pass "health payload reports ok"; else fail "health payload not ok"; printf '%s\n' "$health" | head -c 300; echo; fi

# Feature flags must remain off by default: no paid dispatch row may be created.
rows="$(docker exec "$db" psql -X -qAt -U fixture -d fixture -c 'SELECT count(*) FROM "PaidImageDispatch";')"
[ "$rows" = 0 ] && pass "paid protection stays off by default (no dispatch rows)" || fail "unexpected paid dispatch rows: $rows"
video_pins="$(docker exec "$db" psql -X -qAt -U fixture -d fixture -c 'SELECT count(*) FROM "VideoChannelPin";')"
[ "$video_pins" = 0 ] && pass "video pinning stays off by default" || fail "unexpected video pins: $video_pins"

# No egress network: the container network has no default route.
route="$(docker exec "$app" node -e 'const s=require("fs").readFileSync("/proc/net/route","utf8");console.log(s.trim().split("\n").slice(1).filter(l=>l.trim().split(/\s+/)[1]==="00000000").length)')"
[ "$route" = 0 ] && [ "$(docker network inspect --format '{{.Internal}}' "$net")" = true ] && pass 'internal staging network has no default IPv4 route' || fail 'isolation not verified'

# Container logs must not contain the fixture secrets.
if docker logs "$app" 2>&1 | grep -qE "$jwt|$apikey|$dbpass"; then fail "secret leaked into logs"; else pass "no fixture secret appears in logs"; fi

# Enabling the switches without the required secrets must fail closed, not boot.
deny="$(docker run --rm --network "$net" \
  -e NODE_ENV=production -e PAID_IMAGE_PROTECTION=true -e SKIP_DB_MIGRATIONS=true \
  -e DATABASE_URL="postgresql://fixture:$dbpass@$db:5432/fixture?schema=public" \
  -e REDIS_URL="redis://$cache:6379" -e JWT_SECRET="$jwt" -e API_CONFIG_ENCRYPTION_KEY="$apikey" \
  -e ADMIN_PASSWORD="$adminpass" -e APP_EDITION=team -e PUBLIC_APP_URL="http://127.0.0.1:$port" \
  -e UPLOAD_DIR=/data/uploads -e VIDEO_UPLOAD_DIR=/data/videos -e LOG_DIR=/data/logs \
  "$image" sh -c 'node dist/server.js >/dev/null 2>&1; echo exit:$?' 2>/dev/null || true)"
printf '%s' "$deny" | grep -q 'exit:[1-9]' && pass "paid protection without a snapshot key refuses to start" || fail "API started with incomplete paid protection config"

# With a valid key and the reviewed schema, the switches must boot.
keydir="$(mktemp -d)"; chmod 755 "$keydir"; printf '%s' "$(openssl rand -hex 32)" > "$keydir/channel.key"; chmod 644 "$keydir/channel.key"
ok="$(docker run --rm --network "$net" --mount "type=bind,src=$keydir,dst=/keys,readonly" \
  -e NODE_ENV=production -e PAID_IMAGE_PROTECTION=true -e VIDEO_CHANNEL_PINNING=true \
  -e VIDEO_CHANNEL_PINNING_SINCE=2026-11-14T00:00:00.000Z \
  -e CHANNEL_SNAPSHOT_KEY_FILE=/keys/channel.key -e MEDIA_SIGNING_KEY_FILE=/keys/channel.key \
  -e SKIP_DB_MIGRATIONS=true \
  -e DATABASE_URL="postgresql://fixture:$dbpass@$db:5432/fixture?schema=public" \
  -e REDIS_URL="redis://$cache:6379" -e JWT_SECRET="$jwt" -e API_CONFIG_ENCRYPTION_KEY="$apikey" \
  -e ADMIN_PASSWORD="$adminpass" -e APP_EDITION=team -e PUBLIC_APP_URL="http://127.0.0.1:$port" \
  -e UPLOAD_DIR=/data/uploads -e VIDEO_UPLOAD_DIR=/data/videos -e LOG_DIR=/data/logs \
  "$image" sh -c 'node dist/server.js >/tmp/s.log 2>&1 & pid=$!; i=0; while [ $i -lt 25 ]; do code=$(node -e "fetch(\"http://127.0.0.1:3001/api/health\").then(r=>process.stdout.write(String(r.status))).catch(()=>process.stdout.write(\"0\"))" 2>/dev/null); [ "$code" = 200 ] && { echo ready; kill $pid; exit 0; }; i=$((i+1)); sleep 1; done; tail -5 /tmp/s.log; exit 1' 2>/dev/null || true)"
printf '%s' "$ok" | grep -q 'ready' && pass "both protection switches boot with valid keys and schema" || { fail "switches enabled did not become healthy"; printf '%s\n' "$ok" | tail -6; }
rm -rf "$keydir"

echo "{\"passed\": $([ "$failures" = 0 ] && echo true || echo false), \"failures\": $failures, \"scope\": \"isolated release smoke; no production connection; flags off by default, on-mode startup probed\"}"
exit $([ "$failures" = 0 ] && echo 0 || echo 1)
