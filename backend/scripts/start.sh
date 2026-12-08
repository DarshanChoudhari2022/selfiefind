#!/usr/bin/env sh
# ROLE=all (default): API + worker in one container (free hosting).
# ROLE=api / ROLE=worker: separate containers when you scale up.
set -eu
ROLE="${ROLE:-all}"
PORT="${PORT:-8000}"
WEB_CONCURRENCY="${WEB_CONCURRENCY:-2}"

api() { exec uvicorn app.main:app --host 0.0.0.0 --port "$PORT" --workers "$WEB_CONCURRENCY" --proxy-headers --forwarded-allow-ips='*'; }

case "$ROLE" in
  api) api ;;
  worker) exec python -m app.worker ;;
  all)
    python -c "from app.db import migrate; migrate()"
    python -m app.worker &
    WORKER_PID=$!
    trap 'kill -TERM $WORKER_PID 2>/dev/null' TERM INT
    uvicorn app.main:app --host 0.0.0.0 --port "$PORT" --workers "$WEB_CONCURRENCY" --proxy-headers --forwarded-allow-ips='*' &
    API_PID=$!
    # if either process dies, exit so the platform restarts the container
    while kill -0 $WORKER_PID 2>/dev/null && kill -0 $API_PID 2>/dev/null; do sleep 5; done
    kill -TERM $WORKER_PID $API_PID 2>/dev/null || true
    exit 1 ;;
  *) echo "unknown ROLE $ROLE" >&2; exit 2 ;;
esac
