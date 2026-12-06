"""Project reachable AgentCoordination FSL transitions into language-neutral JSON Lines."""
import json
import sys


def action(name, **params):
    return {"name": name, "params": params}


SCENARIOS = {
    "lease-wip-and-cleanup": [
        action("register", agent="AgentA"),
        action("register", agent="AgentB"),
        action("claimIssue", agent="AgentA", issue="Issue1"),
        action("claimIssue", agent="AgentB", issue="Issue1"),
        action("claimIssue", agent="AgentB", issue="Issue2"),
        action("heartbeat", agent="AgentA"),
        action("end", agent="AgentA"),
        action("claimIssue", agent="AgentA", issue="Issue1"),
        action("heartbeat", agent="AgentA"),
        action("claimIssue", agent="AgentB", issue="Issue2"),
        action("releaseIssue", agent="AgentB", issue="Issue2"),
        action("releaseIssue", agent="AgentB", issue="Issue2"),
    ],
    "file-claim-overlap-and-release": [
        action("register", agent="AgentA"),
        action("register", agent="AgentB"),
        action("claimFile", agent="AgentA", target="PathX"),
        action("claimFile", agent="AgentB", target="BothPaths"),
        action("end", agent="AgentA"),
        action("claimFile", agent="AgentB", target="BothPaths"),
        action("releaseFile", path="OnlyX"),
        action("releaseFile", path="OnlyY"),
        action("releaseFile", path="OnlyY"),
    ],
    "scoped-inbox-isolation": [
        action("postMessage", caller="Home", scope="WorkspaceInbox"),
        action("postMessage", caller="Away", scope="WorkspaceInbox"),
        action("postMessage", caller="Away", scope="IssueInbox"),
        action("listMessages", caller="Away", scope="IssueInbox"),
        action("postMessage", caller="Home", scope="IssueInbox"),
        action("listMessages", caller="Home", scope="WorkspaceInbox"),
        action("listMessages", caller="Home", scope="IssueInbox"),
        action("listMessages", caller="Away", scope="WorkspaceInbox"),
    ],
}


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def project(source):
    if source.get("spec") != "AgentCoordination" or source.get("result") != "conformance":
        raise ValueError("Unexpected FSL model or conformance artifact")
    ids = {encode(s["state"]): s["id"] for s in source["states"]}
    vectors = {(v["state"], encode(v["action"])): v["outcome"] for v in source["vectors"]}
    (initial,) = [s["state"] for s in source["states"] if s["depth"] == 0]
    for scenario, commands in SCENARIOS.items():
        state = initial
        yield {"scenario": scenario, "action": action("reset"), "expect": state}
        for command in commands:
            result = vectors[ids[encode(state)], encode(command)]
            if result["kind"] != "ok":
                raise ValueError(f"Disabled transition in {scenario}: {command}")
            state = result["state"]
            yield {"scenario": scenario, "action": command, "expect": state}


if __name__ == "__main__":
    for row in project(json.load(sys.stdin)):
        print(encode(row))
