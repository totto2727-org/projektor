#!/bin/sh
# Self-contained verification for formal/domains/coordination/.
# Run from the repository root. No Cloudflare account is used.
set -eu
export PYTHONDONTWRITEBYTECODE=1

FSL=${FSL:-"$HOME/.cache/fsl/releases/v5.3-b08e3716/bin/fslc"}
test "$("$FSL" --version)" = 'fslc 5.3.0'

base=formal/domains/coordination
model="$base/coordination.fsl"

if [ -n "${1:-}" ]; then
  log=$1
  mkdir -p "$log"
else
  mkdir -p tmp/formal
  log=$(mktemp -d tmp/formal/coordination.XXXXXX)
fi

suite=$(mktemp -d tests/native-workers/formal-coordination.XXXXXX)
trap 'rm -f "$suite/coordination.test.ts" "$suite/helpers.ts" "$suite/coordination-requests.tmp.ndjson"; rmdir "$suite"' EXIT

# 1. FSL format, check, strict lint, and verification (bmc, induction, explicit closure)
"$FSL" fmt --check "$model"
"$FSL" check "$model"
"$FSL" lint --strict-names "$model"

for engine in bmc induction explicit; do
  depth=8
  if [ "$engine" = explicit ]; then depth=40; fi
  result="$log/coordination-$engine.json"
  "$FSL" verify --engine "$engine" --depth "$depth" --vacuity error --strict-tags --deadlock error --no-cache "$model" > "$result"
  if [ "$engine" = explicit ]; then
    python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); sys.exit(0 if (d["result"],d["completeness"]) == ("proved","unbounded") else "Explicit exploration did not close")' "$result"
  fi
done

# 2. Deterministic conformance trace regeneration and reference replay
"$FSL" conformance --depth 12 "$model" > "$log/coordination-vectors.json"
python3 "$base/packets.py" < "$log/coordination-vectors.json" > "$log/coordination-traces.ndjson"
cmp "$base/traces.ndjson" "$log/coordination-traces.ndjson"

python3 formal/replay.py requests --vectors "$base/traces.ndjson" > "$suite/coordination-requests.tmp.ndjson"
python3 "$base/reference.py" replay < "$suite/coordination-requests.tmp.ndjson" > "$log/coordination-reference.ndjson"
python3 formal/replay.py compare --vectors "$base/traces.ndjson" < "$log/coordination-reference.ndjson"

# 3. Format & type-aware lint check on TS replay harness
cp "$base/helpers.ts" "$suite/helpers.ts"
cp "$base/coordination.replay.ts" "$suite/coordination.test.ts"
vp fmt --check "$base/helpers.ts" "$base/coordination.replay.ts"
vp lint --type-aware "$base/helpers.ts" "$base/coordination.replay.ts" "$suite/helpers.ts" "$suite/coordination.test.ts"

# 4. Native 3-Worker Workerd conformance replay + REST/MCP parity & runtime negative controls
if ! vp test run --project workers "$suite/coordination.test.ts" > "$log/coordination-native.log" 2>&1; then
  grep -v PROJEKTOR_COORDINATION "$log/coordination-native.log" | tail -80 >&2
  exit 1
fi
sed -n 's/^.*PROJEKTOR_COORDINATION //p' "$log/coordination-native.log" > "$log/coordination-observed.ndjson"
python3 formal/replay.py compare --vectors "$base/traces.ndjson" < "$log/coordination-observed.ndjson"

# 5. Oracle negative controls: prove comparator rejects mutations on
#    (a) conflicting file claim, (b) lease conflict / WIP cap, (c) ended-agent violation
python3 - "$log/coordination-observed.ndjson" "$log" <<'PY'
import json
import sys
from pathlib import Path

rows = [json.loads(line) for line in Path(sys.argv[1]).read_text().splitlines()]
out_dir = Path(sys.argv[2])

# (a) Conflicting file claim silently mutating PathY
mut_file = [json.loads(json.dumps(r)) for r in rows]
target = next(r for r in mut_file if r["action"]["name"] == "claimFile" and r["action"]["params"].get("target") == "BothPaths" and r["actual"]["outcome"] == "Conflict")
target["actual"]["claimY"] = "HeldByB"
(out_dir / "neg-file-conflict.ndjson").write_text("\n".join(json.dumps(r) for r in mut_file) + "\n")

