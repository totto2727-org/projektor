#!/bin/sh
set -eu
export PYTHONDONTWRITEBYTECODE=1
: "${FSL:?Set FSL to fslc 5.3.0}"
base=formal/domains/fields
log=${1:?Fresh evidence directory required}
"$FSL" conformance --depth 12 "$base/values.fsl" > "$log/field-vectors.json"
python3 "$base/reference.py" < "$log/field-vectors.json"
python3 "$base/packets.py" < "$log/field-vectors.json" > "$log/field-traces.ndjson"
cmp "$base/traces.ndjson" "$log/field-traces.ndjson"
suite=$(mktemp -d tests/native-workers/formal-fields.XXXXXX)
trap 'rm -f "$suite/chunks.test.ts"; rmdir "$suite"' EXIT
cp "$base/chunks.replay.ts" "$suite/chunks.test.ts"
nix develop --command vp lint --type-aware "$base/chunks.replay.ts" "$suite/chunks.test.ts"
if ! nix develop --command vp test run --project workers "$suite/chunks.test.ts" src/api/test/custom-fields.test.ts src/api/test/custom-field-access-and-mcp.test.ts > "$log/field-tests.log" 2>&1; then
  tail -80 "$log/field-tests.log" >&2; exit 1
fi
