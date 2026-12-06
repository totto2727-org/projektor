#!/bin/sh
set -eu
log=${1:?Supply an evidence directory}
: "${FSL:?Set FSL to a trusted fslc 5.3.0 executable}"
"$FSL" conformance --depth 1 formal/domains/forms/submission.fsl >"$log/forms-conformance.json"
python3 formal/domains/forms/packets.py generate <"$log/forms-conformance.json" >"$log/forms-packets.ndjson"
cmp formal/domains/forms/packets.ndjson "$log/forms-packets.ndjson"
python3 formal/domains/forms/grammar.py --manifest >"$log/forms-coverage.ndjson"
cmp formal/domains/forms/coverage.ndjson "$log/forms-coverage.ndjson"
python3 -c '
import json, subprocess, sys
rows = [{"case": r["case"], "observed": r["expect"]} for r in map(json.loads, open("formal/domains/forms/packets.ndjson"))]
subprocess.run([sys.executable, "formal/domains/forms/packets.py", "compare"], input="\n".join(map(json.dumps, rows)), text=True, check=True)
target = next(r for r in rows if r["case"] == {"input": "WrongMedia", "route": "Automatic", "sameOrigin": False})
target["observed"] = "Origin"
neg = subprocess.run([sys.executable, "formal/domains/forms/packets.py", "compare"], input="\n".join(map(json.dumps, rows)), text=True, capture_output=True)
if neg.returncode == 0 or "Form admission mismatch" not in neg.stderr:
    raise SystemExit("Form admission oracle failed to detect precedence regression")
'
suite=$(mktemp -d src/api/test-node/formal-forms.XXXXXX)
trap 'rm -f "$suite/input.test.ts" "$suite/forms-input.tmp.ndjson"; rmdir "$suite"' EXIT
cp formal/domains/forms/input.replay.ts "$suite/input.test.ts"
python3 formal/domains/forms/grammar.py >"$suite/forms-input.tmp.ndjson"
nix develop --command vp lint --type-aware "$suite/input.test.ts" formal/domains/forms/input.replay.ts
if ! nix develop --command vp test run --project node "$suite/input.test.ts" >"$log/form-input.log" 2>&1; then tail -65 "$log/form-input.log" >&2; exit 1; fi
printf '%s schema observations matched\n' "$(wc -l <"$suite/forms-input.tmp.ndjson" | tr -d ' ')"
