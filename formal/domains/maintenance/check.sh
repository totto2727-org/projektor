#!/bin/sh
set -eu
export PYTHONDONTWRITEBYTECODE=1
: "${FSL:?Set FSL to fslc 5.3.0}"
base=formal/domains/maintenance
log=${1:?Supply a fresh disposable evidence directory}
python3 "$base/retention.py" check
suite=$(mktemp -d tests/native-workers/formal-cron.XXXXXX)
trap 'rm -f "$suite/maintenance.test.ts" "$suite/maintenance-setup.tmp.sql" "$suite/maintenance-sample.tmp.sql" "$suite/maintenance-requests.tmp.ndjson"; rmdir "$suite"' EXIT
"$FSL" conformance --depth 7 "$base/daily.fsl" > "$log/maintenance-vectors.json"
python3 "$base/packets.py" generate < "$log/maintenance-vectors.json" > "$log/maintenance-days.ndjson"
cmp "$base/days.ndjson" "$log/maintenance-days.ndjson"
python3 "$base/packets.py" requests > "$suite/maintenance-requests.tmp.ndjson"
cp "$base/setup.sql" "$suite/maintenance-setup.tmp.sql"
cp "$base/sample.sql" "$suite/maintenance-sample.tmp.sql"
cp "$base/cron.replay.ts" "$suite/maintenance.test.ts"
nix develop --command vp lint --type-aware "$base/cron.replay.ts" "$suite/maintenance.test.ts"
if ! nix develop --command vp test run --project workers "$suite/maintenance.test.ts" src/api/test/scheduled.test.ts src/api/test/oauth-purge.test.ts > "$log/cron.log" 2>&1; then
  grep -v PROJEKTOR_CRON "$log/cron.log" | tail -75 >&2; exit 1
fi
sed -n 's/^.*PROJEKTOR_CRON //p' "$log/cron.log" > "$log/maintenance-observed.ndjson"
python3 "$base/packets.py" compare < "$log/maintenance-observed.ndjson"
python3 -c 'import json,sys; rows=list(map(json.loads,sys.stdin)); rows[2]["oldActivity"]-=1; [print(json.dumps(r)) for r in rows]' < "$log/maintenance-observed.ndjson" > "$log/maintenance-negative.ndjson"
if python3 "$base/packets.py" compare < "$log/maintenance-negative.ndjson" > "$log/maintenance-negative.log" 2>&1; then
  echo 'Chronology check accepted lost retained activity after a failed delete' >&2; exit 1
fi
grep -q 'Maintenance mismatch' "$log/maintenance-negative.log"
