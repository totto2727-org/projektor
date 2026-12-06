#!/bin/sh
set -eu
export PYTHONDONTWRITEBYTECODE=1
export CI=1

base=formal/domains/planning-and-links
FSL="${FSL:-$HOME/.cache/fsl/releases/v5.3-b08e3716/bin/fslc}"
test "$("$FSL" --version)" = 'fslc 5.3.0'

if [ "${1:-}" != "" ]; then
  log="$1"
else
  mkdir -p tmp/formal
  log=$(mktemp -d tmp/formal/planning-and-links.XXXXXX)
fi

if command -v vp >/dev/null 2>&1; then
  run_vp() { vp "$@"; }
else
  run_vp() { nix develop --command vp "$@"; }
fi

# 1. Formal verification of both planning-and-links FSL specs
for model in "$base/sprints.fsl" "$base/artifacts.fsl"; do
  "$FSL" fmt --check "$model" >/dev/null
  "$FSL" check "$model" >/dev/null
  "$FSL" lint --strict-names "$model" >/dev/null
  for engine in bmc induction explicit; do
    depth=8
    if [ "$engine" = explicit ]; then depth=40; fi
    result="$log/planning-and-links-$(basename "$model" .fsl)-$engine.json"
    "$FSL" verify --engine "$engine" --depth "$depth" --vacuity error --strict-tags --deadlock error --no-cache "$model" >"$result"
    if [ "$engine" = explicit ]; then
      python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); sys.exit(0 if (d["result"],d["completeness"]) == ("proved","unbounded") else "Explicit exploration did not close")' "$result"
    fi
  done
done

# 2. Conformance model generation
"$FSL" conformance --depth 8 "$base/sprints.fsl" >"$log/sprints-model.tmp.json"
"$FSL" conformance --depth 10 "$base/artifacts.fsl" >"$log/artifacts-model.tmp.json"

# 3. Scoped formatting and typed lint on all domain TypeScript files
run_vp fmt --check "$base"/*.ts
run_vp lint --type-aware "$base"/*.ts

# 4. Real runtime conformance replay (3-Worker REST/Core API + Effect-UI Web/core-web)
worker_suite=$(mktemp -d tests/native-workers/formal-planning-links.XXXXXX)
web_suite=$(mktemp -d src/web/effect-ui/planning/formal-planning-links.XXXXXX)
trap 'rm -f "$worker_suite"/*.ts "$web_suite"/*.ts; rmdir "$worker_suite" "$web_suite" 2>/dev/null || true' EXIT

cp "$base/replay-helpers.ts" "$worker_suite/replay-helpers.ts"
cp "$base/sprints.replay.ts" "$worker_suite/sprints.test.ts"
cp "$base/artifacts.replay.ts" "$worker_suite/artifacts.test.ts"
cp "$base/web.replay.ts" "$web_suite/web.test.ts"

if ! run_vp test run --project workers "$worker_suite/sprints.test.ts" "$worker_suite/artifacts.test.ts" >"$log/planning-links-workers.log" 2>&1; then
  tail -80 "$log/planning-links-workers.log" >&2
  exit 1
fi

if ! run_vp test run --project web "$web_suite/web.test.ts" >"$log/planning-links-web.log" 2>&1; then
  tail -80 "$log/planning-links-web.log" >&2
  exit 1
fi

# 5. Oracle conformance check on observed runtime traces
{
  sed -n 's/^.*PLANNING_LINKS_OBSERVED //p' "$log/planning-links-workers.log"
  sed -n 's/^.*PLANNING_LINKS_OBSERVED //p' "$log/planning-links-web.log"
} >"$log/planning-links-observed.ndjson"

python3 "$base/oracle.py" compare --models-dir "$log" <"$log/planning-links-observed.ndjson"

# 6. Negative controls: double-complete sprint, revoked share logo access, and cross-project link rejection
python3 - "$base/oracle.py" "$log" "$log/planning-links-observed.ndjson" <<'PY'
import copy, json, subprocess, sys

oracle, models_dir, observed_path = sys.argv[1], sys.argv[2], sys.argv[3]
rows = [json.loads(line) for line in open(observed_path) if line.strip()]

controls = [
    (
        "double-complete-sprint",
        lambda r: r["spec"] == "SprintLifecycle" and r["observed"].get("outcome") == "AlreadyCompleted",
        lambda r: r["observed"].__setitem__("outcome", "Accepted"),
    ),
    (
        "revoked-share-logo-access",
        lambda r: r["spec"] == "PlanningArtifacts"
        and r["action"]["name"] == "readShareLogo"
        and r["observed"].get("shareState") == "RevokedShare",
        lambda r: r["observed"].__setitem__("outcome", "Accepted"),
    ),
    (
        "cross-project-link-rejection",
        lambda r: r["spec"] == "PlanningArtifacts"
        and r["action"]["name"] == "createLink"
        and r["action"]["params"].get("sameProject") is False,
        lambda r: r["observed"].__setitem__("outcome", "Accepted"),
    ),
]

for name, pred, mutate in controls:
    mutated = copy.deepcopy(rows)
    target = next((r for r in mutated if pred(r)), None)
    if target is None:
        raise SystemExit(f"Negative control {name}: no matching observed row found")
    mutate(target)
    proc = subprocess.run(
        [sys.executable, oracle, "compare", "--models-dir", models_dir],
        input="\n".join(json.dumps(r) for r in mutated),
        text=True,
        capture_output=True,
    )
    if proc.returncode == 0 or "Planning-and-links oracle mismatch" not in proc.stderr:
        raise SystemExit(f"Negative control {name} was not rejected by oracle: {proc.stderr}")
    print(f"Negative control passed ({name}): rejected as expected")
PY

printf '%s\n' 'planning-and-links FSL verification, runtime replay (REST/Core+Web), and negative controls passed.'
