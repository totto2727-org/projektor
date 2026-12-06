#!/bin/sh
set -eu
export PYTHONDONTWRITEBYTECODE=1
: "${FSL:?Set FSL to fslc 5.3.0}"
base=formal/domains/realtime
log=${1:?Fresh evidence directory required}
"$FSL" conformance --depth 12 "$base/notifications.fsl" > "$log/hub-vectors.json"
python3 "$base/reference.py" verify < "$log/hub-vectors.json"
python3 formal/traces.py < "$log/hub-vectors.json" > "$log/hub-traces.ndjson"
cmp "$base/traces.ndjson" "$log/hub-traces.ndjson"
suite=$(mktemp -d tests/native-workers/formal-hub.XXXXXX)
trap 'rm -f "$suite/socket.test.ts" "$suite/hub-requests.tmp.ndjson"; rmdir "$suite"' EXIT
python3 formal/replay.py requests --vectors "$base/traces.ndjson" > "$suite/hub-requests.tmp.ndjson"
python3 "$base/reference.py" replay < "$suite/hub-requests.tmp.ndjson" > "$log/hub-reference.ndjson"
python3 formal/replay.py compare --vectors "$base/traces.ndjson" < "$log/hub-reference.ndjson"
cp "$base/socket.replay.ts" "$suite/socket.test.ts"
nix develop --command vp lint --type-aware "$base/socket.replay.ts" "$suite/socket.test.ts"
if ! nix develop --command vp test run --project workers "$suite/socket.test.ts" src/api/test/realtime.test.ts > "$log/hub-native.log" 2>&1; then
  grep -v PROJEKTOR_REALTIME "$log/hub-native.log" | tail -75 >&2; exit 1
fi
sed -n 's/^.*PROJEKTOR_REALTIME //p' "$log/hub-native.log" > "$log/hub-observed.ndjson"
python3 formal/replay.py compare --vectors "$base/traces.ndjson" < "$log/hub-observed.ndjson"
python3 -c 'import json,sys; rows=list(map(json.loads,sys.stdin)); failed=next(r for r in rows if r["action"]["params"].get("transportOK") is False); failed["actual"]["saved"]-=1; [print(json.dumps(r)) for r in rows]' < "$log/hub-observed.ndjson" > "$log/hub-negative.ndjson"
if python3 formal/replay.py compare --vectors "$base/traces.ndjson" < "$log/hub-negative.ndjson" > "$log/hub-negative.log" 2>&1; then
  echo 'Realtime oracle accepted rollback on missed notification' >&2; exit 1
fi
grep -q 'expected' "$log/hub-negative.log"
