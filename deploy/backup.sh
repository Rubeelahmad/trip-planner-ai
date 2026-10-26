#!/usr/bin/env bash
# Usage: deploy/backup.sh <staging|production>   (run daily from cron). Keeps 14 days in /srv/backups.
set -euo pipefail
NAME="${1:?usage: backup.sh staging|production}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export ENV_FILE="${ENV_DIR:-/srv/plantotravel/env}/${NAME}.env"
set -a; . "$ENV_FILE"; set +a
mkdir -p /srv/backups
OUT="/srv/backups/${NAME}-$(date +%F-%H%M).sql.gz"
cd "$ROOT"
docker compose --env-file "$ENV_FILE" -f deploy/docker-compose.prod.yml exec -T db pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB" | gzip > "$OUT"
[ -s "$OUT" ] || { echo "empty backup"; rm -f "$OUT"; exit 1; }
find /srv/backups -name "${NAME}-*.sql.gz" -mtime +14 -delete
echo "saved $OUT"
