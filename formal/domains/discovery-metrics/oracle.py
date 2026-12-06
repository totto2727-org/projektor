"""Generate and compare FSL conformance traces for DiscoveryMetrics."""

import argparse
import json
import sys
from pathlib import Path

SCENARIOS = [
    (
        "oauth-discovery-and-dcr",
        [
            {"name": "discoverMetadata", "params": {"path": "ProtectedResourceMcp"}},
            {"name": "discoverMetadata", "params": {"path": "AuthServer"}},
            {"name": "discoverMetadata", "params": {"path": "BareProtectedResource"}},
            {"name": "discoverMetadata", "params": {"path": "OpenIdConfig"}},
            {"name": "registerClient", "params": {"authMethodNone": True, "redirect": "ExternalUri"}},
            {"name": "registerClient", "params": {"authMethodNone": True, "redirect": "MixedUris"}},
            {"name": "registerClient", "params": {"authMethodNone": False, "redirect": "LoopbackOnly"}},
            {"name": "registerClient", "params": {"authMethodNone": True, "redirect": "LoopbackOnly"}},
        ],
    ),
    (
        "playbook-compose-and-metrics",
        [
            {"name": "composePlaybook", "params": {"authorized": False, "epicExists": True, "recipe": "EpicGoal"}},
            {"name": "composePlaybook", "params": {"authorized": True, "epicExists": True, "recipe": "UnknownRecipe"}},
            {"name": "composePlaybook", "params": {"authorized": True, "epicExists": True, "recipe": "NonComposable"}},
            {"name": "composePlaybook", "params": {"authorized": True, "epicExists": False, "recipe": "EpicGoal"}},
            {"name": "composePlaybook", "params": {"authorized": True, "epicExists": True, "recipe": "EpicGoal"}},
            {"name": "queryProjectMetric", "params": {"access": "Anonymous", "query": "ActivityFeed"}},
            {"name": "queryProjectMetric", "params": {"access": "NoGrant", "query": "ActivityFeed"}},
            {"name": "queryProjectMetric", "params": {"access": "AdminAccess", "query": "ActivityFeed"}},
            {"name": "queryProjectMetric", "params": {"access": "Anonymous", "query": "CodeHeatmap"}},
            {"name": "queryProjectMetric", "params": {"access": "NoGrant", "query": "CodeHeatmap"}},
            {"name": "queryProjectMetric", "params": {"access": "AdminAccess", "query": "CodeHeatmap"}},
            {"name": "queryProjectMetric", "params": {"access": "Anonymous", "query": "SprintList"}},
            {"name": "queryProjectMetric", "params": {"access": "AdminAccess", "query": "SprintList"}},
            {"name": "queryProjectMetric", "params": {"access": "AdminAccess", "query": "FlowMetrics"}},
        ],
    ),
    (
        "public-probes-and-bootstrap",
        [
            {"name": "probePublic", "params": {"endpoint": "HealthProbe", "secretValid": False}},
            {"name": "probePublic", "params": {"endpoint": "ApiHealthProbe", "secretValid": False}},
            {"name": "probePublic", "params": {"endpoint": "BrandConfig", "secretValid": False}},
            {"name": "probePublic", "params": {"endpoint": "BootstrapSetup", "secretValid": False}},
            {"name": "probePublic", "params": {"endpoint": "BootstrapSetup", "secretValid": True}},
        ],
    ),
    (
        "web-surfaces-and-share-admission",
        [
            {"name": "requestWebSurface", "params": {"methodSafe": False, "signedIn": False, "surface": "StaticAsset"}},
            {"name": "requestWebSurface", "params": {"methodSafe": True, "signedIn": False, "surface": "StaticAsset"}},
            {"name": "requestWebSurface", "params": {"methodSafe": True, "signedIn": False, "surface": "HelpPage"}},
            {"name": "requestWebSurface", "params": {"methodSafe": True, "signedIn": False, "surface": "PublicShare"}},
            {"name": "setShareActive", "params": {"active": True}},
            {"name": "requestWebSurface", "params": {"methodSafe": True, "signedIn": False, "surface": "PublicShare"}},
            {"name": "requestWebSurface", "params": {"methodSafe": True, "signedIn": False, "surface": "SignedInPage"}},
            {"name": "requestWebSurface", "params": {"methodSafe": True, "signedIn": True, "surface": "SignedInPage"}},
        ],
    ),
]


def state_key(state: dict) -> str:
    return json.dumps(state, sort_keys=True, separators=(",", ":"))


def action_key(action: dict) -> str:
    return json.dumps(action, sort_keys=True, separators=(",", ":"))


def generate(conformance: dict) -> list[dict]:
    if conformance.get("spec") != "DiscoveryMetrics":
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
                    "dcrRegistered": nxt["dcrRegistered"],
                    "composed": nxt["composed"],
                    "bootstrapped": nxt["bootstrapped"],
                    "shareActive": nxt["shareActive"],
                }
            )
            cur = nxt
    return rows


def compare(expected_path: Path, observed_lines: list[str]) -> None:
    expected = [json.loads(line) for line in expected_path.read_text().splitlines() if line.strip()]
    observed = [json.loads(line) for line in observed_lines if line.strip()]
    if len(observed) != len(expected):
        raise SystemExit(
            f"DiscoveryMetrics trace mismatch: expected {len(expected)} steps, observed {len(observed)}"
        )
    for exp, obs in zip(expected, observed):
        for field in ("scenario", "step", "action", "outcome"):
            if obs.get(field) != exp.get(field):
                raise SystemExit(
                    f"DiscoveryMetrics trace mismatch at {exp['scenario']}[{exp['step']}] "
                    f"field={field}: expected {exp.get(field)!r}, observed {obs.get(field)!r}"
                )
    print(f"DiscoveryMetrics oracle matched {len(expected)} model-selected steps across {len(SCENARIOS)} scenarios.")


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
