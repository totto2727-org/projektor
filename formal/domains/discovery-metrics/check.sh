#!/bin/sh
set -eu
export PYTHONDONTWRITEBYTECODE=1
: "${FSL:?Set FSL to a trusted fslc 5.3.0 executable}"
test "$("$FSL" --version)" = 'fslc 5.3.0'

base=formal/domains/discovery-metrics
log=${1:-$(mktemp -d tmp/formal/disc.XXXXXX)}
mkdir -p "$log"

if command -v vp >/dev/null 2>&1; then
  run_vp() { vp "$@"; }
else
  run_vp() { nix develop --command vp "$@"; }
fi

# 1. FSL format, static check, strict-names lint, and bmc/induction/explicit proofs
model="$base/discovery.fsl"
"$FSL" fmt --check "$model"
"$FSL" check "$model"
"$FSL" lint --strict-names "$model"
for engine in bmc induction explicit; do
  depth=8
  if test "$engine" = explicit; then depth=40; fi
  result="$log/disc-$engine.json"
  "$FSL" verify --engine "$engine" --depth "$depth" --vacuity error --strict-tags --deadlock error --no-cache "$model" >"$result"
  if test "$engine" = explicit; then
    python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); sys.exit(0 if (d["result"],d["completeness"]) == ("proved","unbounded") else "Explicit exploration did not close")' "$result"
  fi
done

# 2. Regenerate conformance oracle and verify zero drift
"$FSL" conformance --depth 5 "$model" >"$log/disc-conformance.json"
python3 "$base/oracle.py" generate <"$log/disc-conformance.json" >"$log/disc-traces.ndjson"
cmp "$base/traces.ndjson" "$log/disc-traces.ndjson"

# 3. Scoped format & type-aware lint + 3-Worker and Node runtime conformance replay
run_vp fmt --check "$base"/*.ts
suite=$(mktemp -d tests/native-workers/formal-disc.XXXXXX)
nodesuite=$(mktemp -d src/api/test-node/formal-disc.XXXXXX)
trap 'rm -f "$suite/replay-helpers.ts" "$suite/discovery.test.ts" "$nodesuite/web-surfaces.test.ts"; rmdir "$suite" "$nodesuite"' EXIT
cp "$base/replay-helpers.ts" "$suite/replay-helpers.ts"
cp "$base/discovery.replay.ts" "$suite/discovery.test.ts"
cp "$base/web-surfaces.replay.ts" "$nodesuite/web-surfaces.test.ts"
run_vp lint --type-aware "$base"/*.ts "$suite"/*.ts "$nodesuite"/*.ts

if ! run_vp test run --project workers "$suite/discovery.test.ts" >"$log/disc-workers.log" 2>&1; then
  grep -v PROJEKTOR_DISC "$log/disc-workers.log" | tail -80 >&2
  exit 1
fi
if ! run_vp test run --project node "$nodesuite/web-surfaces.test.ts" >"$log/disc-node.log" 2>&1; then
  tail -80 "$log/disc-node.log" >&2
  exit 1
fi

sed -n 's/^.*PROJEKTOR_DISC //p' "$log/disc-workers.log" >"$log/disc-observed.ndjson"
python3 "$base/oracle.py" compare --expected "$base/traces.ndjson" <"$log/disc-observed.ndjson"

# 4. Oracle-level negative controls: invalid DCR redirect URI (400->201) and unknown playbook recipe (404->200) must fail
python3 -c '
import json, subprocess, sys
rows = [json.loads(line) for line in open(sys.argv[1])]
for label, scenario, step, forged in [
    ("invalid-dcr-redirect-uri", "oauth-discovery-and-dcr", 4, "Created"),
    ("unknown-playbook-recipe", "playbook-compose-and-metrics", 1, "Composed"),
]:
    corrupted = [dict(r) for r in rows]
    target = next(r for r in corrupted if r["scenario"] == scenario and r["step"] == step)
    target["outcome"] = forged
    res = subprocess.run(
        [sys.executable, sys.argv[2], "compare", "--expected", sys.argv[3]],
        input="\n".join(json.dumps(r) for r in corrupted),
        text=True,
        capture_output=True,
    )
    if res.returncode == 0 or "DiscoveryMetrics trace mismatch" not in res.stderr:
        raise SystemExit(f"Negative control failed to catch {label} regression")
print("DiscoveryMetrics negative controls caught invalid-dcr-redirect-uri and unknown-playbook-recipe regressions.")
' "$log/disc-observed.ndjson" "$base/oracle.py" "$base/traces.ndjson"
