"""Coordinator for the disposable-host replay; never give expectations to the adapter."""

import argparse
import json
from pathlib import Path
import subprocess
import sys


def check(root, origin, workspace):
    base = Path(__file__).parent
    vectors = base / "traces.ndjson"
    adapter_args = ["--disposable-origin", origin, "--workspace", workspace]
    r = [sys.executable, "formal/replay.py"]
    v = ["--vectors", str(vectors)]
    wire = subprocess.check_output([*r, "requests", *v])
    observed = subprocess.check_output(
        [sys.executable, str(base / "public.py"), *adapter_args], input=wire
    )
    (root / "aggregate.ndjson").write_bytes(observed)
    subprocess.run([*r, "compare", *v], input=observed, check=True)
    after = {}
    rows = [json.loads(line) for line in vectors.read_text().splitlines()]
    for scenario, names in [
        ("link-before-value", ["link", "write"]),
        ("value-before-link", ["write", "link"]),
    ]:
        plan = [row for row in rows if row["scenario"] == scenario]
        i = next(
            i
            for i in range(len(plan) - 1)
            if [v["action"]["name"] for v in plan[i : i + 2]] == names
        )
        after[scenario] = {
            k: v for k, v in plan[i + 1]["expect"].items() if k != "reply"
        }
    out = subprocess.check_output(
        [sys.executable, str(base / "overlap.py"), *adapter_args]
    )
    (root / "aggregate-overlap.json").write_bytes(out)
    if not all(projection == json.loads(out) for projection in after.values()):
        raise ValueError("Observed final snapshot differs from a model serialization")
    print(
        f"{len(rows)} joint REST/MCP snapshots and one two-client overlap matched both serial projections",
        flush=True,
    )


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("evidence", type=Path)
    p.add_argument("--disposable-origin", required=True)
    p.add_argument("--workspace", required=True)
    a = p.parse_args()
    check(a.evidence, a.disposable_origin, a.workspace)
