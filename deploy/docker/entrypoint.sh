#!/bin/sh
set -eu
umask 077
cd /opt/kaka/cloud-api
case "${1:-serve}" in
  serve)
    # Running API never consumes one-time provisioning credentials.
    if [ -n "${KAKA_BOOTSTRAP_ADMIN_PHONE:-}${KAKA_BOOTSTRAP_ADMIN_PASSWORD:-}${KAKA_DOCKER_BOOTSTRAP_CONFIRM:-}" ]; then
      echo "Refusing bootstrap credentials in the long-running API; use the separate bootstrap service." >&2
      exit 1
    fi
    node scripts/production-check.mjs
    exec node src/server.js
    ;;
  bootstrap)
    exec node /opt/kaka/deploy/docker/bootstrap.mjs
    ;;
  preflight)
    exec node scripts/production-check.mjs
    ;;
  backup)
    shift
    exec node scripts/backup.mjs "$@"
    ;;
  maintenance)
    shift
    exec node scripts/maintenance.mjs "$@"
    ;;
  help)
    echo "Manual operations: backup create|verify|restore; maintenance tick|backup-cycle"
    ;;
  *)
    echo "Supported commands: serve, bootstrap, preflight, backup, maintenance" >&2
    exit 2
    ;;
esac
