"""Select reachable histories and project their independent filter expectations."""

import json
import sys
from wire import KIND, PROBES


def a(name, **params):
    return {"name": name, "params": params}


def steps(kind):
    yield a("fixture")
    yield a("writeIssue", create=False, input="Blank", commit=True)
    yield a("define", kind=kind)
    yield a("define", kind="Choice")
    for tag in [
        "NumericPrefix",
        "Canonical",
        "ArrayChoice",
        "ChoiceB",
        "IsoDate",
        "ObjectValue",
        "EmptyArray",
        "Blank",
        "Nullish",
    ]:
        yield a("writeIssue", create=False, input=tag, commit=True)
    if kind == "Choice":
        yield a("options", includeB=False)
        yield a("writeIssue", create=False, input="ChoiceB", commit=True)
        yield a("writeIssue", create=False, input="ChoiceA", commit=True)
    yield a("dropDefinition")
    yield a("dropIssue")
    yield a("dropDefinition")
    yield a("dropDefinition")
    yield a("writeIssue", create=True, input="Nullish", commit=True)
    yield a("define", kind=kind)
    choice = {
        "Choice": "ArrayChoice",
        "Calendar": "IsoDate",
        "Numeric": "NumericPrefix",
        "Textual": "EmptyArray",
        "UserRef": "ObjectValue",
    }[kind]
    yield a("writeIssue", create=True, input=choice, commit=True)
    yield a("dropDefinition")


def compact(obj):
    return json.dumps(obj, sort_keys=True, separators=(",", ":"))


def generate(graph):
    if graph["spec"] != "IssueFieldValues":
        raise ValueError("Wrong graph")
    ids = {compact(s["state"]): s["id"] for s in graph["states"]}
    edges = {(v["state"], compact(v["action"])): v["outcome"] for v in graph["vectors"]}
    for kind in KIND:
        state = "s0"
        for cmd in steps(kind):
            edge = edges[state, compact(cmd)]
            if edge["kind"] != "ok":
                raise ValueError(f"Disabled {cmd}")
            s = edge["state"]
            state = ids[compact(s)]
            answers = [
                edges[state, compact(a("query", test=probe))]["state"]["result"]
                for probe in PROBES
            ]
            if answers != ["UnknownKey"] * len(answers) and not all(
                answer in ("Match", "NoMatch") for answer in answers
            ):
                raise ValueError(answers)
            matches = (
                "UnknownKey"
                if answers[0] == "UnknownKey"
                else [answer == "Match" for answer in answers]
            )
            yield {"scenario": kind, "action": cmd, "expect": {**s, "queries": matches}}


if __name__ == "__main__":
    for r in generate(json.load(sys.stdin)):
        print(compact(r))
