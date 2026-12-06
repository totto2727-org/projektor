#!/bin/sh
# Run from the repository root. No Cloudflare account is used.
set -eu
: "${FSL:?Set FSL to a trusted fslc 5.3.0 executable}"
test "$("$FSL" --version)" = 'fslc 5.3.0'
mkdir -p tmp/formal
log=$(mktemp -d tmp/formal/run.XXXXXX)
suite=$(mktemp -d tests/native-workers/formal-run.XXXXXX)
trap 'rm -f "$suite/catalog.test.ts" "$suite/system.test.ts" "$suite/requests.tmp.ndjson" "$suite/wiki-trash-model.tmp.json" "$suite/trash.test.ts" "$suite/sharing.replay.ts"; rmdir "$suite"' EXIT
printf 'Evidence: %s\n' "$log"
for model in formal/system.fsl formal/domains/*/*.fsl; do
  "$FSL" fmt --check "$model"
  "$FSL" check "$model"
  "$FSL" lint --strict-names "$model"
  for engine in bmc induction explicit; do
    depth=8
    if test "$engine" = explicit; then depth=40; fi
    result="$log/$(basename "$model" .fsl)-$engine.json"
    "$FSL" verify --engine "$engine" --depth "$depth" --vacuity error --strict-tags --deadlock error --no-cache "$model" >"$result"
    if test "$engine" = explicit; then
      python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); sys.exit(0 if (d["result"],d["completeness"]) == ("proved","unbounded") else "Explicit exploration did not close")' "$result"
    fi
  done
done
"$FSL" conformance --depth 10 formal/domains/navigation/forms.fsl >"$log/forms-navigation.json"
python3 formal/traces.py <"$log/forms-navigation.json" >"$log/forms-navigation.ndjson"
cmp formal/domains/navigation/traces.ndjson "$log/forms-navigation.ndjson"
"$FSL" conformance --depth 1 formal/domains/browser/session.fsl >"$log/browser.json"
python3 formal/domains/browser/packets.py <"$log/browser.json" >"$log/packets.ndjson"
cmp formal/domains/browser/packets.ndjson "$log/packets.ndjson"
"$FSL" conformance --depth 3 formal/domains/identity/catalog.fsl >"$log/catalog.json"
python3 formal/traces.py <"$log/catalog.json" >"$log/catalog.ndjson"
cmp formal/domains/identity/traces.ndjson "$log/catalog.ndjson"
"$FSL" conformance --depth 8 formal/domains/planning/sprint.fsl >"$log/sprint.json"
"$FSL" conformance --depth 6 formal/domains/relations/links.fsl >"$log/issue-links.json"
python3 formal/traces.py <"$log/issue-links.json" >"$log/issue-links.ndjson"
cmp formal/domains/relations/traces.ndjson "$log/issue-links.ndjson"
python3 formal/traces.py <"$log/sprint.json" >"$log/sprint.ndjson"
cmp formal/domains/planning/traces.ndjson "$log/sprint.ndjson"
"$FSL" conformance --depth 8 formal/system.fsl >"$log/vectors.json"
python3 formal/traces.py <"$log/vectors.json" >"$log/traces.ndjson"
cmp formal/traces.ndjson "$log/traces.ndjson"
python3 formal/replay.py requests >"$suite/requests.tmp.ndjson"
"$FSL" conformance --depth 6 formal/domains/wiki/trash.fsl >"$suite/wiki-trash-model.tmp.json"
cp formal/domains/wiki/trash.replay.ts "$suite/trash.test.ts"
cp formal/catalog.replay.ts "$suite/catalog.test.ts"
cp formal/native.replay.ts "$suite/system.test.ts"
cp formal/sharing.replay.ts "$suite/sharing.replay.ts"
nix develop --command vp lint --type-aware formal/*.ts formal/domains/wiki/trash.replay.ts "$suite"/*.test.ts
if ! nix develop --command vp test run --project workers "$suite"/*.test.ts src/api/test/auth-access-cache.test.ts src/api/test/access-enforcement.test.ts src/api/test/credential-confinement.test.ts src/api/test/oauth-grant-confinement.test.ts src/api/test/access-admin-bypass.test.ts src/api/test/feedback-conversion-atomic.test.ts src/api/test/feedback-bulk.test.ts src/api/test/wiki-draft-lifecycle.test.ts src/api/test/share.test.ts src/api/test/oauth-token-endpoint.test.ts src/api/test/oauth-consent-hardening.test.ts src/api/test/sprints.test.ts src/api/test/flow-metrics-cumulative.test.ts >"$log/workers.log" 2>&1; then
  grep -v 'PROJEKTOR_INTERFACE' "$log/workers.log" | tail -80 >&2
  exit 1
fi
sed -n 's/^.*PROJEKTOR_OBSERVED //p' "$log/workers.log" >"$log/observed.ndjson"
python3 formal/replay.py compare <"$log/observed.ndjson"
python3 formal/controls.py "$log"
python3 formal/inventory.py <"$log/workers.log" >"$log/interfaces.ndjson"
cmp formal/interfaces.ndjson "$log/interfaces.ndjson"
sh formal/domains/rpc/check.sh "$log"
"$FSL" conformance --depth 5 formal/domains/persistence/references.fsl >"$log/persistence-vectors.json"
python3 formal/domains/persistence/packets.py generate <"$log/persistence-vectors.json" >"$log/persistence-outcomes.ndjson"
cmp formal/domains/persistence/outcomes.ndjson "$log/persistence-outcomes.ndjson"
PYTHONDONTWRITEBYTECODE=1 python3 formal/domains/persistence/check.py "$log"
sh formal/domains/library/check.sh "$log"
sh formal/domains/scope/check.sh "$log"
sh formal/domains/maintenance/check.sh "$log"
"$FSL" conformance --depth 7 formal/domains/binary/stream.fsl > "$log/binary-vectors.json"
python3 formal/domains/binary/packets.py generate < "$log/binary-vectors.json" > "$log/binary-streams.ndjson"
cmp formal/domains/binary/streams.ndjson "$log/binary-streams.ndjson"
if ! nix develop --command vp test run src/core/files.test.ts src/web/core-binary.test.ts src/web/file-download.test.ts src/services/tests/file-transfers.test.ts > "$log/binary-adapters.log" 2>&1; then
  tail -80 "$log/binary-adapters.log" >&2; exit 1
fi
sh formal/domains/arguments/check.sh "$log"
sh formal/domains/taxonomy/check.sh "$log"
sh formal/domains/fields/check.sh "$log"
sh formal/domains/realtime/check.sh "$log"
sh formal/domains/composition/check.sh "$log"
sh formal/domains/provider/check.sh "$log"
sh formal/domains/forms/check.sh "$log"
sh formal/domains/workspace-admin/check.sh "$log"
sh formal/domains/wiki-lifecycle/check.sh "$log"
sh formal/domains/issue-details/check.sh "$log"
sh formal/domains/feedback-portal/check.sh "$log"
sh formal/domains/coordination/check.sh "$log"
sh formal/domains/discovery-metrics/check.sh "$log"
sh formal/domains/project-lifecycle/check.sh "$log"
sh formal/domains/planning-and-links/check.sh "$log"
sh formal/domains/ingress-runtime/check.sh "$log"
python3 formal/readiness.py
printf '%s\n' 'Model checks, vector regeneration, native replay, and interface drift check passed.'
