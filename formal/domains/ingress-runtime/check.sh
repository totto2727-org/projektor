#!/bin/sh
set -eu
export PYTHONDONTWRITEBYTECODE=1
export CI=1
: "${FSL:?Set FSL to a trusted fslc 5.3.0 executable}"
test "$("$FSL" --version)" = 'fslc 5.3.0'

base=formal/domains/ingress-runtime
if [ -n "${1:-}" ]; then
  log="$1"
  mkdir -p "$log"
else
  mkdir -p tmp/formal
  log=$(mktemp -d tmp/formal/ingress-runtime.XXXXXX)
fi

run_vp() {
  if command -v vp >/dev/null 2>&1; then
    vp "$@"
  else
    nix develop --command vp "$@"
  fi
}

# 1. Verify both FSL models (fmt, check, lint, bmc, induction, explicit closure)
for model in "$base/core-boundary.fsl" "$base/edge-ingress.fsl"; do
  "$FSL" fmt --check "$model" >/dev/null
  "$FSL" check "$model" >/dev/null
  "$FSL" lint --strict-names "$model" >/dev/null
  for engine in bmc induction explicit; do
    depth=8
    if [ "$engine" = explicit ]; then depth=40; fi
    result="$log/ingress-runtime-$(basename "$model" .fsl)-$engine.json"
    "$FSL" verify --engine "$engine" --depth "$depth" --vacuity error --strict-tags --deadlock error --no-cache "$model" >"$result"
    if [ "$engine" = explicit ]; then
      python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); sys.exit(0 if (d["result"],d["completeness"],d.get("deadlock",{}).get("found")) == ("proved","unbounded",False) else "Explicit exploration did not close cleanly")' "$result"
    fi
  done
done

# 2. Regenerate and compare deterministic conformance traces
for name in core-boundary edge-ingress; do
  "$FSL" conformance --depth 10 "$base/$name.fsl" >"$log/ingress-runtime-$name-conformance.json"
  python3 "$base/traces.py" <"$log/ingress-runtime-$name-conformance.json" >"$log/ingress-runtime-$name.traces.ndjson"
  cmp "$base/$name.traces.ndjson" "$log/ingress-runtime-$name.traces.ndjson"
done

# 3. Scoped formatting & typed lint on owned TypeScript files
run_vp fmt --check "$base/core-boundary.replay.ts" "$base/web-ingress.replay.ts" "$base/api-fallback.replay.ts"
run_vp lint --type-aware "$base/core-boundary.replay.ts" "$base/web-ingress.replay.ts" "$base/api-fallback.replay.ts"

# 4. Run Core API SQLite replay (--project node), Web Worker ingress replay (--project web), and 3-Worker API fallback replay (--project workers)
node_suite=$(mktemp -d src/core/api/formal-ingress.XXXXXX)
web_suite=$(mktemp -d src/web/formal-ingress.XXXXXX)
worker_suite=$(mktemp -d tests/native-workers/formal-ingress.XXXXXX)
cleanup() {
  rm -rf "$node_suite" "$web_suite" "$worker_suite"
}
trap cleanup EXIT

cp "$base/core-boundary.replay.ts" "$node_suite/core-boundary.test.ts"
cp "$base/core-boundary.traces.ndjson" "$node_suite/core-boundary.traces.tmp.ndjson"

cp "$base/web-ingress.replay.ts" "$web_suite/web-ingress.test.ts"
cp "$base/edge-ingress.traces.ndjson" "$web_suite/edge-ingress.traces.tmp.ndjson"

cp "$base/api-fallback.replay.ts" "$worker_suite/api-fallback.test.ts"
cp "$base/edge-ingress.traces.ndjson" "$worker_suite/edge-ingress.traces.tmp.ndjson"

if ! run_vp test run --project node "$node_suite/core-boundary.test.ts" >"$log/ingress-runtime-node.log" 2>&1; then
  tail -80 "$log/ingress-runtime-node.log" >&2
  exit 1
fi

if ! run_vp test run --project web "$web_suite/web-ingress.test.ts" >"$log/ingress-runtime-web.log" 2>&1; then
  tail -80 "$log/ingress-runtime-web.log" >&2
  exit 1
fi

if ! run_vp test run --project workers "$worker_suite/api-fallback.test.ts" >"$log/ingress-runtime-workers.log" 2>&1; then
  tail -80 "$log/ingress-runtime-workers.log" >&2
  exit 1
fi

printf 'ingress-runtime formal checks, traces, Core API SQLite replay, Web Worker replay, and 3-Worker API fallback replay passed.\n'
