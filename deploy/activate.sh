#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ "$1" =~ ^sha256:[0-9a-f]{64}$ && "$2" =~ ^sha256:[0-9a-f]{64}$ ]]
cd /opt/icaan
exec 9>release.lock
flock -n 9
source /etc/icaan/release.env
[[ "$REGISTRY" =~ ^[0-9]{12}\.dkr\.ecr\.ap-southeast-2\.amazonaws\.com$ ]]
export PGSERVICE
candidate=$(mktemp -d "$PWD/release.XXXXXXXX")
aws ecr get-login-password --region ap-southeast-2 | docker login --username AWS --password-stdin "$REGISTRY"
api="$REGISTRY/icaan/api@$1"
web="$REGISTRY/icaan/web@$2"
docker pull "$api"
docker pull "$web"
container=$(docker create "$web")
trap 'docker rm "$container" >/dev/null' EXIT
docker cp "$container:/opt/icaan-release/." "$candidate"
printf 'API_IMAGE=%s\nWEB_IMAGE=%s\n' "$api" "$web" > "$candidate/images.env"
compose() {
  docker compose --env-file "$1/images.env" -f "$1/production.compose.yml" "${@:2}"
}
start_release() {
  compose "$1" up -d --wait --wait-timeout 90 &&
    curl --fail --silent --show-error --retry 5 --retry-all-errors --max-time 10 http://127.0.0.1:8080/healthz >/dev/null
}
# Keep a protected pre-migration dump. The host storage must be encrypted.
pg_dump --no-password -Fc -f "$candidate/pre-migration.dump"
psql -X -v ON_ERROR_STOP=1 -c 'CREATE TABLE IF NOT EXISTS public.schema_migrations(name text PRIMARY KEY, applied_at timestamptz DEFAULT now())'
for migration in "$candidate"/migrations/*.sql; do
  name=$(basename "$migration")
  [[ "$name" =~ ^[0-9]+_[a-z0-9_]+\.sql$ ]]
  applied=$(psql -XAt -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM public.schema_migrations WHERE name='$name'")
  if [[ "$applied" == 0 ]]; then
    psql -X -1 -v ON_ERROR_STOP=1 -f "$migration" -c "INSERT INTO public.schema_migrations(name) VALUES ('$name')"
  fi
done
psql -X -v ON_ERROR_STOP=1 -c 'GRANT icaan_api TO icaan_runtime'
if start_release "$candidate"; then
  ln -s "$candidate" "$candidate/new-current"
  mv -Tf "$candidate/new-current" current
else
  if [[ -d current ]]; then
    start_release current || { echo "Production rollback failed its health check" >&2; exit 1; }
  else
    # On the first release a partial Compose start can leave a public service running.
    compose "$candidate" down
  fi
  exit 1
fi
