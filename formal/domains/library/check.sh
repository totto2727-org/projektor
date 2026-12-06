#!/bin/sh
set -eu
export PYTHONDONTWRITEBYTECODE=1
: "${FSL:?Set FSL to fslc 5.3.0}"
log=${1:?Supply an evidence directory under tmp/}
lib=formal/domains/library
suite=$(mktemp -d tests/native-workers/formal-library.XXXXXX)
node_suite=$(mktemp -d src/api/test-node/formal-library.XXXXXX)
trap 'rm -f "$node_suite/digest.test.ts"; rmdir "$node_suite"; rm -f "$suite/library.test.ts" "$suite/library-requests.tmp.ndjson"; rmdir "$suite"' EXIT
"$FSL" conformance --depth 2 "$lib/reads.fsl" > "$log/library.json"
python3 "$lib/packets.py" generate < "$log/library.json" > "$log/library-cases.ndjson"
cmp "$lib/cases.ndjson" "$log/library-cases.ndjson"
python3 "$lib/packets.py" requests --port core > "$suite/library-requests.tmp.ndjson"
cp "$lib/private.replay.ts" "$suite/library.test.ts"
cp "$lib/digest.replay.ts" "$node_suite/digest.test.ts"
nix develop --command vp lint --type-aware "$lib"/*.ts "$suite/library.test.ts" "$node_suite/digest.test.ts"
nix develop --command vp test run --project node "$node_suite/digest.test.ts" > "$log/library-digest.log" 2>&1 || { tail -65 "$log/library-digest.log" >&2; exit 1; }
if ! nix develop --command vp test run --project workers "$suite/library.test.ts" src/api/test/workflow.test.ts src/api/test/playbooks.test.ts > "$log/library.log" 2>&1; then
  grep -v PROJEKTOR_LIBRARY "$log/library.log" | tail -80 >&2; exit 1
fi
sed -n 's/^.*PROJEKTOR_LIBRARY //p' "$log/library.log" | python3 "$lib/native.py" > "$log/library-core.ndjson"
python3 "$lib/packets.py" compare --port core < "$log/library-core.ndjson"
python3 -c 'import sys,json; rows=list(map(json.loads,sys.stdin)); rows[0]["body"].reverse(); [print(json.dumps(r)) for r in rows]' < "$log/library-core.ndjson" > "$log/library-negative.ndjson"
if python3 "$lib/packets.py" compare --port core < "$log/library-negative.ndjson" > "$log/library-negative.log" 2>&1; then
  echo 'Reference accepted inverted catalog order' >&2; exit 1
fi
grep -q 'Case 0' "$log/library-negative.log"
