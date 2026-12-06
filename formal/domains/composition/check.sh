#!/bin/sh
set -eu
base=formal/domains/composition
log=${1:?Fresh evidence directory required}
"$FSL" conformance --depth 10 "$base/aggregate.fsl" >"$log/aggregate-vectors.json"
python3 formal/traces.py <"$log/aggregate-vectors.json" >"$log/aggregate.ndjson"
cmp "$base/traces.ndjson" "$log/aggregate.ndjson"
set -- "$log/aggregate-vectors.json" "$log/issue-links.json" "$log/field-vectors.json"
python3 "$base/product.py" "$@"
if python3 "$base/product.py" --negative "$@" >"$log/aggregate-negative.log" 2>&1; then
    echo 'One-sided deletion escaped the joint projection' >&2; exit 1
fi
grep -q 'contradictory lifetimes' "$log/aggregate-negative.log"
