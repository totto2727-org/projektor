"""Exercise the advertised unbound configuration through a disposable public HTTP server."""

import argparse
import base64
import os
import json
from pathlib import Path
import sys
from urllib.parse import urlencode
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "relations"))
from driver import Graph

DISABLED = {
    "error": "Realtime WebSockets are not enabled on this instance. Configure WORKSPACE_HUB in wrangler.toml to enable."
}


class Port:
    def __init__(self, origin, workspace):
        self.origin = origin
        self.admin = Graph(origin, workspace)
        self.binding = "Undecided"

    def action(self, action):
        name, params = action["name"], action["params"]
        if name == "reset":
            self.slug = "notify-" + uuid4().hex[:9]
            self.admin.send(
                "POST", "/api/workspaces", {"name": self.slug, "slug": self.slug}, 201
            )
            self.reader = Graph(self.origin, self.slug)
            self.project = self.reader.send(
                "POST", "/api/projects", {"name": "No hub", "key": "HUB"}, 201
            )[1]["id"]
            return "Fixture"
        if name == "configure" and not params["on"]:
            # This is a precondition of the local host, not a public configuration mutation.
            self.binding = "Disabled"
            return "Ready"
        if name == "open":
            upgraded = params["upgrade"]
            endpoint = (
                f"/api/workspaces/{self.slug}/realtime" if upgraded else "/api/realtime"
            )
            extra = (
                {
                    "Upgrade": "websocket",
                    "Connection": "Upgrade",
                    "Sec-WebSocket-Version": "13",
                    "Sec-WebSocket-Key": base64.b64encode(os.urandom(16)).decode(
                        "ascii"
                    ),
                }
                if upgraded
                else {}
            )
            self.reader.client.request(
                "GET", endpoint, headers=dict(self.reader.headers, **extra)
            )
            reply = self.reader.client.getresponse()
            if reply.status != 501 or json.loads(reply.read()) != DISABLED:
                raise ValueError(
                    "Unbound realtime endpoint did not return the disabled representation"
                )
            return "NotEnabled"
        if name == "createIssue":
            created = self.reader.send(
                "POST",
                "/api/issues",
                {"projectId": self.project, "title": "Notification candidate"},
                201,
            )[1]
            issue = self.reader.send(
                "GET", "/api/issues/" + created["id"], expected=200
            )[1]
            if (issue["id"], issue["project_id"], issue["number"], issue["title"]) != (
                created["id"],
                self.project,
                1,
                "Notification candidate",
            ):
                raise ValueError("Saved issue does not match the public read")
            return "SavedWithoutFrame"
        raise ValueError("This public target declares no live WebSocket port")

    def observe(self, row):
        last = self.action(row["action"])
        page = self.reader.send(
            "GET", "/api/issues?" + urlencode({"project": self.project}), expected=200
        )[1]
        return dict(
            row,
            actual={
                "binding": self.binding,
                "last": last,
                "subscription": "Closed",
                "saved": len(page["items"]),
            },
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--disposable-origin", required=True)
    parser.add_argument("--workspace", required=True)
    args = parser.parse_args()
    port = Port(args.disposable_origin, args.workspace)
    for line in sys.stdin:
        row = json.loads(line)
        if row["scenario"] != "without-a-hub":
            raise ValueError("Not the unbound trace")
        print(json.dumps(port.observe(row), sort_keys=True), flush=True)
