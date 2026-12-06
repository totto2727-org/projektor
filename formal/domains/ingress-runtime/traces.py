"""Project deterministic conformance traces from fslc conformance output for ingress-runtime models."""

import json
import sys


def _step(name, **params):
    return {"name": name, "params": params}


SCENARIOS = {
    "CoreIngressBoundary": [
        (
            "auth-consent-workspace-and-project-visibility",
            [
                _step("authenticate", cred="Anonymous"),
                _step("authenticate", cred="HumanOwner"),
                _step("authenticate", cred="TokenWorkspaceA"),
                _step("consentWorkspace", cred="Anonymous", target="WorkspaceA", isMember=True),
                _step("consentWorkspace", cred="TokenWorkspaceA", target="WorkspaceA", isMember=True),
                _step("consentWorkspace", cred="HumanOwner", target="WorkspaceA", isMember=True),
                _step("consentWorkspace", cred="HumanOwner", target="WorkspaceB", isMember=False),
                _step("resolveWorkspace", cred="TokenWorkspaceA", target="WorkspaceA"),
                _step("resolveWorkspace", cred="TokenWorkspaceA", target="WorkspaceB"),
                _step("resolveProject", cred="HumanMember", target="GrantedProject", visibleOnly=True),
                _step("resolveProject", cred="HumanMember", target="HiddenProject", visibleOnly=False),
                _step("resolveProject", cred="HumanMember", target="HiddenProject", visibleOnly=True),
                _step("resolveProject", cred="HumanOwner", target="HiddenProject", visibleOnly=True),
            ],
        ),
        (
            "rate-limit-and-connector-grant-lifecycle",
            [
                _step("checkRateLimit", resetWindow=False),
                _step("checkRateLimit", resetWindow=False),
                _step("checkRateLimit", resetWindow=False),
                _step("checkRateLimit", resetWindow=True),
                _step("connectorGrant", cred="Anonymous", revoke=False),
                _step("connectorGrant", cred="TokenWorkspaceA", revoke=False),
                _step("connectorGrant", cred="TokenWorkspaceA", revoke=True),
                _step("connectorGrant", cred="HumanOwner", revoke=False),
                _step("connectorGrant", cred="HumanOwner", revoke=True),
                _step("connectorGrant", cred="HumanOwner", revoke=True),
            ],
        ),
    ],
    "EdgeIngressRoutes": [
        (
            "web-static-assets-auth-login-and-brand-logo",
            [
                _step("webStaticAsset", method="Get"),
                _step("webStaticAsset", method="Head"),
                _step("webStaticAsset", method="Post"),
                _step("webAuthLogin", method="Get", target="SameOriginPath"),
                _step("webAuthLogin", method="Head", target="ExternalUrl"),
                _step("webAuthLogin", method="Post", target="SameOriginPath"),
                _step("webBrandLogo", method="Get"),
                _step("webBrandLogo", method="Head"),
                _step("webBrandLogo", method="Post"),
                _step("configure", hasAssets=True, hasAsset=False, isAuth=False),
                _step("webStaticAsset", method="Get"),
                _step("webBrandLogo", method="Get"),
                _step("configure", hasAssets=False, hasAsset=False, isAuth=False),
                _step("webStaticAsset", method="Get"),
                _step("webAuthLogin", method="Get", target="SameOriginPath"),
            ],
        ),
        (
            "api-wiki-and-fallback-ingress",
            [
                _step("apiLegacyWiki", hasMatchingSlug=False),
                _step("apiLegacyWiki", hasMatchingSlug=True),
                _step("apiFallback", protectedPath=False),
                _step("apiFallback", protectedPath=True),
                _step("configure", hasAssets=True, hasAsset=True, isAuth=True),
                _step("apiFallback", protectedPath=True),
                _step("configure", hasAssets=False, hasAsset=True, isAuth=False),
                _step("apiLegacyWiki", hasMatchingSlug=True),
                _step("apiFallback", protectedPath=False),
                _step("apiFallback", protectedPath=True),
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
