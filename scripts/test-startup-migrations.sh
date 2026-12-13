#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
output="$(pwd)/artifacts/startup-migrations"
mkdir -p "$output"
project="canary-migrations-$(date +%s)-$$"
compose=(docker compose --env-file /dev/null -p "$project" -f docker-compose.migration-test.yml)
cleanup() {
  status=$?
  trap - EXIT
  "${compose[@]}" logs --no-color > "$output/services.log" 2>&1 || true
  "${compose[@]}" down --volumes --remove-orphans > "$output/cleanup.log" 2>&1 || true
  exit "$status"
}
trap cleanup EXIT
"${compose[@]}" build tests > "$output/build.log" 2>&1
"${compose[@]}" run --rm -T tests
