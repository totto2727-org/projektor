#!/bin/sh
set -eu
export PYTHONDONTWRITEBYTECODE=1
export CI=1

base=formal/domains/feedback-portal
FSL="${FSL:-$HOME/.cache/fsl/releases/v5.3-b08e3716/bin/fslc}"
test "$("$FSL" --version)" = 'fslc 5.3.0'

if [ "${1:-}" != "" ]; then
  log="$1"
else
  mkdir -p tmp/formal
  log=$(mktemp -d tmp/formal/feedback-portal.XXXXXX)
fi

if command -v vp >/dev/null 2>&1; then
  run_vp() { vp "$@"; }
else
  run_vp() { nix develop --command vp "$@"; }
fi

# 1. Formal verification of both feedback-portal FSL specs
for model in "$base/source.fsl" "$base/triage.fsl"; do
  "$FSL" fmt --check "$model" >/dev/null
  "$FSL" check "$model" >/dev/null
  "$FSL" lint --strict-names "$model" >/dev/null
  for engine in bmc induction explicit; do
    depth=8
    if [ "$engine" = explicit ]; then depth=40; fi
    result="$log/feedback-portal-$(basename "$model" .fsl)-$engine.json"
    "$FSL" verify --engine "$engine" --depth "$depth" --vacuity error --strict-tags --deadlock error --no-cache "$model" >"$result"
    if [ "$engine" = explicit ]; then
      python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); sys.exit(0 if (d["result"],d["completeness"]) == ("proved","unbounded") else "Explicit exploration did not close")' "$result"
    fi
  done
done

# 2. Conformance model generation
"$FSL" conformance --depth 10 "$base/source.fsl" >"$log/source-model.tmp.json"
"$FSL" conformance --depth 8 "$base/triage.fsl" >"$log/triage-model.tmp.json"

# 3. Scoped formatting and typed lint on all domain TypeScript files
run_vp fmt --check "$base"/*.ts
run_vp lint --type-aware "$base"/*.ts

# 4. Real runtime conformance replay (native D1 + 3-Worker public CORS/POST + REST/MCP + Effect-UI Web/core-web)
worker_suite=$(mktemp -d tests/native-workers/formal-feedback-portal.XXXXXX)
web_suite=$(mktemp -d src/web/effect-ui/feedback/formal-feedback-portal.XXXXXX)
trap 'rm -f "$worker_suite"/*.ts "$web_suite"/*.ts; rmdir "$worker_suite" "$web_suite" 2>/dev/null || true' EXIT

cp "$base/replay-helpers.ts" "$worker_suite/replay-helpers.ts"
cp "$base/source.replay.ts" "$worker_suite/source.test.ts"
cp "$base/triage.replay.ts" "$worker_suite/triage.test.ts"
cp "$base/web.replay.ts" "$web_suite/web.test.ts"

if ! run_vp test run --project workers "$worker_suite/source.test.ts" "$worker_suite/triage.test.ts" >"$log/feedback-portal-workers.log" 2>&1; then
  tail -80 "$log/feedback-portal-workers.log" >&2
  exit 1
fi

if ! run_vp test run --project web "$web_suite/web.test.ts" >"$log/feedback-portal-web.log" 2>&1; then
  tail -80 "$log/feedback-portal-web.log" >&2
  exit 1
fi

# 5. Oracle conformance check on observed runtime traces
{
  sed -n 's/^.*FEEDBACK_PORTAL_OBSERVED //p' "$log/feedback-portal-workers.log"
  sed -n 's/^.*FEEDBACK_PORTAL_OBSERVED //p' "$log/feedback-portal-web.log"
} >"$log/feedback-portal-observed.ndjson"

python3 "$base/oracle.py" compare --models-dir "$log" <"$log/feedback-portal-observed.ndjson"

# 6. Negative controls: rotated token, revoked token, and cross-origin CORS leak
python3 - "$base/oracle.py" "$log" "$log/feedback-portal-observed.ndjson" <<'PY'
import copy, json, subprocess, sys

oracle, models_dir, observed_path = sys.argv[1], sys.argv[2], sys.argv[3]
rows = [json.loads(line) for line in open(observed_path) if line.strip()]

controls = [
    (
        "rotated-token-accepted",
        lambda r: r["spec"] == "FeedbackSource"
        and r["action"]["name"] == "submit"
        and r["action"]["params"].get("cred") == "Token1"
        and r["observed"].get("currentToken") == "Gen2",
        lambda r: r["observed"].__setitem__("outcome", "Accepted"),
    ),
    (
        "revoked-token-accepted",
        lambda r: r["spec"] == "FeedbackSource"
        and r["action"]["name"] == "submit"
        and r["observed"].get("sourceState") == "Revoked",
        lambda r: r["observed"].__setitem__("outcome", "Accepted"),
    ),
    (
        "cross-origin-cors-leak",
        lambda r: r["spec"] == "FeedbackSource"
        and r["action"]["name"] == "submit"
        and r["action"]["params"].get("origin") == "Foreign",
        lambda r: r["observed"].__setitem__("corsHeader", True),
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
    if proc.returncode == 0 or "Feedback portal oracle mismatch" not in proc.stderr:
        raise SystemExit(f"Negative control {name} was not rejected by oracle: {proc.stderr}")
    print(f"Negative control passed ({name}): rejected as expected")
PY

printf '%s\n' 'feedback-portal FSL verification, runtime replay (Public CORS/POST+REST+MCP+Web), and negative controls passed.'
