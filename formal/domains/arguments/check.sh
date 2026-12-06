#!/bin/sh
set -eu
export PYTHONDONTWRITEBYTECODE=1
: "${FSL:?Set FSL to fslc 5.3.0}"
log=${1:?Supply a disposable evidence directory}; catalog_log=${2:-$log/workers.log}
base=formal/domains/arguments
suite=$(mktemp -d tests/native-workers/formal-args.XXXXXX)
trap 'rm -f "$suite/arguments.test.ts" "$suite/arguments-requests.tmp.ndjson"; rmdir "$suite"' EXIT
"$FSL" conformance --depth 1 "$base/admission.fsl" > "$log/arguments-model.json"
python3 "$base/packets.py" matrix < "$log/arguments-model.json" > "$log/arguments-classes.ndjson"
cmp "$base/classes.ndjson" "$log/arguments-classes.ndjson"
python3 "$base/packets.py" order < "$catalog_log" > "$log/arguments-order.json"
cmp "$base/property-order.ndjson" "$log/arguments-order.json"
python3 "$base/packets.py" manifest > "$log/arguments-coverage.ndjson"
cmp "$base/coverage.ndjson" "$log/arguments-coverage.ndjson"
python3 "$base/packets.py" requests > "$suite/arguments-requests.tmp.ndjson"
cp "$base/arguments.replay.ts" "$suite/arguments.test.ts"
nix develop --command vp lint --type-aware "$suite/arguments.test.ts" "$base/arguments.replay.ts"
if ! nix develop --command vp test run --project workers "$suite/arguments.test.ts" src/api/test/mcp-arg-validation.test.ts src/api/test/scopes.test.ts > "$log/arguments.log" 2>&1; then
  grep -v PROJEKTOR_ARGUMENT "$log/arguments.log" | tail -60 >&2; exit 1
fi
sed -n 's/^.*PROJEKTOR_ARGUMENT //p' "$log/arguments.log" > "$log/arguments-observed.ndjson"
python3 "$base/packets.py" compare < "$log/arguments-observed.ndjson"
python3 -c 'import json,sys; rows=list(map(json.loads,sys.stdin)); row=next(r for r in rows if r["decision"]=="Validation"); row["issues"][0]["path"]="incorrect"; [print(json.dumps(r)) for r in rows]' < "$log/arguments-observed.ndjson" > "$log/arguments-negative.ndjson"
if python3 "$base/packets.py" compare < "$log/arguments-negative.ndjson" > "$log/arguments-negative.log" 2>&1; then
  echo 'Argument oracle accepted an incorrect field path' >&2; exit 1
fi
grep -q 'Admission mismatch' "$log/arguments-negative.log"