# (b) Lease conflict / WIP cap silently succeeding
mut_lease = [json.loads(json.dumps(r)) for r in rows]
target = next(r for r in mut_lease if r["action"]["name"] == "claimIssue" and r["actual"]["outcome"] == "WipCap")
target["actual"]["outcome"] = "Created"
target["actual"]["lease2"] = "HeldByB"
(out_dir / "neg-lease-conflict.ndjson").write_text("\n".join(json.dumps(r) for r in mut_lease) + "\n")

# (c) Ended-agent violation silently succeeding
mut_ended = [json.loads(json.dumps(r)) for r in rows]
target = next(r for r in mut_ended if r["action"]["name"] == "claimIssue" and r["actual"]["outcome"] == "Invalid")
target["actual"]["outcome"] = "Created"
target["actual"]["lease1"] = "HeldByA"
(out_dir / "neg-ended-agent.ndjson").write_text("\n".join(json.dumps(r) for r in mut_ended) + "\n")
PY

for neg in neg-file-conflict neg-lease-conflict neg-ended-agent; do
  if python3 formal/replay.py compare --vectors "$base/traces.ndjson" < "$log/$neg.ndjson" > "$log/$neg.log" 2>&1; then
    echo "Coordination oracle accepted mutated trace: $neg" >&2
    exit 1
  fi
  grep -q 'expected' "$log/$neg.log"
done

# 6. Validate evidence-patch.json against formal/readiness.py rules
python3 - <<'PY'
import json
from pathlib import Path

FAMILIES = {"api", "web", "mcp", "core-api", "core-web"}
SYSTEM = {
    "identity-and-storage-compatibility",
    "native-bindings-and-failure-transports",
    "migrations-and-populated-restart",
    "cron-and-recovery",
    "external-provider-ports",
    "browser-workflows-and-accessibility",
    "binary-streams-and-cancellation",
    "conditional-integrations",
}
VALID_EVIDENCE = {
    "independent-examples",
    "model-selected-native",
    "model-selected-http",
    "model-selected-codec",
    "model-selected-storage",
}

keys = {
    (r["family"], r["id"])
    for line in Path("formal/interfaces.ndjson").read_text().splitlines()
    for r in [json.loads(line)]
    if r["family"] in FAMILIES
} | {("system", name) for name in SYSTEM}

existing_evidence = json.loads(Path("formal/evidence.json").read_text())
existing_keys = {
    (fam, ep)
    for item in existing_evidence.values()
    for fam, eps in item["interfaces"].items()
    for ep in eps
}

patch = json.loads(Path("formal/domains/coordination/evidence-patch.json").read_text())
newly_evidenced = []
total_listed = 0
for name, item in patch.items():
    if name in existing_evidence and existing_evidence[name].get("model") != item["model"]:
        raise ValueError(f"Conflicting evidence entry name: {name}")
    for field in ("reference", "model", "oracle"):
        if field != "oracle" or field in item:
            if not Path(item[field]).is_file():
                raise ValueError(f"{name}: missing {field} file {item[field]}")
    model_text = Path(item["model"]).read_text()
    for req in item["requirements"]:
        if f'@requirement("{req}"' not in model_text:
            raise ValueError(f"{name}: missing model requirement {req}")
    if item["targetEvidence"] not in VALID_EVIDENCE:
        raise ValueError(f"{name}: unknown targetEvidence {item['targetEvidence']}")
    seen = set()
    for fam, endpoints in item["interfaces"].items():
        for ep in endpoints:
            key = (fam, ep)
            if key not in keys or key in seen:
                raise ValueError(f"{name}: unknown or duplicate registered surface {key}")
            seen.add(key)
            total_listed += 1
            if key not in existing_keys:
                newly_evidenced.append(key)

print(f"evidence-patch.json valid: {total_listed} total interfaces, {len(newly_evidenced)} newly evidenced.")
PY

printf '%s\n' "Coordination FSL verification, conformance replay, negative controls, and evidence patch check passed."
