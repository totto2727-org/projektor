#!/bin/sh
set -eu
export PYTHONDONTWRITEBYTECODE=1
export CI=1
: "${FSL:?Set FSL to a trusted fslc 5.3.0 executable}"
test "$("$FSL" --version)" = 'fslc 5.3.0'

base=formal/domains/issue-details
if [ -n "${1:-}" ]; then
  log="$1"
  mkdir -p "$log"
else
  mkdir -p tmp/formal
  log=$(mktemp -d tmp/formal/issue-details.XXXXXX)
fi

run_vp() {
  if command -v vp >/dev/null 2>&1; then
    vp "$@"
  else
    nix develop --command vp "$@"
  fi
}

# 1. Verify all 3 FSL models (fmt, check, lint, bmc, induction, explicit closure)
for model in "$base/comments.fsl" "$base/attachments-review.fsl" "$base/queries-leases.fsl"; do
  "$FSL" fmt --check "$model" >/dev/null
  "$FSL" check "$model" >/dev/null
  "$FSL" lint --strict-names "$model" >/dev/null
  for engine in bmc induction explicit; do
    depth=8
    if [ "$engine" = explicit ]; then depth=40; fi
    result="$log/issue-details-$(basename "$model" .fsl)-$engine.json"
    "$FSL" verify --engine "$engine" --depth "$depth" --vacuity error --strict-tags --deadlock error --no-cache "$model" >"$result"
    if [ "$engine" = explicit ]; then
      python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); sys.exit(0 if (d["result"],d["completeness"],d.get("deadlock",{}).get("found")) == ("proved","unbounded",False) else "Explicit exploration did not close cleanly")' "$result"
    fi
  done
done

# 2. Regenerate and compare deterministic conformance traces
for name in comments attachments-review queries-leases; do
  "$FSL" conformance --depth 10 "$base/$name.fsl" >"$log/issue-details-$name-conformance.json"
  python3 "$base/traces.py" <"$log/issue-details-$name-conformance.json" >"$log/issue-details-$name.traces.ndjson"
  cmp "$base/$name.traces.ndjson" "$log/issue-details-$name.traces.ndjson"
done

# 3. Scoped formatting & typed lint on owned TypeScript files
run_vp fmt --check "$base/comments-review.replay.ts" "$base/queries-mcp.replay.ts" "$base/web-forms.replay.ts"
run_vp lint --type-aware "$base/comments-review.replay.ts" "$base/queries-mcp.replay.ts" "$base/web-forms.replay.ts"

# 4. Run 3-Worker REST + MCP conformance replay and Web Forms + Core SQLite replay
worker_suite=$(mktemp -d tests/native-workers/formal-issue-details.XXXXXX)
node_suite=$(mktemp -d src/web/effect-ui/issues/formal-issue-details.XXXXXX)
cleanup() {
  rm -rf "$worker_suite" "$node_suite"
}
trap cleanup EXIT

cp "$base/comments-review.replay.ts" "$worker_suite/comments-review.test.ts"
cp "$base/queries-mcp.replay.ts" "$worker_suite/queries-mcp.test.ts"
cp "$base/comments.traces.ndjson" "$worker_suite/comments.traces.tmp.ndjson"
cp "$base/attachments-review.traces.ndjson" "$worker_suite/attachments-review.traces.tmp.ndjson"
cp "$base/queries-leases.traces.ndjson" "$worker_suite/queries-leases.traces.tmp.ndjson"
cp "$base/web-forms.replay.ts" "$node_suite/web-forms.test.ts"

if ! run_vp test run --project workers "$worker_suite/comments-review.test.ts" "$worker_suite/queries-mcp.test.ts" >"$log/issue-details-workers.log" 2>&1; then
  tail -80 "$log/issue-details-workers.log" >&2
  exit 1
fi

if ! run_vp test run --project web "$node_suite/web-forms.test.ts" >"$log/issue-details-web.log" 2>&1; then
  tail -80 "$log/issue-details-web.log" >&2
  exit 1
fi

printf 'issue-details formal checks, traces, 3-Worker REST+MCP replay, and Web+Core SQLite replay passed.\n'
