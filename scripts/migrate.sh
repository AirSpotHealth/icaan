#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
# Local-only migration runner. Runs each migration transactionally and records it.
docker compose exec -T db psql -U postgres -d icaan -v ON_ERROR_STOP=1 -c 'CREATE TABLE IF NOT EXISTS public.schema_migrations(name text PRIMARY KEY, applied_at timestamptz DEFAULT now())'
for file in db/migrations/*.sql; do
 name=$(basename "$file")
 exists=$(docker compose exec -T db psql -U postgres -d icaan -Atc "SELECT count(*) FROM public.schema_migrations WHERE name='$name'")
 if [[ "$exists" = "0" ]]; then
  { echo BEGIN\;; cat "$file"; echo "INSERT INTO public.schema_migrations(name) VALUES ('$name'); COMMIT;"; } | docker compose exec -T db psql -U postgres -d icaan -v ON_ERROR_STOP=1
 fi
done
python3 scripts/runtime-role.py | docker compose exec -T db psql -U postgres -d icaan -v ON_ERROR_STOP=1
