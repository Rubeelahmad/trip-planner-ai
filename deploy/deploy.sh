#!/usr/bin/env bash
# Usage: deploy/deploy.sh <staging|production> [git-ref]
# Builds and starts one environment from the checked-out code, waits for /health, and rolls back to the previous
# version if the new one does not become healthy. Env files live outside git in /srv/plantotravel/env/<name>.env.
set -euo pipefail
NAME="${1:?usage: deploy.sh staging|production [git-ref]}"
REF="${2:-}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export ENV_FILE="${ENV_DIR:-/srv/plantotravel/env}/${NAME}.env"
[ -f "$ENV_FILE" ] || { echo "missing $ENV_FILE"; exit 1; }
cd "$ROOT"

# Staging and production share this checkout, so HEAD may be the OTHER environment's commit. Roll back to this environment's own last
# healthy deploy (recorded in .deployed_<name>); fall back to HEAD only on a first deploy.
if [ -s "$ROOT/.deployed_$NAME" ]; then PREVIOUS="$(cat "$ROOT/.deployed_$NAME")"; else PREVIOUS="$(git rev-parse HEAD)"; fi
if [ -n "$REF" ]; then git fetch --quiet origin && git checkout --quiet "$REF"; fi
CURRENT="$(git rev-parse HEAD)"

compose() { docker compose --env-file "$ENV_FILE" -f deploy/docker-compose.prod.yml "$@"; }
healthy() {
  local port; port="$(grep -E '^BACKEND_PORT=' "$ENV_FILE" | cut -d= -f2)"
  for _ in $(seq 1 40); do curl -fsS "http://127.0.0.1:${port}/health" >/dev/null 2>&1 && return 0; sleep 3; done
  return 1
}

echo "deploying $NAME at $CURRENT"
compose up -d --build --remove-orphans
if healthy; then
  echo "$CURRENT" > "$ROOT/.deployed_$NAME"
  docker image prune -f >/dev/null
  echo "ok: $NAME is healthy"
  exit 0
fi

echo "NEW VERSION NOT HEALTHY, last logs:"; compose logs --tail=60 backend || true
if [ "$PREVIOUS" != "$CURRENT" ]; then
  echo "rolling back to $PREVIOUS"
  git checkout --quiet "$PREVIOUS"
  compose up -d --build --remove-orphans
  healthy && echo "rolled back and healthy" || echo "ROLLBACK ALSO UNHEALTHY: look at the logs"
fi
exit 1
