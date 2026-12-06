"""Finite labelled-product check against actual fslc conformance graphs (no project imports)."""

import argparse
from collections import deque
import json


def key(x):
    return json.dumps(x, sort_keys=True, separators=(",", ":"))


def a(name, **params):
    return {"name": name, "params": params}


# None is stutter; simultaneous non-None steps share a single linearization.
SYNC = {
    "link": (a("add", kind="Blocks", reverse=False, shape="KnownFields"), None),
    "unlink": (a("remove", kind="Blocks", reverse=False), None),
    "define": (None, a("define", kind="Textual")),
    "write": (None, a("writeIssue", create=False, input="ChoiceA", commit=True)),
    "forget": (None, a("dropDefinition")),
    "erase": (a("deleteA"), a("dropIssue")),
}
REL = {
    "Created": "Created",
    "Deleted": "Ok",
    "NotFound": "Missing",
    "Conflict": "Conflict",
}
FIELDS = {
    "Created": "Created",
    "Ok": "Ok",
    "NotFound": "Missing",
    "InUse": "Conflict",
    "Duplicate": "Conflict",
    "UnknownKey": "BadRequest",
}


class Graph:
    def __init__(self, path, name):
        with open(path) as fd:
            model = json.load(fd)
        if model["spec"] != name or model["result"] != "conformance":
            raise ValueError(name)
        self.states = {r["id"]: r["state"] for r in model["states"]}
        (self.initial,) = [r["id"] for r in model["states"] if r["depth"] == 0]
        ids = {key(s): i for i, s in self.states.items()}
        self.steps = {}
        for r in model["vectors"]:
            out = r["outcome"]
            kind = out["kind"]
            if kind not in ("ok", "requires_failed"):
                raise ValueError(f"Unrecognized outcome: {kind}")
            row = (r["state"], key(r["action"]))
            if row in self.steps:
                raise ValueError("Non-unique model transition")
            self.steps[row] = None if kind != "ok" else ids[key(out["state"])]

    def move(self, state, action):
        return self.steps[state, key(action)] if action else state


def check(paths, omit_field_erase=False):
    master, rel, fields = [
        Graph(p, n)
        for p, n in zip(paths, ("IssueAggregate", "IssueRelations", "IssueFieldValues"))
    ]
    if {label for _, label in master.steps} != {key(a(name)) for name in SYNC}:
        raise ValueError(
            "Every aggregate action and parameter tuple must have a joint interpretation"
        )
    start = master.initial, rel.initial, fields.initial
    todo = deque([start])
    seen = {start}
    states = set()
    edges = diamonds = 0
    while todo:
        m, r, f = todo.popleft()
        states.add(m)
        ms = master.states[m]
        rs = rel.states[r]
        fs = fields.states[f]
        if rs["aExists"] != fs["existsIssue"]:
            raise ValueError("A has contradictory lifetimes across components")
        if (
            rs["ba"]
            or rs["related"]
            or rs["duplicate"]
            or fs["allowedB"]
            or fs["stored"] not in ("NoValue", "OptionA")
            or fs["definition"] not in ("Missing", "Textual")
        ):
            raise ValueError(
                "A participating action escaped the selected model projection"
            )
        projected = dict(
            alive=rs["aExists"],
            edge=rs["ab"],
            definition=fs["definition"] == "Textual",
            value=fs["stored"] == "OptionA",
            revised=fs["changedTitle"],
        )
        if projected != {k: v for k, v in ms.items() if k != "reply"}:
            raise ValueError(f"Wrong projection: {ms} {projected}")
        for name, (ra, fa) in SYNC.items():
            nxt = master.move(m, a(name))
            rn = rel.move(r, ra)
            fn = fields.move(f, fa)
            if (nxt is None) != (rn is None or fn is None):
                raise ValueError(f"Enabledness mismatch for {name} at {ms}")
            if nxt is None:
                continue
            replies = set()
            if ra:
                replies.add(REL[rel.states[rn]["outcome"]])
            if fa:
                replies.add(FIELDS[fields.states[fn]["result"]])
            if replies != {master.states[nxt]["reply"]}:
                raise ValueError(f"{name}: disagreement on wire result: {replies}")
            if name == "erase" and omit_field_erase:
                fn = f
            triple = (nxt, rn, fn)
            edges += 1
            if triple not in seen:
                seen.add(triple)
                todo.append(triple)
        # For each enabled independent pair, compare both orders in the master.
        # Do not equate last-reply registers: each order returns its final action's reply.
        for left in ("link", "unlink"):
            for right in ("write", "define", "forget"):
                l = master.move(m, a(left))
                h = master.move(m, a(right))
                if l is None or h is None:
                    continue
                lr = master.move(l, a(right))
                rl = master.move(h, a(left))

                def persistent(s):
                    return {k: v for k, v in master.states[s].items() if k != "reply"}

                if (
                    persistent(lr) != persistent(rl)
                    or master.states[l]["reply"] != master.states[rl]["reply"]
                    or master.states[h]["reply"] != master.states[lr]["reply"]
                ):
                    raise ValueError(f"Order dependence: {left}/{right} @ {ms}")
                diamonds += 1
    if states != set(master.states):
        raise ValueError(
            "Not every reachable aggregate state has a constituent witness"
        )
    print(
        f"{len(states)} aggregate states, {len(seen)} reachable related triples, {edges} enabled joint steps, {diamonds} order diamonds"
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("graphs", nargs=3, metavar="GRAPH")
    parser.add_argument(
        "--negative",
        action="store_true",
        help="Skip the field half of a shared issue deletion",
    )
    args = parser.parse_args()
    check(args.graphs, args.negative)
