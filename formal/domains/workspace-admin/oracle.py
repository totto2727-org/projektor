"""Generate and compare FSL conformance traces for WorkspaceAdmin."""

import argparse
import json
import sys
from pathlib import Path

SCENARIOS = [
    (
        "membership-role-tombstone",
        [
            {"name": "inviteMember", "params": {"actor": "Ordinary", "assignAdmin": False}},
            {"name": "inviteMember", "params": {"actor": "Admin", "assignAdmin": False}},
            {"name": "inviteMember", "params": {"actor": "Owner", "assignAdmin": False}},
            {"name": "updateMemberRole", "params": {"actor": "Admin", "promoteAdmin": True}},
            {"name": "updateMemberRole", "params": {"actor": "Owner", "promoteAdmin": True}},
            {"name": "updateMemberRole", "params": {"actor": "Owner", "promoteAdmin": False}},
            {"name": "removeMember", "params": {"actor": "Owner", "selfTarget": True}},
            {"name": "removeMember", "params": {"actor": "Admin", "selfTarget": False}},
            {"name": "removeMember", "params": {"actor": "Owner", "selfTarget": False}},
            {"name": "autoProvision", "params": {}},
            {"name": "inviteMember", "params": {"actor": "Owner", "assignAdmin": False}},
        ],
    ),
    (
        "group-membership-and-grant-max",
        [
            {"name": "setGroupMembership", "params": {"actor": "Owner", "primary": True, "join": True}},
            {"name": "inviteMember", "params": {"actor": "Owner", "assignAdmin": False}},
            {"name": "setGroupMembership", "params": {"actor": "Ordinary", "primary": True, "join": True}},
            {"name": "setGroupMembership", "params": {"actor": "Owner", "primary": True, "join": True}},
            {"name": "setGroupMembership", "params": {"actor": "Admin", "primary": False, "join": True}},
            {"name": "setGroupGrant", "params": {"actor": "Ordinary", "primary": True, "level": "EditGrant"}},
            {"name": "setGroupGrant", "params": {"actor": "Owner", "primary": True, "level": "ViewGrant"}},
            {"name": "setGroupGrant", "params": {"actor": "Admin", "primary": False, "level": "EditGrant"}},
            {"name": "checkProjectAccess", "params": {"wantEdit": True}},
            {"name": "setGroupGrant", "params": {"actor": "Owner", "primary": False, "level": "ViewGrant"}},
            {"name": "checkProjectAccess", "params": {"wantEdit": False}},
            {"name": "checkProjectAccess", "params": {"wantEdit": True}},
            {"name": "setGroupMembership", "params": {"actor": "Owner", "primary": True, "join": False}},
            {"name": "setGroupMembership", "params": {"actor": "Owner", "primary": False, "join": False}},
            {"name": "checkProjectAccess", "params": {"wantEdit": False}},
        ],
    ),
    (
        "token-lifecycle-and-revocation",
        [
            {"name": "inviteMember", "params": {"actor": "Owner", "assignAdmin": False}},
            {"name": "mintToken", "params": {"actor": "Owner", "session": "ApiToken"}},
            {"name": "mintToken", "params": {"actor": "Ordinary", "session": "HumanSession"}},
            {"name": "mintToken", "params": {"actor": "Owner", "session": "HumanSession"}},
            {"name": "listTokens", "params": {"actor": "Owner", "session": "ApiToken"}},
            {"name": "listTokens", "params": {"actor": "Ordinary", "session": "HumanSession"}},
            {"name": "useToken", "params": {}},
            {"name": "revokeToken", "params": {"actor": "Owner", "session": "ApiToken"}},
            {"name": "revokeToken", "params": {"actor": "Owner", "session": "HumanSession"}},
            {"name": "useToken", "params": {}},
        ],
    ),
    (
        "removed-member-token-boundary",
        [
            {"name": "inviteMember", "params": {"actor": "Owner", "assignAdmin": False}},
            {"name": "mintToken", "params": {"actor": "Owner", "session": "HumanSession"}},
            {"name": "useToken", "params": {}},
            {"name": "removeMember", "params": {"actor": "Owner", "selfTarget": False}},
            {"name": "useToken", "params": {}},
        ],
    ),
    (
        "brand-and-workspace-deletion",
        [
            {"name": "updateBrand", "params": {"actor": "Ordinary", "mode": "SetCustom"}},
            {"name": "updateBrand", "params": {"actor": "Owner", "mode": "ConflictPatch"}},
            {"name": "updateBrand", "params": {"actor": "Admin", "mode": "SetCustom"}},
            {"name": "updateBrand", "params": {"actor": "Owner", "mode": "ClearCustom"}},
            {"name": "deleteWorkspace", "params": {"actor": "Admin", "target": "ValidTarget"}},
            {"name": "deleteWorkspace", "params": {"actor": "Owner", "target": "WrongSlug"}},
            {"name": "deleteWorkspace", "params": {"actor": "Owner", "target": "DefaultWorkspace"}},
            {"name": "deleteWorkspace", "params": {"actor": "Owner", "target": "HasProjects"}},
            {"name": "deleteWorkspace", "params": {"actor": "Owner", "target": "ValidTarget"}},
        ],
    ),
]


def state_key(state: dict) -> str:
    return json.dumps(state, sort_keys=True, separators=(",", ":"))


def action_key(action: dict) -> str:
    return json.dumps(action, sort_keys=True, separators=(",", ":"))


def generate(conformance: dict) -> list[dict]:
    if conformance.get("spec") != "WorkspaceAdmin":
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
                    "memberRole": nxt["memberRole"],
                    "tombstoned": nxt["tombstoned"],
                    "tokenState": nxt["tokenState"],
                    "brandCustom": nxt["brandCustom"],
                }
            )
            cur = nxt
    return rows


def compare(expected_path: Path, observed_lines: list[str]) -> None:
    expected = [json.loads(line) for line in expected_path.read_text().splitlines() if line.strip()]
    observed = [json.loads(line) for line in observed_lines if line.strip()]
    if len(observed) != len(expected):
        raise SystemExit(
            f"WorkspaceAdmin trace mismatch: expected {len(expected)} steps, observed {len(observed)}"
        )
    for exp, obs in zip(expected, observed):
        for field in ("scenario", "step", "action", "outcome"):
            if obs.get(field) != exp.get(field):
                raise SystemExit(
                    f"WorkspaceAdmin trace mismatch at {exp['scenario']}[{exp['step']}] "
                    f"field={field}: expected {exp.get(field)!r}, observed {obs.get(field)!r}"
                )
    print(f"WorkspaceAdmin oracle matched {len(expected)} model-selected steps across {len(SCENARIOS)} scenarios.")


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
