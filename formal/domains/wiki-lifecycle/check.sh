#!/bin/sh
set -eu
export PYTHONDONTWRITEBYTECODE=1
export CI=1

base=formal/domains/wiki-lifecycle
FSL="${FSL:-$HOME/.cache/fsl/releases/v5.3-b08e3716/bin/fslc}"
test "$("$FSL" --version)" = 'fslc 5.3.0'

if [ "${1:-}" != "" ]; then
  log="$1"
else
  mkdir -p tmp/formal
  log=$(mktemp -d tmp/formal/wiki-lifecycle.XXXXXX)
fi

if command -v vp >/dev/null 2>&1; then
  run_vp() { vp "$@"; }
else
  run_vp() { nix develop --command vp "$@"; }
fi

# 1. Formal verification of all three wiki-lifecycle FSL specs
for model in "$base/revisions.fsl" "$base/hierarchy.fsl" "$base/graph.fsl"; do
  "$FSL" fmt --check "$model" >/dev/null
  "$FSL" check "$model" >/dev/null
  "$FSL" lint --strict-names "$model" >/dev/null
  for engine in bmc induction explicit; do
    depth=8
    if [ "$engine" = explicit ]; then depth=40; fi
    result="$log/wiki-lifecycle-$(basename "$model" .fsl)-$engine.json"
    "$FSL" verify --engine "$engine" --depth "$depth" --vacuity error --strict-tags --deadlock error --no-cache "$model" >"$result"
    if [ "$engine" = explicit ]; then
      python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); sys.exit(0 if (d["result"],d["completeness"]) == ("proved","unbounded") else "Explicit exploration did not close")' "$result"
    fi
  done
done

# 2. Conformance model generation
"$FSL" conformance --depth 6 "$base/revisions.fsl" >"$log/revisions-model.tmp.json"
"$FSL" conformance --depth 6 "$base/hierarchy.fsl" >"$log/hierarchy-model.tmp.json"
"$FSL" conformance --depth 8 "$base/graph.fsl" >"$log/graph-model.tmp.json"

# 3. Scoped formatting and typed lint on all domain TypeScript files
run_vp fmt --check "$base"/*.ts
run_vp lint --type-aware "$base"/*.ts

# 4. Real runtime conformance replay (native D1 + 3-Worker REST/MCP + Effect-UI Web/core-web)
worker_suite=$(mktemp -d tests/native-workers/formal-wiki-lifecycle.XXXXXX)
web_suite=$(mktemp -d src/web/effect-ui/wiki/formal-wiki-lifecycle.XXXXXX)
trap 'rm -f "$worker_suite"/*.ts "$web_suite"/*.ts; rmdir "$worker_suite" "$web_suite" 2>/dev/null || true' EXIT

cp "$base/replay-helpers.ts" "$worker_suite/replay-helpers.ts"
cp "$base/revisions.replay.ts" "$worker_suite/revisions.test.ts"
cp "$base/hierarchy.replay.ts" "$worker_suite/hierarchy.test.ts"
cp "$base/graph.replay.ts" "$worker_suite/graph.test.ts"
cp "$base/web.replay.ts" "$web_suite/web.test.ts"

if ! run_vp test run --project workers "$worker_suite/revisions.test.ts" "$worker_suite/hierarchy.test.ts" "$worker_suite/graph.test.ts" >"$log/wiki-lifecycle-workers.log" 2>&1; then
  tail -80 "$log/wiki-lifecycle-workers.log" >&2
  exit 1
fi

if ! run_vp test run --project web "$web_suite/web.test.ts" >"$log/wiki-lifecycle-web.log" 2>&1; then
  tail -80 "$log/wiki-lifecycle-web.log" >&2
  exit 1
fi

# 5. Oracle conformance check on observed runtime traces
{
  sed -n 's/^.*WIKI_LIFECYCLE_OBSERVED //p' "$log/wiki-lifecycle-workers.log"
  sed -n 's/^.*WIKI_LIFECYCLE_OBSERVED //p' "$log/wiki-lifecycle-web.log"
} >"$log/wiki-lifecycle-observed.ndjson"

python3 "$base/oracle.py" compare --models-dir "$log" <"$log/wiki-lifecycle-observed.ndjson"

# 6. Negative controls: stale-revision CAS, ancestor-cycle move, and non-expired purge
python3 - "$base/oracle.py" "$log" "$log/wiki-lifecycle-observed.ndjson" <<'PY'
import copy, json, subprocess, sys

oracle, models_dir, observed_path = sys.argv[1], sys.argv[2], sys.argv[3]
rows = [json.loads(line) for line in open(observed_path) if line.strip()]

controls = [
    (
        "stale-revision-cas",
        lambda r: r["spec"] == "WikiRevisions" and r["action"]["params"].get("base") == "Stale",
        lambda r: r["observed"].__setitem__("outcome", "Accepted"),
    ),
    (
        "ancestor-cycle-move",
        lambda r: r["spec"] == "WikiHierarchy" and r["observed"].get("outcome") == "Cycle",
        lambda r: r["observed"].__setitem__("outcome", "Accepted"),
    ),
    (
        "non-expired-purge",
        lambda r: r["spec"] == "WikiGraph"
        and r["action"]["name"] == "purgeTrash"
        and r["observed"].get("targetState") == "Trashed",
        lambda r: r["observed"].__setitem__("targetState", "Purged"),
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
    if proc.returncode == 0 or "Wiki lifecycle oracle mismatch" not in proc.stderr:
        raise SystemExit(f"Negative control {name} was not rejected by oracle: {proc.stderr}")
    print(f"Negative control passed ({name}): rejected as expected")
PY

printf '%s\n' 'wiki-lifecycle FSL verification, runtime replay (REST+MCP+Web), and negative controls passed.'
