#!/usr/bin/env bash
# Capture a consistent application database dump, or restore into a fresh local copy.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."

case "${1:-}" in
  backup)
    : "${PGSERVICE:?Set PGSERVICE to the production libpq service}"
    : "${BACKUP_RECIPIENT:?Set BACKUP_RECIPIENT to the local backup key fingerprint}"
    : "${BACKUP_DIR:?Set BACKUP_DIR to a private local backup directory}"
    mkdir -p "$BACKUP_DIR"
    archive=$(mktemp "$BACKUP_DIR/icaan-$(date -u +%Y%m%dT%H%M%SZ).XXXXXXXX")
    trap 'rm -f "$archive"' EXIT
    pg_dump -Fc --no-password | gpg --batch --encrypt --recipient "$BACKUP_RECIPIENT" > "$archive"
    mv "$archive" "$archive.dump.gpg"
    printf '%s\n' "$archive.dump.gpg"
    ;;
  restore)
    archive=${2:?Supply the encrypted backup path}
    db=(docker compose exec -T db)
    target=icaan_copy_$(uuidgen | tr '[:upper:]-' '[:lower:]_')
    "${db[@]}" createdb -U postgres "$target"
    trap '"${db[@]}" dropdb -U postgres "$target"' EXIT
    psql=("${db[@]}" psql -X -U postgres -d "$target" -v ON_ERROR_STOP=1)
    "${psql[@]}" -c 'CREATE EXTENSION IF NOT EXISTS timescaledb' -c 'SELECT timescaledb_pre_restore()' >/dev/null
    gpg --decrypt "$archive" | "${db[@]}" pg_restore -U postgres -d "$target" --exit-on-error
    "${psql[@]}" -c 'SELECT timescaledb_post_restore()' -c 'SELECT count(*) FROM public.schema_migrations' -c 'SET ROLE icaan_runtime' -c 'SELECT id FROM app.public_latest() LIMIT 0' >/dev/null
    trap - EXIT
    printf '%s\n' "$target"
    ;;
  *) echo 'Usage: production-copy.sh backup | restore /absolute/path/to/backup.dump.gpg' >&2; exit 2 ;;
esac
