"""Observe one shared issue under two independent protocols on a disposable host."""

import argparse
import json
from pathlib import Path
import sys
from uuid import uuid4
from urllib.parse import urlencode

base = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(base / "relations"))
sys.path.insert(0, str(base / "identity"))
from driver import Graph
from discover import Discovery

KEY = "aggregate_value"
LABEL = "Aggregate value"


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


class Fixture:
    def __init__(self, origin, home):
        self.origin = origin
        self.admin = Graph(origin, home)
        self.port = None
        self.mcp = None

    def reset(self):
        self.close_ports()
        slug = "aggregate-" + uuid4().hex[:10]
        self.admin.send("POST", "/api/workspaces", {"name": slug, "slug": slug}, 201)
        self.port = Graph(self.origin, slug)
        self.mcp = Discovery(self.origin, slug)
        self.mcp.setup()
        self.project = self.port.send(
            "POST", "/api/projects", {"name": "Aggregate project", "key": "JOIN"}, 201
        )[1]["id"]
        self.a, self.b = [
            self.port.send(
                "POST", "/api/issues", {"projectId": self.project, "title": name}, 201
            )[1]["id"]
            for name in ("Original", "Control")
        ]
        self.title = "Original"
        self.edge_id = self.field_id = str(uuid4())
        self.issued_edges = set()

    def close_ports(self):
        if self.port:
            self.port.client.close()
        if self.mcp:
            self.mcp.conn.close()

    def read(self):
        status, first = self.port.send("GET", "/api/issues/" + self.a)
        require(status in (404, 200), f"Unexpected GET {status}")
        alive = status == 200
        other = self.port.send("GET", "/api/issues/" + self.b, expected=200)[1]
        require(
            other["id"] == self.b
            and other["title"] == "Control"
            and other["customFields"] == [],
            "Control issue was changed",
        )
        if alive:
            require(
                first["id"] == self.a and first["title"] in ("Original", "Revised"),
                "Subject changed identity",
            )
            self.title = first["title"]
            values = first["customFields"]
            require(
                values
                in (
                    [],
                    [{"key": KEY, "label": LABEL, "value": "amber", "type": "text"}],
                ),
                "Unexpected field value",
            )
        elif first != {"error": "Issue not found"}:
            raise ValueError(f"Unexpected missing subject reply {first}")
        rows = other["links"]
        require(len(rows) <= 1, "Duplicate or extra edge")
        if rows:
            (inverse,) = rows
            require(alive, "Edge still points at a removed issue")
            (forward,) = first["links"]
            require(
                inverse["id"] == forward["id"] == self.edge_id
                and inverse["type"] == "blocked_by"
                and forward["type"] == "blocks"
                and inverse["linkedIssueId"] == self.a
                and forward["linkedIssueId"] == self.b
                and inverse["linkedIssueTitle"] == self.title
                and forward["linkedIssueTitle"] == "Control",
                "Link lost its stable identity, direction or current endpoint title",
            )
        elif alive:
            require(first["links"] == [], "Only one endpoint saw edge removal")
        defs = self.port.send(
            "GET",
            "/api/custom-fields?" + urlencode({"projectId": self.project}),
            expected=200,
        )[1]
        custom = [d for d in defs if d["key"] == KEY]
        require(
            not custom
            or len(custom) == 1
            and custom[0]["id"] == self.field_id
            and custom[0]["type"] == "text",
            "Wrong workspace definition identity",
        )
        for ref, detail in [("JOIN-1", first), ("JOIN-2", other)]:
            args = {"ref": ref, "fields": ["title", "links", "customFields"]}
            rpc = self.mcp.rpc("tools/call", {"name": "get_issue", "arguments": args})[
                "result"
            ]
            (text,) = rpc["content"]
            payload = json.loads(text["text"])
            if ref == "JOIN-1" and not alive:
                require(
                    rpc.get("isError") and payload["error"]["code"] == "not_found",
                    "Removed ref did not yield a tool-level not_found",
                )
            else:
                require(
                    not rpc.get("isError")
                    and payload == {k: detail[k] for k in args["fields"]},
                    f"REST ID vs MCP ref mismatch: {payload}",
                )
        return dict(
            alive=alive,
            edge=bool(rows),
            definition=bool(custom),
            value=alive and bool(values),
            revised=alive and self.title == "Revised",
        )

    def command(self, row):
        name = row["action"]["name"]
        if name == "reset":
            self.reset()
            reply = "Fixture"
        else:
            path = "/api/issues/" + self.a
            defs = "/api/custom-fields"
            if name == "link":
                method, target, payload = (
                    "POST",
                    path + "/links",
                    {"type": "blocks", "targetIssueId": self.b},
                )
            elif name == "unlink":
                method, target, payload = (
                    "DELETE",
                    path + "/links/" + self.edge_id,
                    None,
                )
            elif name == "write":
                method, target, payload = (
                    "PATCH",
                    path,
                    {
                        "title": "Revised" if self.title == "Original" else "Original",
                        "customFields": {KEY: "amber"},
                    },
                )
            elif name == "define":
                method, target, payload = (
                    "POST",
                    defs,
                    {"type": "text", "label": LABEL, "key": KEY},
                )
            elif name == "forget":
                method, target, payload = "DELETE", defs + "/" + self.field_id, None
            elif name == "erase":
                method, target, payload = "DELETE", path, None
            else:
                raise ValueError(name)
            status, data = self.port.send(method, target, payload)
            reply = {
                200: "Ok",
                201: "Created",
                400: "BadRequest",
                404: "Missing",
                409: "Conflict",
            }[status]
            if status == 201:
                if name == "link":
                    self.edge_id = data["id"]
                    require(
                        self.edge_id not in self.issued_edges,
                        "Recreated edge reused an issued ID",
                    )
                    for old_id in self.issued_edges:
                        self.port.send(
                            "DELETE", path + "/links/" + old_id, expected=404
                        )
                    self.issued_edges.add(self.edge_id)
                elif name == "define":
                    self.field_id = data["id"]
            elif status == 200:
                require(data == {"ok": True}, f"Unexpected mutation result {data}")
        return {**row, "actual": dict(self.read(), reply=reply)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--disposable-origin", required=True)
    parser.add_argument("--workspace", required=True)
    args = parser.parse_args()
    target = Fixture(args.disposable_origin, args.workspace)
    try:
        for line in sys.stdin:
            print(
                json.dumps(target.command(json.loads(line)), sort_keys=True), flush=True
            )
    finally:
        target.close_ports()
        target.admin.client.close()
