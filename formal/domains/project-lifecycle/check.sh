#!/bin/sh
set -eu
export PYTHONDONTWRITEBYTECODE=1
: "${FSL:?Set FSL to a trusted fslc 5.3.0 executable}"
test "$("$FSL" --version)" = 'fslc 5.3.0'

base=formal/domains/project-lifecycle
log=${1:-$(mktemp -d tmp/formal/proj.XXXXXX)}
mkdir -p "$log"

if command -v vp >/dev/null 2>&1; then
  run_vp() { vp "$@"; }
else
  run_vp() { nix develop --command vp "$@"; }
fi

# 1. FSL format, static check, strict-names lint, and bmc/induction/explicit proofs
model="$base/projects.fsl"
"$FSL" fmt --check "$model"
"$FSL" check "$model"
"$FSL" lint --strict-names "$model"
for engine in bmc induction explicit; do
  depth=8
  if test "$engine" = explicit; then depth=40; fi
  result="$log/proj-$engine.json"
  "$FSL" verify --engine "$engine" --depth "$depth" --vacuity error --strict-tags --deadlock error --no-cache "$model" >"$result"
  if test "$engine" = explicit; then
    python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); sys.exit(0 if (d["result"],d["completeness"]) == ("proved","unbounded") else "Explicit exploration did not close")' "$result"
  fi
done

# 2. Regenerate conformance oracle and verify zero drift
"$FSL" conformance --depth 4 "$model" >"$log/proj-conformance.json"
python3 "$base/oracle.py" generate <"$log/proj-conformance.json" >"$log/proj-traces.ndjson"
cmp "$base/traces.ndjson" "$log/proj-traces.ndjson"

# 3. Scoped format & type-aware lint + 3-Worker and Effect-UI Web runtime conformance replay
run_vp fmt --check "$base"/*.ts "$base/evidence-patch.json"
suite=$(mktemp -d tests/native-workers/formal-proj.XXXXXX)
websuite=$(mktemp -d src/web/effect-ui/formal-proj.XXXXXX)
trap 'rm -f "$suite/replay-helpers.ts" "$suite/projects.test.ts" "$websuite/web-pages.test.ts"; rmdir "$suite" "$websuite"' EXIT
cp "$base/replay-helpers.ts" "$suite/replay-helpers.ts"
cp "$base/projects.replay.ts" "$suite/projects.test.ts"
cp "$base/web-pages.replay.ts" "$websuite/web-pages.test.ts"
run_vp lint --type-aware "$base"/*.ts "$suite"/*.ts "$websuite"/*.ts

if ! run_vp test run --project workers "$suite/projects.test.ts" >"$log/proj-workers.log" 2>&1; then
  grep -v PROJEKTOR_PROJ "$log/proj-workers.log" | tail -80 >&2
  exit 1
fi
if ! run_vp test run "$websuite/web-pages.test.ts" >"$log/proj-web.log" 2>&1; then
  tail -80 "$log/proj-web.log" >&2
  exit 1
fi

sed -n 's/^.*PROJEKTOR_PROJ //p' "$log/proj-workers.log" >"$log/proj-observed.ndjson"
python3 "$base/oracle.py" compare --expected "$base/traces.ndjson" <"$log/proj-observed.ndjson"

# 4. Oracle-level negative controls: duplicate project key (409->201), cross-workspace access (404->200), admin delete (403->200)
python3 -c '
import json, subprocess, sys
rows = [json.loads(line) for line in open(sys.argv[1])]
for label, scenario, step, forged in [
    ("duplicate-project-key", "project-crud-and-visibility", 2, "Created"),
    ("cross-workspace-access", "project-crud-and-visibility", 4, "Visible"),
    ("unauthorized-admin-delete", "archive-update-and-owner-delete", 9, "Accepted"),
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
    if res.returncode == 0 or "ProjectLifecycle trace mismatch" not in res.stderr:
        raise SystemExit(f"Negative control failed to catch {label} regression")
print("ProjectLifecycle negative controls caught duplicate-project-key, cross-workspace-access, and unauthorized-admin-delete regressions.")
' "$log/proj-observed.ndjson" "$base/oracle.py" "$base/traces.ndjson"
