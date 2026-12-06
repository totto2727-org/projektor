"""Conformance oracle for formal/domains/wiki-lifecycle specs."""
import argparse
import json
from pathlib import Path
import sys


def load_model(path: Path) -> dict:
    data = json.loads(path.read_text())
    states_by_id = {entry["id"]: entry["state"] for entry in data["states"]}
    id_by_state = {
        json.dumps(entry["state"], sort_keys=True): entry["id"]
        for entry in data["states"]
    }
    initial = next(entry["state"] for entry in data["states"] if entry["depth"] == 0)
    transitions: dict[tuple[str, str], dict] = {}
    for vec in data["vectors"]:
        if vec["outcome"]["kind"] == "ok":
            key = (vec["state"], json.dumps(vec["action"], sort_keys=True))
            transitions[key] = vec["outcome"]["state"]
    return {
        "spec": data["spec"],
        "initial": initial,
        "states_by_id": states_by_id,
        "id_by_state": id_by_state,
        "transitions": transitions,
    }


def step_model(model: dict, state: dict, action: dict) -> dict:
    state_key = json.dumps(state, sort_keys=True)
    state_id = model["id_by_state"].get(state_key)
    if state_id is None:
        raise ValueError(f"{model['spec']}: unknown model state {state_key}")
    act_key = json.dumps(action, sort_keys=True)
    nxt = model["transitions"].get((state_id, act_key))
    if nxt is None:
        raise ValueError(
            f"{model['spec']}: no enabled transition for {act_key} from {state_id}"
        )
    return nxt


def compare(model_dir: Path, observed_lines: list[str]) -> int:
    models = {
        "WikiRevisions": load_model(model_dir / "revisions-model.tmp.json"),
        "WikiHierarchy": load_model(model_dir / "hierarchy-model.tmp.json"),
        "WikiGraph": load_model(model_dir / "graph-model.tmp.json"),
    }
    by_scenario: dict[tuple[str, str], list[dict]] = {}
    for raw in observed_lines:
        raw = raw.strip()
        if not raw:
            continue
        row = json.loads(raw)
        by_scenario.setdefault((row["spec"], row["scenario"]), []).append(row)

    if not by_scenario:
        raise ValueError("No observed wiki-lifecycle trace rows provided")

    checked = 0
    for (spec_name, scenario), rows in sorted(by_scenario.items()):
        model = models[spec_name]
        state = model["initial"]
        for idx, row in enumerate(rows):
            expected = step_model(model, state, row["action"])
            actual = row["observed"]
            for field, expected_val in expected.items():
                if field in actual and actual[field] != expected_val:
                    raise ValueError(
                        f"{spec_name}/{scenario} step {idx} ({row['action']}): "
                        f"mismatch on {field}: expected {expected_val!r}, observed {actual[field]!r}"
                    )
            state = expected
            checked += 1
    return checked


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="cmd", required=True)
    cmp_p = sub.add_parser("compare")
    cmp_p.add_argument("--models-dir", required=True, type=Path)
    args = parser.parse_args()

    if args.cmd == "compare":
        try:
            count = compare(args.models_dir, sys.stdin.read().splitlines())
        except ValueError as err:
            print(f"Wiki lifecycle oracle mismatch: {err}", file=sys.stderr)
            sys.exit(1)
        print(f"Verified {count} observed wiki-lifecycle transitions against FSL models")


if __name__ == "__main__":
    main()
