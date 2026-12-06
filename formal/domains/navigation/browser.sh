#!/bin/sh
# Run from repository root. Host and temporary Playwright entrypoint are owned by this run.
set -eu
mkdir -p tmp/formal
log=$(mktemp -d tmp/formal/navigation-browser.XXXXXX)
runner=$(mktemp tests/e2e-alchemy/formal-navigation.XXXXXX)
fixture=$runner.e2e.ts
trap 'rm -f "$runner" "$fixture"' EXIT
cp formal/domains/navigation/cold.replay.ts "$fixture"
printf 'Browser evidence: %s\n' "$log"
nix develop --command vp lint --type-aware "$fixture" formal/domains/navigation/cold.replay.ts
if ! nix develop --command vp exec playwright test --config tests/e2e-alchemy/playwright.config.ts "$(basename "$fixture")" >"$log/playwright.log" 2>&1; then
  tail -100 "$log/playwright.log" >&2
  exit 1
fi
tail -5 "$log/playwright.log"
