"""Drive workspace-local field definitions and two issues on a disposable HTTP target."""

import argparse
import json
from pathlib import Path
import sys
import time
from urllib.parse import urlencode
from uuid import uuid4
from wire import KIND, QUERIES, RAW, VALUE

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "relations"))
from driver import Graph

sys.path.insert(0, str(ROOT / "identity"))
from discover import Discovery

KEY = "formal_value"
LABEL = "Formal value"
DEFS = "/api/custom-fields"


def check(ok, why):
    if not ok:
        raise ValueError(why)


def enum(table, value):
    return next(k for k, v in table.items() if value == v)


class Public:
    def __init__(self, origin, home):
        self.origin = origin
        self.home = home
        self.admin = Graph(origin, home)
        self.writer = None
        self.reader = None
        self.discovery = None

    def close_fixture(self):
        if self.writer:
            self.writer.client.close()
        if self.reader:
            self.reader.client.close()
        if self.discovery:
            self.discovery.conn.close()

    def fixture(self):
        self.close_fixture()
        slug = "fields-" + uuid4().hex[:9]
        self.ws = self.admin.send(
            "POST", "/api/workspaces", {"name": slug, "slug": slug}, 201
        )[1]["id"]
        self.writer = Graph(self.origin, slug)
        self.reader = Graph(self.origin, slug)
        self.discovery = Discovery(self.origin, slug)
        self.discovery.setup()
        self.reader.headers["authorization"] = self.discovery.headers["authorization"]
        token = self.admin.send(
            "POST",
            "/auth/tokens",
            {
                "name": "Disposable issue-field author",
                "workspaceId": self.ws,
                "scopes": ["write"],
                "expiresAt": int(time.time()) + 600,
            },
            201,
        )[1]["token"]
        self.writer.headers["authorization"] = "Bearer " + token
        self.project = self.writer.send(
            "POST", "/api/projects", {"key": "VAL", "name": "Field values"}, 201
        )[1]["id"]
        self.issue, self.control = [
            self.writer.send(
                "POST", "/api/issues", {"projectId": self.project, "title": title}, 201
            )[1]["id"]
            for title in ["Original", "Control"]
        ]
        self.field = str(uuid4())
        self.title = "Original"
        self.seed = None
        self.field_birth = None

    def definitions(self, mcp):
        rows = self.reader.send(
            "GET", DEFS + "?" + urlencode({"projectId": self.project}), expected=200
        )[1]
        if mcp:
            reply = self.discovery.rpc(
                "tools/call",
                {
                    "name": "list_custom_field_defs",
                    "arguments": {"projectId": self.project},
                },
            )["result"]
            (text,) = reply["content"]
            check(
                not reply.get("isError") and json.loads(text["text"]) == rows,
                "MCP field definitions differ",
            )
        (seed,) = [r for r in rows if r["key"] == "story_points"]
        birth = seed["createdAt"]
        seed_id = seed["id"]
        check(
            isinstance(birth, int)
            and seed_id
            and seed
            == {
                "id": seed_id,
                "workspaceId": self.ws,
                "key": "story_points",
                "label": "Story Points",
                "type": "number",
                "createdAt": birth,
                "isInternal": True,
            },
            "Seed record mismatch",
        )
        if self.seed is None:
            self.seed = seed
        check(self.seed == seed, "Seed changed")
        custom = [r for r in rows if r["key"] == KEY]
        check(len(rows) == 1 + len(custom), "Unexpected other definition")
        if not custom:
            self.field_birth = None
            return "Missing", False
        (r,) = custom
        k = enum(KIND, r["type"])
        self.field_birth = (
            self.field_birth if self.field_birth is not None else r["createdAt"]
        )
        options = r.get("options")
        allowed = k == "Choice" and options == ["amber", "violet"]
        check(
            not (k == "Choice" and not allowed and options != ["amber"]),
            "Wrong choice options",
        )
        expected = {
            "id": self.field,
            "workspaceId": self.ws,
            "key": KEY,
            "label": LABEL,
            "type": KIND[k],
            "createdAt": self.field_birth,
            "isInternal": True,
        }
        if k == "Choice":
            expected["options"] = options
        check(
            isinstance(self.field_birth, int) and r == expected,
            "Definition fields differ",
        )
        return k, allowed

    def observe(self, result, name):
        kind, allowed = self.definitions(
            name in ("fixture", "define", "options", "dropDefinition")
        )
        self.kind = kind
        status, detail = self.reader.send("GET", "/api/issues/" + self.issue)
        check(status in (200, 404), "Detail request failed")
        alive = status == 200
        page = self.reader.send(
            "GET", "/api/issues?" + urlencode({"project": self.project}), expected=200
        )[1]
        subjects = {i["id"]: i for i in page["items"]}
        check(
            set(subjects) == ({self.issue, self.control} if alive else {self.control})
            and subjects[self.control]["customFields"] == []
            and subjects[self.control]["title"] == "Control",
            "Wrong list/affected control",
        )
        stored = "NoValue"
        self.title = "Original"
        if alive:
            self.title = detail["title"]
            fields = detail["customFields"]
            check(
                self.title in ("Original", "Revised")
                and subjects[self.issue]["title"] == self.title
                and subjects[self.issue]["customFields"] == fields,
                "Detail/list mismatch",
            )
            if fields:
                (v,) = fields
                stored = enum(VALUE, v["value"])
                check(
                    v
                    == {
                        "key": KEY,
                        "type": KIND[kind],
                        "label": LABEL,
                        "value": VALUE[stored],
                    },
                    "Wrong raw field values",
                )
        filtered = []
        for op, rhs in QUERIES:
            st, body = self.reader.send(
                "GET",
                "/api/issues?"
                + urlencode(
                    {"project": self.project, "cfKey": KEY, "cfOp": op, "cfValue": rhs}
                ),
            )
            if kind == "Missing":
                check(
                    st == 400
                    and body
                    == {"error": {"formErrors": ["Unknown custom field key: " + KEY]}},
                    f"Unknown field filter response {st} {body}",
                )
                filtered = "UnknownKey"
                break
            check(
                st == 200
                and len(body["items"]) <= 1
                and all(
                    r["id"] == self.issue
                    and r["customFields"] == subjects[self.issue]["customFields"]
                    for r in body["items"]
                ),
                "Bad filtered issue list",
            )
            filtered.append(bool(body["items"]))
        return {
            "definition": kind,
            "allowedB": allowed,
            "existsIssue": alive,
            "changedTitle": self.title == "Revised",
            "stored": stored,
            "result": result,
            "queries": filtered,
        }

    def command(self, row):
        name = row["action"]["name"]
        params = row["action"]["params"]
        if name == "fixture":
            self.fixture()
            result = "Init"
        else:
            if name == "define":
                kind = KIND[params["kind"]]
                payload = {
                    "key": KEY,
                    "type": kind,
                    "label": LABEL,
                    **({"options": ["amber", "violet"]} if kind == "select" else {}),
                }
                status, out = self.writer.send("POST", DEFS, payload)
            elif name == "options":
                status, out = self.writer.send(
                    "PATCH",
                    DEFS + "/" + self.field,
                    {
                        "options": ["amber", "violet"]
                        if params["includeB"]
                        else ["amber"]
                    },
                )
            elif name == "dropIssue":
                status, out = self.writer.send("DELETE", "/api/issues/" + self.issue)
            elif name == "dropDefinition":
                status, out = self.writer.send("DELETE", DEFS + "/" + self.field)
            elif name == "writeIssue":
                check(
                    params["commit"], "Cannot inject storage errors using a public API"
                )
                body = {
                    "title": "Revised"
                    if params["create"] or self.title == "Original"
                    else "Original",
                    "customFields": {KEY: RAW[params["input"]]},
                }
                if params["create"]:
                    status, out = self.writer.send(
                        "POST", "/api/issues", {**body, "projectId": self.project}
                    )
                else:
                    status, out = self.writer.send(
                        "PATCH", "/api/issues/" + self.issue, body
                    )
            else:
                raise ValueError(name)
            if status == 201 and name == "define":
                self.field = out["id"]
                check(
                    out
                    == {
                        "id": self.field,
                        **{k: payload[k] for k in ["key", "label", "type"]},
                    },
                    "Wrong created definition",
                )
                result = "Created"
            elif status == 201 and name == "writeIssue" and params["create"]:
                check(
                    out["id"] not in (self.issue, self.control) and out["number"] == 3,
                    "Created issue identity or number mismatch",
                )
                self.issue = out["id"]
                result = "Created"
            elif status == 200 and out == {"ok": True}:
                result = "Ok"
            elif status == 409:
                result = {
                    f"Custom field key '{KEY}' already exists": "Duplicate",
                    "Custom field is in use by one or more issues": "InUse",
                }[out["error"]]
            elif status == 404 and out["error"] in (
                "Custom field not found",
                "Issue not found",
            ):
                result = "NotFound"
            elif status == 400 and name == "writeIssue":
                errors = out["error"]
                (msg,) = errors["fieldErrors"][KEY]
                check(
                    errors == {"fieldErrors": {KEY: [msg]}, "formErrors": []},
                    "Incorrect field error layout",
                )
                if msg == f"Unknown custom field key: {KEY}":
                    result = "UnknownKey"
                else:
                    raw_text = {
                        "EmptyArray": "",
                        "ArrayChoice": "amber",
                        "ObjectValue": "[object Object]",
                    }.get(params["input"], str(RAW[params["input"]]))
                    reason = {
                        "Numeric": f"Custom field '{KEY}' expects a number",
                        "Calendar": f"Custom field '{KEY}' expects a valid date",
                        "Choice": f"Value '{raw_text}' is not a valid option for field '{KEY}'",
                    }
                    check(msg == reason[self.kind], f"Wrong field validation: {msg}")
                    result = "InvalidValue"
            else:
                raise ValueError(f"Unexpected {name}: {status} {out}")
        return {**row, "actual": self.observe(result, name)}


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--disposable-origin", required=True)
    p.add_argument("--workspace", required=True)
    args = p.parse_args()
    target = Public(args.disposable_origin, args.workspace)
    try:
        for line in sys.stdin:
            print(
                json.dumps(target.command(json.loads(line)), sort_keys=True), flush=True
            )
    finally:
        target.close_fixture()
        target.admin.client.close()
