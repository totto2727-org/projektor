"""Project deterministic conformance traces from fslc conformance output for issue-details models."""

import json
import sys


def _step(name, **params):
    return {"name": name, "params": params}


SCENARIOS = {
    "IssueComments": [
        (
            "author-crud-and-role-boundaries",
            [
                _step("add", actor="Viewer", slot="First"),
                _step("add", actor="UngrantedMember", slot="First"),
                _step("add", actor="ForeignOwner", slot="First"),
                _step("add", actor="MemberA", slot="First"),
                _step("add", actor="MemberB", slot="Second"),
                _step("list", actor="Viewer"),
                _step("list", actor="UngrantedMember"),
                _step("list", actor="ForeignOwner"),
                _step("update", actor="Owner", slot="First"),
                _step("update", actor="Admin", slot="First"),
                _step("update", actor="MemberB", slot="First"),
                _step("update", actor="MemberA", slot="First"),
                _step("remove", actor="MemberB", slot="First"),
                _step("remove", actor="Viewer", slot="First"),
                _step("remove", actor="ForeignOwner", slot="First"),
                _step("remove", actor="Admin", slot="First"),
                _step("remove", actor="Owner", slot="First"),
                _step("remove", actor="MemberB", slot="Second"),
            ],
        ),
        (
            "owner-and-author-self-delete",
            [
                _step("add", actor="Owner", slot="First"),
                _step("update", actor="Owner", slot="First"),
                _step("add", actor="MemberA", slot="Second"),
                _step("update", actor="MemberA", slot="Second"),
                _step("remove", actor="MemberA", slot="Second"),
                _step("remove", actor="Owner", slot="First"),
            ],
        ),
    ],
    "IssueAttachmentsReview": [
        (
            "url-review-lifecycle-and-boundaries",
            [
                _step("createLink", actor="Viewer", newKind="UrlLink"),
                _step("createLink", actor="UngrantedMember", newKind="UrlLink"),
                _step("createLink", actor="ForeignOwner", newKind="UrlLink"),
                _step("createLink", actor="Member", newKind="UrlLink"),
                _step("setReview", actor="Viewer", target="Fixing", ownerMatches=True),
                _step("setReview", actor="UngrantedMember", target="Fixing", ownerMatches=True),
                _step("setReview", actor="ForeignOwner", target="Fixing", ownerMatches=True),
                _step("setReview", actor="Member", target="Fixing", ownerMatches=False),
                _step("setReview", actor="Member", target="Fixing", ownerMatches=True),
                _step("setReview", actor="Owner", target="InReview", ownerMatches=True),
                _step("setReview", actor="Member", target="ChangesRequested", ownerMatches=True),
                _step("setReview", actor="Owner", target="Done", ownerMatches=True),
                _step("setReview", actor="Member", target="Unselected", ownerMatches=True),
                _step("setReview", actor="Member", target="InReview", ownerMatches=True),
                _step("setArchived", isArchived=True),
                _step("setReview", actor="Owner", target="Done", ownerMatches=True),
                _step("setArchived", isArchived=False),
                _step("closeIssue", closeAsDone=True),
            ],
        ),
        (
            "wiki-ref-ineligible-and-cancelled-cascade",
            [
                _step("createLink", actor="Owner", newKind="WikiRef"),
                _step("setReview", actor="Owner", target="Fixing", ownerMatches=True),
                _step("removeAttachment", actor="Viewer"),
                _step("removeAttachment", actor="Owner"),
                _step("createLink", actor="Owner", newKind="UrlLink"),
                _step("setReview", actor="Owner", target="ChangesRequested", ownerMatches=True),
                _step("closeIssue", closeAsDone=False),
            ],
        ),
    ],
    "IssueQueriesLeases": [
        (
            "lease-exclusivity-staleness-and-projections",
            [
                _step("queryBatchOrSearch", actor="Owner"),
                _step("queryBatchOrSearch", actor="Viewer"),
                _step("queryBatchOrSearch", actor="UngrantedMember"),
                _step("queryBatchOrSearch", actor="ForeignOwner"),
                _step("queryPrioritized", actor="Owner", includeBacklog=True, excludeClaimed=True),
                _step("claim", actor="Viewer", agent="AgentA"),
                _step("claim", actor="UngrantedMember", agent="AgentA"),
                _step("claim", actor="ForeignOwner", agent="AgentA"),
                _step("claim", actor="Member", agent="AgentA"),
                _step("claim", actor="Owner", agent="AgentB"),
                _step("queryPrioritized", actor="Owner", includeBacklog=True, excludeClaimed=True),
                _step("queryPrioritized", actor="Owner", includeBacklog=True, excludeClaimed=False),
                _step("expireHeartbeat"),
                _step("queryPrioritized", actor="Owner", includeBacklog=True, excludeClaimed=True),
                _step("claim", actor="Owner", agent="AgentB"),
                _step("release", actor="Member", agent="AgentA"),
                _step("release", actor="Owner", agent="AgentB"),
                _step("release", actor="Owner", agent="AgentB"),
            ],
        ),
        (
            "backlog-and-close-releases-lease",
            [
                _step("setIssueState", nextStatus="Backlog", ready=True),
                _step("queryPrioritized", actor="Owner", includeBacklog=False, excludeClaimed=False),
                _step("queryPrioritized", actor="Owner", includeBacklog=True, excludeClaimed=False),
                _step("claim", actor="Member", agent="AgentA"),
                _step("setIssueState", nextStatus="Done", ready=True),
                _step("queryPrioritized", actor="Owner", includeBacklog=True, excludeClaimed=False),
                _step("release", actor="Member", agent="AgentA"),
            ],
        ),
    ],
}


def project(data):
    spec = data.get("spec")
    if spec not in SCENARIOS:
        raise ValueError(f"Unsupported spec: {spec}")
    states_by_key = {
        json.dumps(entry["state"], sort_keys=True): entry["id"]
        for entry in data["states"]
    }
    init_entry = next(entry for entry in data["states"] if entry["depth"] == 0)
    vectors_by_key = {}
    for vec in data["vectors"]:
        if vec["outcome"]["kind"] != "ok":
            continue
        key = (vec["state"], json.dumps(vec["action"], sort_keys=True))
        vectors_by_key[key] = vec["outcome"]["state"]

    rows = []
    for name, steps in SCENARIOS[spec]:
        cur = init_entry["state"]
        projected = []
        for action in steps:
            state_id = states_by_key.get(json.dumps(cur, sort_keys=True))
            if state_id is None:
                raise ValueError(f"{spec}/{name}: state not found in conformance graph before {action}")
            nxt = vectors_by_key.get((state_id, json.dumps(action, sort_keys=True)))
            if nxt is None:
                raise ValueError(f"{spec}/{name}: no enabled vector for {action} from {state_id}")
            projected.append({"action": action, "expect": nxt})
            cur = nxt
        rows.append({"spec": spec, "name": name, "steps": projected})
    return rows


if __name__ == "__main__":
    for row in project(json.load(sys.stdin)):
        print(json.dumps(row, sort_keys=True))
