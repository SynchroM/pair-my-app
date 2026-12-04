#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

if [[ "${1:-}" == "--compose" ]]; then
  shift
  BACKUP_DIR="${BACKUP_DIR:-${REPO_ROOT}/backups}"
  RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-4}"
  TIMESTAMP="$(date -u +%Y-%m-%dT%H-%M-%SZ)"
  CONTAINER_TMP="/tmp/pairmyapp-${TIMESTAMP}.db"
  HOST_TMP="${BACKUP_DIR}/pairmyapp-${TIMESTAMP}.db.tmp"
  HOST_DEST="${BACKUP_DIR}/pairmyapp-${TIMESTAMP}.db"

  mkdir -p "${BACKUP_DIR}"

  docker compose -f "${REPO_ROOT}/docker-compose.yml" exec -T relay \
    node -e "
      import('better-sqlite3').then(async ({ default: Database }) => {
        const db = new Database(process.env.DB_PATH || '/data/pairmyapp.db', { fileMustExist: true });
        try {
          await db.backup('${CONTAINER_TMP}');
        } finally {
          db.close();
        }
      }).catch((err) => {
        console.error(err);
        process.exit(1);
      });
    "

  trap 'docker compose -f "${REPO_ROOT}/docker-compose.yml" exec -T relay rm -f "${CONTAINER_TMP}" >/dev/null 2>&1 || true' EXIT
  docker compose -f "${REPO_ROOT}/docker-compose.yml" cp "relay:${CONTAINER_TMP}" "${HOST_TMP}"
  mv "${HOST_TMP}" "${HOST_DEST}"

  node "${SCRIPT_DIR}/backup-sqlite.mjs" --out "${BACKUP_DIR}" --retention-days "${RETENTION_DAYS}" --prune-only
  echo "{\"event\":\"backup_completed\",\"backupFile\":\"${HOST_DEST}\",\"retentionDays\":${RETENTION_DAYS}}"
  exit 0
fi

exec node "${SCRIPT_DIR}/backup-sqlite.mjs" "$@"
