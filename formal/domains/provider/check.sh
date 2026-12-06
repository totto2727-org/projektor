#!/bin/sh
set -eu
log=${1:?New evidence directory required}; base=formal/domains/provider
suite=$(mktemp -d tests/native-workers/formal-provider.XXXXXX)
trap 'rm -f "$suite/access.test.ts" "$suite/provider-requests.tmp.ndjson"; rmdir "$suite"' EXIT
"$FSL" conformance --depth 13 "$base/keys.fsl" >"$log/provider-vectors.json"
python3 "$base/reference.py" "$log/provider-vectors.json"
python3 formal/traces.py <"$log/provider-vectors.json" | python3 "$base/project.py" >"$log/provider-traces.ndjson"
cmp "$base/traces.ndjson" "$log/provider-traces.ndjson"
python3 formal/replay.py requests --vectors "$base/traces.ndjson" >"$suite/provider-requests.tmp.ndjson"
cp "$base/access.replay.ts" "$suite/access.test.ts"
nix develop --command vp lint --type-aware "$base/access.replay.ts" "$suite/access.test.ts"
if ! nix develop --command vp test run --project workers "$suite/access.test.ts" src/api/test/auth-access-cache.test.ts >"$log/provider-tests.log" 2>&1; then tail -65 "$log/provider-tests.log" >&2; exit 1; fi
sed -n 's/^.*PROJEKTOR_PROVIDER //p' "$log/provider-tests.log" >"$log/provider-observed.ndjson"
python3 formal/replay.py compare --vectors "$base/traces.ndjson" <"$log/provider-observed.ndjson"
python3 -c 'import json,sys; rows=[json.loads(line) for line in sys.stdin]; bad=next(r for r in rows if r["actual"]["result"]=="Unavailable"); bad["actual"]["result"]="Unconfirmed"; [print(json.dumps(r)) for r in rows]' <"$log/provider-observed.ndjson" >"$log/provider-negative.ndjson"
if python3 formal/replay.py compare --vectors "$base/traces.ndjson" <"$log/provider-negative.ndjson" >"$log/provider-negative.log" 2>&1; then echo 'Failed to distinguish provider outage from credential rejection' >&2; exit 1; fi
grep -q 'expected' "$log/provider-negative.log"
sh "$base/clock.sh" "$log"
