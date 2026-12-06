#!/usr/bin/env bash
# Full check from scratch: clean volumes -> tests -> stack -> random event stream verified via the API.
set -euo pipefail
cd "$(dirname "$0")/.."

docker compose --profile test --profile tools down -v --remove-orphans
docker compose --profile test run --build --rm tests
docker compose up -d --build --wait
docker compose --profile tools run --build --rm producer random \
  --bets 3000 --players 200 --rollback-rate 0.08 --duplicate-rate 0.05 --shuffle \
  --verify-url http://app:3000
echo "SMOKE OK"
