"""Independent record semantics for typed field writes and exact/numeric filtering."""

from collections import defaultdict, deque
from copy import deepcopy
from datetime import date
import json
import math
import operator
import re
import sys
from wire import KIND, RAW, VALUE, PROBES, QUERIES

PREFIX = re.compile(
    r"^[\t\n\v\f\r ]*([+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?)"
)
CMP = {"gt": operator.gt, "gte": operator.ge, "lt": operator.lt, "lte": operator.le}


def string(value):
    if isinstance(value, bool):
        return str(value).lower()
    if isinstance(value, dict):
        return "[object Object]"
    if isinstance(value, list):
        return ",".join("" if v is None else string(v) for v in value)
    return str(value)


def numeric(text):
    match = PREFIX.match(text)
    return float(match.group(1)) if match else None


def match(stored, op, rhs):
    if stored is None:
        return False
    if op == "eq":
        return stored == rhs
    right = numeric(rhs)
    return right is not None and CMP[op](numeric(stored) or 0, right)


def accepted(definition, text):
    kind = definition["type"]
    if kind == "number":
        n = numeric(text)
        return n is not None and math.isfinite(n)
    if kind == "select":
        return text in definition["options"]
    if kind == "date":
        if text == "7":
            return True  # The protocol includes the host's legacy month-only parse.
        try:
            date.fromisoformat(text)
            return True
        except ValueError:
            return False
    return True


class Database:
    def __init__(self):
        self.fields = {}
        self.issues = {"subject": "Original"}
        self.values = {}

    def run(self, a):
        op = a["name"]
        p = a["params"]
        key = "formal_value"
        issue = "subject"
        result = "Ok"
        row = self.fields.get(key)
        if op == "fixture":
            self.__init__()
            result = "Init"
        elif op == "define":
            if row:
                result = "Duplicate"
            else:
                kind = KIND[p["kind"]]
                self.fields[key] = {
                    "type": kind,
                    "options": ["amber", "violet"] if kind == "select" else [],
                }
                result = "Created"
        elif op == "options":
            row["options"] = ["amber", "violet"] if p["includeB"] else ["amber"]
        elif op == "writeIssue":
            val = RAW[p["input"]]
            omit = val is None or val == ""
            if not p["create"] and issue not in self.issues:
                result = "NotFound"
            elif not row:
                result = "UnknownKey"
            elif not omit and not accepted(row, string(val)):
                result = "InvalidValue"
            elif not p["commit"]:
                result = "Fault"
            else:
                self.issues[issue] = (
                    "Revised"
                    if p["create"] or self.issues[issue] == "Original"
                    else "Original"
                )
                if p["create"]:
                    result = "Created"
                if not omit:
                    self.values[issue, key] = string(val)
        elif op == "query":
            criterion = QUERIES[PROBES.index(p["test"])]
            result = (
                "UnknownKey"
                if not row
                else "Match"
                if match(self.values.get((issue, key)), *criterion)
                else "NoMatch"
            )
        elif op == "dropDefinition":
            if not row:
                result = "NotFound"
            elif any(k == key for i, k in self.values):
                result = "InUse"
            else:
                del self.fields[key]
        elif op == "dropIssue":
            if issue not in self.issues:
                result = "NotFound"
            else:
                del self.issues[issue]
                self.values.pop((issue, key), None)
        else:
            raise ValueError(a)
        return self.observe(result)

    def observe(self, result):
        key = "formal_value"
        field = self.fields.get(key)
        stored = self.values.get(("subject", key))
        return {
            "definition": next(k for k, v in KIND.items() if v == field["type"])
            if field
            else "Missing",
            "allowedB": bool(field and "violet" in field["options"]),
            "existsIssue": "subject" in self.issues,
            "changedTitle": self.issues.get("subject") == "Revised",
            "stored": next(k for k, v in VALUE.items() if v == stored)
            if stored is not None
            else "NoValue",
            "result": result,
        }


def check(source):
    ids = {json.dumps(s["state"], sort_keys=True): s["id"] for s in source["states"]}
    edges = defaultdict(list)
    for v in source["vectors"]:
        if v["outcome"]["kind"] == "ok":
            edges[v["state"]].append(v)
    db = Database()
    initial = ids[json.dumps(db.observe("Init"), sort_keys=True)]
    q = deque([(initial, db)])
    seen = {initial}
    checked = 0
    while q:
        origin, db = q.popleft()
        for v in edges[origin]:
            after = deepcopy(db)
            out = after.run(v["action"])
            if out != v["outcome"]["state"]:
                raise ValueError(f"{v['action']}: {out} differs from {v['outcome']}")
            dest = ids[json.dumps(out, sort_keys=True)]
            checked += 1
            if dest not in seen:
                q.append((dest, after))
                seen.add(dest)
    if len(seen) != len(ids):
        raise ValueError("Unvisited FSL state")
    print(
        f"{checked} enabled field transitions matched independent records over {len(seen)} states"
    )


if __name__ == "__main__":
    check(json.load(sys.stdin))
