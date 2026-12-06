#!/bin/sh
set -eu
: "${FSL:?Set FSL to fslc 5.3.0}"
base=formal/domains/taxonomy
log=${1:?Fresh evidence directory required}
"$FSL" conformance --depth 12 "$base/catalogs.fsl" > "$log/taxonomy-vectors.json"
python3 "$base/reference.py" < "$log/taxonomy-vectors.json"
python3 "$base/packets.py" < "$log/taxonomy-vectors.json" > "$log/taxonomy-traces.ndjson"
cmp "$base/traces.ndjson" "$log/taxonomy-traces.ndjson"
suite=$(mktemp -d tests/native-workers/formal-taxonomy.XXXXXX)
trap 'rm -f "$suite/taxonomy.test.ts"; rmdir "$suite"' EXIT
cp "$base/faults.replay.ts" "$suite/taxonomy.test.ts"
nix develop --command vp lint --type-aware "$base/faults.replay.ts" "$suite/taxonomy.test.ts"
if ! nix develop --command vp test run "$suite/taxonomy.test.ts" src/api/test/task-statuses.test.ts src/api/test/task-types.test.ts src/services/tests/review-targets.test.ts > "$log/taxonomy-tests.log" 2>&1; then
  tail -80 "$log/taxonomy-tests.log" >&2; exit 1
fi
