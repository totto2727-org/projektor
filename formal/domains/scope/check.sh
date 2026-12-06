#!/bin/sh
set -eu
export PYTHONDONTWRITEBYTECODE=1
: "${FSL:?Set FSL to fslc 5.3.0}"
base=formal/domains/scope
log=${1:?Supply a fresh disposable evidence directory}
suite=$(mktemp -d tests/native-workers/formal-scope.XXXXXX)
trap 'rm -f "$suite/scope.test.ts" "$suite/scope-fixture.tmp.sql" "$suite/scope-requests.tmp.ndjson"; rmdir "$suite"' EXIT
"$FSL" conformance --depth 2 "$base/selection.fsl" > "$log/scope-vectors.json"
python3 "$base/packets.py" generate < "$log/scope-vectors.json" > "$log/scope-cases.ndjson"
python3 "$base/packets.py" requests --vectors "$log/scope-cases.ndjson" > "$suite/scope-requests.tmp.ndjson"
cp "$base/setup.sql" "$suite/scope-fixture.tmp.sql"
cp "$base/scope.replay.ts" "$suite/scope.test.ts"
nix develop --command vp lint --type-aware "$base/scope.replay.ts" "$suite/scope.test.ts"
if ! nix develop --command vp test run --project workers "$suite/scope.test.ts" > "$log/scope.log" 2>&1; then
  grep -v PROJEKTOR_SCOPE "$log/scope.log" | tail -75 >&2; exit 1
fi
sed -n 's/^.*PROJEKTOR_SCOPE //p' "$log/scope.log" | python3 formal/domains/library/native.py > "$log/scope-observed.ndjson"
python3 "$base/packets.py" compare --vectors "$log/scope-cases.ndjson" < "$log/scope-observed.ndjson"
# Keep selection intact but remove other visible workspaces from a scoped project's catalog.
python3 -c 'import json,sys; rows=list(map(json.loads,sys.stdin)); catalog=next(r["body"]["projects"] for r in rows if r["status"]==200 and r["body"]["selection"]["kind"]=="project" and len(r["body"]["projects"])>1); catalog.pop(); [print(json.dumps(r)) for r in rows]' < "$log/scope-observed.ndjson" > "$log/scope-negative.ndjson"
if python3 "$base/packets.py" compare --vectors "$log/scope-cases.ndjson" < "$log/scope-negative.ndjson" > "$log/scope-negative.log" 2>&1; then
  echo 'Scope check accepted a missing catalog project' >&2; exit 1
fi
grep -q 'Scope mismatch' "$log/scope-negative.log"
