#!/usr/bin/env bash
set -Eeuo pipefail

APP_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR"

env_value() {
  sed -n "s/^$1=//p" .env 2>/dev/null | tail -n 1 | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//"
}

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker is required. Install Docker Engine and the Compose plugin first." >&2
  exit 1
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "Docker Compose plugin is required (try: docker compose version)." >&2
  exit 1
fi

generated_admin_password=""
if [[ ! -f .env ]]; then
  cp .env.example .env
  jwt_secret="$(openssl rand -hex 32)"
  encryption_key="$(openssl rand -hex 32)"
  generated_admin_password="$(openssl rand -hex 16)"
  postgres_password="$(openssl rand -hex 16)"
  sed -i \
    -e "s/^JWT_SECRET=.*/JWT_SECRET=${jwt_secret}/" \
    -e "s/^API_CONFIG_ENCRYPTION_KEY=.*/API_CONFIG_ENCRYPTION_KEY=${encryption_key}/" \
    -e "s/^ADMIN_PASSWORD=.*/ADMIN_PASSWORD=${generated_admin_password}/" \
    -e "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=${postgres_password}/" \
    .env
  chmod 600 .env
  echo "Created .env with generated production secrets."
fi

app_port="$(env_value APP_PORT)"
app_port="${app_port:-3001}"
admin_username="$(env_value ADMIN_USERNAME)"
admin_username="${admin_username:-admin}"

echo "Building and starting the application..."
docker compose up -d --build

echo "Waiting for the health check..."
for _ in {1..30}; do
  if curl --fail --silent --show-error "http://127.0.0.1:${app_port}/api/health" >/dev/null; then
    echo "Application is ready on the server: http://127.0.0.1:${app_port}"
    echo "For remote access configure HTTPS reverse proxy or an SSH tunnel (see docs/DOCKER_DEPLOY.md)."
    if [[ -n "$generated_admin_password" ]]; then
      echo "Initial admin username: $admin_username"
      echo "Initial admin password: $generated_admin_password"
      echo "Store this password securely; it is also stored in the protected .env file."
    fi
    exit 0
  fi
  sleep 2
done

echo "The container started but did not become healthy in time." >&2
docker compose ps >&2 || true
docker compose logs --tail=80 app >&2 || true
exit 1
