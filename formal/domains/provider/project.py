"""Keep observed results, D1 identities, shared keys and call traces, never hidden cache state."""

import json
import sys

for line in sys.stdin:
    r = json.loads(line)
    state = r["expect"]
    r["expect"] = {k: v for k, v in state.items() if k not in ("cooling", "local")}
    print(json.dumps(r, sort_keys=True, separators=(",", ":")))
