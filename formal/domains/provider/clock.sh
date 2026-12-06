#!/bin/sh
set -eu
log=${1:?Fresh evidence directory required}
base=formal/domains/provider
suite=$(mktemp -d src/api/test-node/formal-clock.XXXXXX)
trap 'rm -f "$suite/clock.test.ts"; rmdir "$suite"' EXIT
cp "$base/clock.replay.ts" "$suite/clock.test.ts"
nix develop --command vp lint --type-aware "$base/clock.replay.ts" "$suite/clock.test.ts"
if ! nix develop --command vp test run --project node "$suite/clock.test.ts" src/services/tests/authentication.test.ts >"$log/provider-clock.log" 2>&1; then tail -60 "$log/provider-clock.log" >&2; exit 1; fi
