"""Generate and compare FSL conformance traces for ProjectLifecycle."""

import argparse
import json
import sys
from pathlib import Path

SCENARIOS = [
    (
        "project-crud-and-visibility",
        [
            {"name": "createProject", "params": {"actor": "Ordinary", "keyTaken": False}},
            {"name": "createProject", "params": {"actor": "Admin", "keyTaken": False}},
            {"name": "createProject", "params": {"actor": "Owner", "keyTaken": True}},
            {"name": "getProject", "params": {"actor": "Ordinary", "lookup": "ById"}},
            {"name": "getProject", "params": {"actor": "Owner", "lookup": "ForeignWorkspace"}},
            {"name": "getProject", "params": {"actor": "Owner", "lookup": "ById"}},
            {"name": "getProject", "params": {"actor": "Admin", "lookup": "BySlug"}},
            {"name": "setProjectGrant", "params": {"granted": True}},
            {"name": "getProject", "params": {"actor": "Ordinary", "lookup": "ById"}},
            {"name": "getProject", "params": {"actor": "Ordinary", "lookup": "BySlug"}},
            {"name": "listProjects", "params": {"actor": "Ordinary", "includeArchived": False}},
        ],
    ),
    (
        "archive-update-and-owner-delete",
        [
            {"name": "createProject", "params": {"actor": "Owner", "keyTaken": False}},
            {"name": "setProjectGrant", "params": {"granted": True}},
            {"name": "updateProject", "params": {"actor": "Ordinary", "archive": True, "foreignWs": False}},
            {"name": "updateProject", "params": {"actor": "Owner", "archive": True, "foreignWs": True}},
            {"name": "updateProject", "params": {"actor": "Admin", "archive": True, "foreignWs": False}},
            {"name": "listProjects", "params": {"actor": "Owner", "includeArchived": False}},
            {"name": "listProjects", "params": {"actor": "Owner", "includeArchived": True}},
            {"name": "updateProject", "params": {"actor": "Owner", "archive": False, "foreignWs": False}},
            {"name": "deleteProject", "params": {"actor": "Ordinary", "foreignWs": False}},
            {"name": "deleteProject", "params": {"actor": "Admin", "foreignWs": False}},
            {"name": "deleteProject", "params": {"actor": "Owner", "foreignWs": True}},
            {"name": "deleteProject", "params": {"actor": "Owner", "foreignWs": False}},
            {"name": "getProject", "params": {"actor": "Owner", "lookup": "ById"}},
            {"name": "listProjects", "params": {"actor": "Ordinary", "includeArchived": True}},
        ],
    ),
    (
        "web-pages-and-connectors",
        [
            {"name": "readWebPage", "params": {"actor": "Owner", "page": "ProjectsView"}},
            {"name": "readWebPage", "params": {"actor": "Owner", "page": "MyIssues"}},
            {"name": "readWebPage", "params": {"actor": "Owner", "page": "SettingsGroups"}},
            {"name": "readWebPage", "params": {"actor": "Owner", "page": "SettingsTokens"}},
            {"name": "readWebPage", "params": {"actor": "Ordinary", "page": "SettingsTokens"}},
            {"name": "disconnectConnector", "params": {"humanSession": False, "ownedGrant": True}},
            {"name": "disconnectConnector", "params": {"humanSession": True, "ownedGrant": False}},
        ],
    ),
]


def state_key(state: dict) -> str:
    return json.dumps(state, sort_keys=True, separators=(",", ":"))


def action_key(action: dict) -> str:
    return json.dumps(action, sort_keys=True, separators=(",", ":"))


def generate(conformance: dict) -> list[dict]:
    if conformance.get("spec") != "ProjectLifecycle":
        raise SystemExit(f"Unexpected spec: {conformance.get('spec')}")
    init_states = [s for s in conformance["states"] if s["depth"] == 0]
    if len(init_states) != 1:
        raise SystemExit(f"Expected 1 initial state, got {len(init_states)}")
    init_state = init_states[0]["state"]

    by_state = {state_key(s["state"]): s["id"] for s in conformance["states"]}
    transitions: dict[tuple[str, str], dict] = {}
    for vec in conformance["vectors"]:
        if vec["outcome"]["kind"] == "ok":
            transitions[(vec["state"], action_key(vec["action"]))] = vec["outcome"]["state"]

    rows: list[dict] = []
    for scenario, actions in SCENARIOS:
        cur = init_state
        for step, action in enumerate(actions):
            sid = by_state.get(state_key(cur))
            if sid is None:
                raise SystemExit(f"State not found in conformance graph before {scenario}[{step}] {action}")
            nxt = transitions.get((sid, action_key(action)))
            if nxt is None:
                raise SystemExit(f"Transition missing in conformance graph for {scenario}[{step}] {action} from {sid}")
            rows.append(
                {
                    "scenario": scenario,
                    "step": step,
                    "action": action,
                    "outcome": nxt["outcome"],
                    "projectState": nxt["projectState"],
                    "memberGranted": nxt["memberGranted"],
                }
            )
            cur = nxt
    return rows


def compare(expected_path: Path, observed_lines: list[str]) -> None:
    expected = [json.loads(line) for line in expected_path.read_text().splitlines() if line.strip()]
    observed = [json.loads(line) for line in observed_lines if line.strip()]
    if len(observed) != len(expected):
        raise SystemExit(
            f"ProjectLifecycle trace mismatch: expected {len(expected)} steps, observed {len(observed)}"
        )
    for exp, obs in zip(expected, observed):
        for field in ("scenario", "step", "action", "outcome"):
            if obs.get(field) != exp.get(field):
                raise SystemExit(
                    f"ProjectLifecycle trace mismatch at {exp['scenario']}[{exp['step']}] "
                    f"field={field}: expected {exp.get(field)!r}, observed {obs.get(field)!r}"
                )
    print(f"ProjectLifecycle oracle matched {len(expected)} model-selected steps across {len(SCENARIOS)} scenarios.")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("generate")
    cmp_p = sub.add_parser("compare")
    cmp_p.add_argument("--expected", type=Path, required=True)
    args = parser.parse_args()

    if args.cmd == "generate":
        conformance = json.load(sys.stdin)
        for row in generate(conformance):
            print(json.dumps(row, sort_keys=True, separators=(",", ":")))
    elif args.cmd == "compare":
        compare(args.expected, sys.stdin.read().splitlines())


if __name__ == "__main__":
    main()
