#!/bin/sh
# Called by the root formal gate with a new evidence directory. Run from repository root.
set -eu
: "${FSL:?Set FSL to the pinned local compiler}"
log=${1:?Supply a new evidence directory under tmp/}
suite=$(mktemp -d src/api/test-node/formal-rpc.XXXXXX)
trap 'rm -f "$suite/schema.test.ts" "$suite/codec.test.ts" "$suite/rpc-requests.tmp.ndjson"; rmdir "$suite"' EXIT
"$FSL" conformance --depth 3 formal/domains/rpc/invocation.fsl >"$log/rpc-vectors.json"
python3 formal/domains/rpc/packets.py generate <"$log/rpc-vectors.json" >"$log/rpc-packets.ndjson"
cmp formal/domains/rpc/packets.ndjson "$log/rpc-packets.ndjson"
python3 formal/domains/rpc/packets.py requests >"$suite/rpc-requests.tmp.ndjson"
cp formal/domains/rpc/errors.replay.ts "$suite/codec.test.ts"
cp formal/domains/rpc/results.replay.ts "$suite/schema.test.ts"
nix develop --command vp lint --type-aware formal/domains/rpc/*.ts "$suite"/*.test.ts
nix develop --command node formal/domains/rpc/arguments.ts >"$log/rpc-arguments.json"
if ! nix develop --command vp test run --project node "$suite"/*.test.ts src/core/contract.test.ts src/api/test-node/core-facades.node.test.ts >"$log/rpc-tests.log" 2>&1; then
  grep -vE 'PROJEKTOR_(REPLY_SCHEMA|RPC)' "$log/rpc-tests.log" | tail -60 >&2
  exit 1
fi
python3 formal/domains/rpc/registry.py "$log/rpc-arguments.json" "$log/rpc-tests.log" >"$log/rpc-ports.ndjson"
cmp formal/domains/rpc/ports.ndjson "$log/rpc-ports.ndjson"
sed -n 's/^.*PROJEKTOR_RPC //p' "$log/rpc-tests.log" >"$log/rpc-observed.ndjson"
python3 formal/domains/rpc/packets.py compare <"$log/rpc-observed.ndjson"
# Prove that the independent oracle rejects one changed response, not just a missing row.
python3 -c 'import json,sys; rows=list(map(json.loads,sys.stdin)); rows[0]["observed"]={"unexpected":True}; [print(json.dumps(r)) for r in rows]' <"$log/rpc-observed.ndjson" >"$log/rpc-negative.ndjson"
if python3 formal/domains/rpc/packets.py compare <"$log/rpc-negative.ndjson" >"$log/rpc-negative.log" 2>&1; then
  echo 'RPC oracle accepted altered behavior' >&2
  exit 1
fi
grep -q '^RPC mismatch ' "$log/rpc-negative.log"
