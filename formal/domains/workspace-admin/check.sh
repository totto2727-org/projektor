#!/bin/sh
set -eu
export PYTHONDONTWRITEBYTECODE=1
: "${FSL:?Set FSL to a trusted fslc 5.3.0 executable}"
test "$("$FSL" --version)" = 'fslc 5.3.0'

base=formal/domains/workspace-admin
log=${1:-$(mktemp -d tmp/formal/wsadmin.XXXXXX)}
mkdir -p "$log"

if command -v vp >/dev/null 2>&1; then
  run_vp() { vp "$@"; }
else
  run_vp() { nix develop --command vp "$@"; }
fi

# 1. FSL format, static check, strict-names lint, and bmc/induction/explicit proofs
model="$base/admin.fsl"
"$FSL" fmt --check "$model"
"$FSL" check "$model"
"$FSL" lint --strict-names "$model"
for engine in bmc induction explicit; do
  depth=8
  if test "$engine" = explicit; then depth=40; fi
  result="$log/wsadmin-$engine.json"
  "$FSL" verify --engine "$engine" --depth "$depth" --vacuity error --strict-tags --deadlock error --no-cache "$model" >"$result"
  if test "$engine" = explicit; then
    python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); sys.exit(0 if (d["result"],d["completeness"]) == ("proved","unbounded") else "Explicit exploration did not close")' "$result"
  fi
done

# 2. Regenerate conformance oracle and verify zero drift
"$FSL" conformance --depth 6 "$model" >"$log/wsadmin-conformance.json"
python3 "$base/oracle.py" generate <"$log/wsadmin-conformance.json" >"$log/wsadmin-traces.ndjson"
cmp "$base/traces.ndjson" "$log/wsadmin-traces.ndjson"

# 3. Scoped format & type-aware lint + 3-Worker native runtime conformance replay
run_vp fmt --check "$base"/*.ts
suite=$(mktemp -d tests/native-workers/formal-wsadmin.XXXXXX)
trap 'rm -f "$suite/replay-helpers.ts" "$suite/admin.test.ts" "$suite/surfaces.test.ts"; rmdir "$suite"' EXIT
cp "$base/replay-helpers.ts" "$suite/replay-helpers.ts"
cp "$base/admin.replay.ts" "$suite/admin.test.ts"
cp "$base/surfaces.replay.ts" "$suite/surfaces.test.ts"
run_vp lint --type-aware "$base"/*.ts "$suite"/*.ts

if ! run_vp test run --project workers "$suite/admin.test.ts" "$suite/surfaces.test.ts" >"$log/wsadmin-workers.log" 2>&1; then
  grep -v PROJEKTOR_WSADMIN "$log/wsadmin-workers.log" | tail -80 >&2
  exit 1
fi

sed -n 's/^.*PROJEKTOR_WSADMIN //p' "$log/wsadmin-workers.log" >"$log/wsadmin-observed.ndjson"
python3 "$base/oracle.py" compare --expected "$base/traces.ndjson" <"$log/wsadmin-observed.ndjson"

# 4. Oracle-level negative controls: revoked token (401->200) and removed member (403->200) must fail
python3 -c '
import json, subprocess, sys
rows = [json.loads(line) for line in open(sys.argv[1])]
for label, scenario, step in [
    ("revoked-token", "token-lifecycle-and-revocation", 9),
    ("removed-member", "removed-member-token-boundary", 4),
]:
    corrupted = [dict(r) for r in rows]
    target = next(r for r in corrupted if r["scenario"] == scenario and r["step"] == step)
    target["outcome"] = "TokenUsed"
    res = subprocess.run(
        [sys.executable, sys.argv[2], "compare", "--expected", sys.argv[3]],
        input="\n".join(json.dumps(r) for r in corrupted),
        text=True,
        capture_output=True,
    )
    if res.returncode == 0 or "WorkspaceAdmin trace mismatch" not in res.stderr:
        raise SystemExit(f"Negative control failed to catch {label} regression")
print("WorkspaceAdmin negative controls caught revoked-token and removed-member regressions.")
' "$log/wsadmin-observed.ndjson" "$base/oracle.py" "$base/traces.ndjson"
